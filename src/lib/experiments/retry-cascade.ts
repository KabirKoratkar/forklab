import { z, type RefinementCtx } from "zod";

export const RETRY_INTERVENTIONS = [
  "baseline",
  "retry_jitter",
  "failure_broadcast",
  "increased_memory",
  "increased_latency",
  "broadcast_plus_jitter",
  "forced_restart",
  "randomized_placebo",
] as const;

export const retryInterventionSchema = z.enum(RETRY_INTERVENTIONS);
export type RetryIntervention = z.infer<typeof retryInterventionSchema>;

export const INTERVENTION_METADATA: Record<
  RetryIntervention,
  { label: string; mechanism: string }
> = {
  baseline: {
    label: "Unmodified retry policy",
    mechanism: "Synchronized retries with no shared failure state.",
  },
  retry_jitter: {
    label: "Retry jitter",
    mechanism: "Spread retries across four ticks to reduce synchronized load.",
  },
  failure_broadcast: {
    label: "Failure-state broadcast",
    mechanism:
      "Share peer failure state and rate-limit causally redundant retries.",
  },
  increased_memory: {
    label: "Retry-queue headroom",
    mechanism:
      "Increase logical retry admission capacity without changing VM resources.",
  },
  increased_latency: {
    label: "Latency injection",
    mechanism:
      "Delay recovery and add queue pressure as a directional positive control.",
  },
  broadcast_plus_jitter: {
    label: "Broadcast + jitter",
    mechanism:
      "Combine shared failure state with decorrelated retry scheduling.",
  },
  forced_restart: {
    label: "Forced fleet restart",
    mechanism:
      "Restart failed workers at a fixed tick, trading recovery for a load spike.",
  },
  randomized_placebo: {
    label: "Randomized placebo",
    mechanism:
      "Attach inert intervention metadata without changing runtime behavior.",
  },
};

export const MAX_WORLDS = RETRY_INTERVENTIONS.length;
export const MAX_WORLD_MINUTES = 120;

export const DEFAULT_HYPOTHESIS =
  "Broadcasting one agent's failure state to its peers reduces retry amplification and therefore prevents correlated fleet-wide failure.";

export const experimentBudgetSchema = z.object({
  ttlMinutes: z.coerce.number().int().min(3).max(30).default(10),
  timeoutSeconds: z.coerce.number().int().min(15).max(120).default(60),
  maxConcurrency: z.coerce.number().int().min(1).max(4).default(1),
  episodes: z.coerce.number().int().min(64).max(256).default(160),
  agents: z.coerce.number().int().min(24).max(96).default(48),
  ticks: z.coerce.number().int().min(20).max(64).default(36),
});

const retryCascadeParameterShape = {
  hypothesis: z
    .string()
    .trim()
    .min(12)
    .max(500)
    .default(DEFAULT_HYPOTHESIS),
  seed: z.coerce
    .number()
    .int()
    .min(1)
    .max(2_147_483_647)
    .default(17_291),
  interventions: z
    .array(retryInterventionSchema)
    .min(2)
    .max(MAX_WORLDS)
    .default([...RETRY_INTERVENTIONS]),
  budget: experimentBudgetSchema.default({
    ttlMinutes: 10,
    timeoutSeconds: 60,
    maxConcurrency: 1,
    episodes: 160,
    agents: 48,
    ticks: 36,
  }),
};

type CausalContract = {
  interventions: RetryIntervention[];
  budget: z.infer<typeof experimentBudgetSchema>;
};

function addCausalContractIssues(
  request: CausalContract,
  context: RefinementCtx,
) {
  if (new Set(request.interventions).size !== request.interventions.length) {
    context.addIssue({
      code: "custom",
      path: ["interventions"],
      message: "interventions must be unique",
    });
  }

  if (!request.interventions.includes("baseline")) {
    context.addIssue({
      code: "custom",
      path: ["interventions"],
      message: "baseline is required for a causal comparison",
    });
  }

  const worldMinutes =
    request.interventions.length * request.budget.ttlMinutes;
  if (worldMinutes > MAX_WORLD_MINUTES) {
    context.addIssue({
      code: "custom",
      path: ["budget", "ttlMinutes"],
      message: `requested ${worldMinutes} world-minutes; hard limit is ${MAX_WORLD_MINUTES}`,
    });
  }
}

export const retryCascadeParametersSchema = z
  .object(retryCascadeParameterShape)
  .superRefine(addCausalContractIssues);

export const retryCascadeRequestSchema = z
  .object({
    ...retryCascadeParameterShape,
    mode: z.enum(["simulate", "execute"]).default("simulate"),
    confirmExecution: z.boolean().default(false),
  })
  .superRefine((request, context) => {
    addCausalContractIssues(request, context);

    if (request.mode === "execute" && !request.confirmExecution) {
      context.addIssue({
        code: "custom",
        path: ["confirmExecution"],
        message: "Daytona execution requires explicit confirmation",
      });
    }
  });

export type RetryCascadeRequest = z.infer<typeof retryCascadeRequestSchema>;

export const retryCascadeMetricsSchema = z
  .object({
    intervention: retryInterventionSchema,
    seed: z.number().int(),
    episodes: z.number().int().positive(),
    agents: z.number().int().positive(),
    ticks: z.number().int().positive(),
    cascadeCount: z.number().int().nonnegative(),
    episodeCascades: z.array(z.boolean()),
    cascadeProbability: z.number().min(0).max(1),
    cascadeStandardError: z.number().nonnegative(),
    meanPeakFailed: z.number().nonnegative(),
    p95PeakFailed: z.number().nonnegative(),
    meanRecoveryLatencyTicks: z.number().nonnegative(),
    meanRetries: z.number().nonnegative(),
    meanRedundantRetries: z.number().nonnegative(),
    retryAmplification: z.number().nonnegative(),
    meanComputeUnits: z.number().nonnegative(),
  })
  .superRefine((metrics, context) => {
    if (metrics.episodeCascades.length !== metrics.episodes) {
      context.addIssue({
        code: "custom",
        path: ["episodeCascades"],
        message: `expected ${metrics.episodes} paired episode outcomes; received ${metrics.episodeCascades.length}`,
      });
    }

    const observedCascadeCount = metrics.episodeCascades.filter(Boolean).length;
    if (observedCascadeCount !== metrics.cascadeCount) {
      context.addIssue({
        code: "custom",
        path: ["cascadeCount"],
        message: `cascadeCount is ${metrics.cascadeCount}, but episode outcomes contain ${observedCascadeCount} cascades`,
      });
    }

    const observedProbability =
      observedCascadeCount / metrics.episodes;
    const expectedProbability = round(observedProbability);
    if (
      Math.abs(metrics.cascadeProbability - expectedProbability) >
      1e-6
    ) {
      context.addIssue({
        code: "custom",
        path: ["cascadeProbability"],
        message: `cascadeProbability must equal ${expectedProbability} for the episode outcomes`,
      });
    }

    const expectedStandardError = round(
      Math.sqrt(
        (observedProbability * (1 - observedProbability)) /
          metrics.episodes,
      ),
    );
    if (
      Math.abs(metrics.cascadeStandardError - expectedStandardError) >
      1e-6
    ) {
      context.addIssue({
        code: "custom",
        path: ["cascadeStandardError"],
        message: `cascadeStandardError must equal ${expectedStandardError} for the episode outcomes`,
      });
    }
  });

export type RetryCascadeMetrics = z.infer<typeof retryCascadeMetricsSchema>;

export const worldResultSchema = z
  .object({
    intervention: retryInterventionSchema,
    label: z.string(),
    mechanism: z.string(),
    execution: z.enum(["local", "daytona"]),
    sandboxId: z.string().optional(),
    parentSandboxId: z.string().optional(),
    workloadSha256: z.string().length(64),
    elapsedMs: z.number().nonnegative(),
    metrics: retryCascadeMetricsSchema,
  })
  .superRefine((world, context) => {
    if (world.metrics.intervention !== world.intervention) {
      context.addIssue({
        code: "custom",
        path: ["metrics", "intervention"],
        message: `metrics are for ${world.metrics.intervention}, not ${world.intervention}`,
      });
    }
  });

export type WorldResult = z.infer<typeof worldResultSchema>;

export const worldFailureSchema = z.object({
  intervention: retryInterventionSchema,
  label: z.string().min(1),
  phase: z.enum([
    "fork",
    "configure",
    "execute",
    "cleanup",
    "unknown",
  ]),
  error: z.string().min(1).max(1_000),
});

export type WorldFailure = z.infer<typeof worldFailureSchema>;

export const interventionComparisonSchema = z.object({
  intervention: retryInterventionSchema,
  label: z.string().min(1),
  pairedEpisodes: z.number().int().positive(),
  beneficialDiscordant: z.number().int().nonnegative(),
  harmfulDiscordant: z.number().int().nonnegative(),
  absoluteRiskReduction: z.number().min(-1).max(1),
  relativeRiskReduction: z.number(),
  zScore: z.number(),
  evidenceBits: z.number().nonnegative(),
  utility: z.number().nonnegative(),
});

export type InterventionComparison = z.infer<
  typeof interventionComparisonSchema
>;

const snapshotResourcesSchema = z.object({
  snapshotId: z.string().min(1),
  snapshot: z.string().min(1),
  sandboxClass: z.enum(["container", "linux-vm", "windows"]),
  cpu: z.number().positive(),
  memoryGiB: z.number().positive(),
  gpu: z.number().nonnegative(),
  diskGiB: z.number().positive(),
  regionIds: z.array(z.string().min(1)),
});

const resultBudgetSchema = z.object({
  ttlMinutes: z.number().int().min(3).max(30),
  timeoutSeconds: z.number().int().min(15).max(120),
  maxConcurrency: z.number().int().min(1).max(4),
  episodes: z.number().int().min(64).max(256),
  agents: z.number().int().min(24).max(96),
  ticks: z.number().int().min(20).max(64),
  worlds: z.number().int().min(2).max(MAX_WORLDS),
  worldMinutes: z.number().int().positive(),
  seedTtlMinutes: z.number().int().positive(),
  branchProvisioningMinutes: z.number().int().nonnegative(),
  approvedSandboxMinutes: z.number().int().positive(),
  snapshotResources: snapshotResourcesSchema.optional(),
});

export const retryCascadeExperimentResultSchema = z
  .object({
    experimentId: z.string().min(1),
    hypothesis: z.string().min(12).max(500),
    mode: z.enum(["simulate", "execute"]),
    seed: z.number().int().min(1).max(2_147_483_647),
    startedAt: z.string().datetime(),
    completedAt: z.string().datetime(),
    budget: resultBudgetSchema,
    provenance: z.object({
      commonAncestor: z.boolean(),
      commonSnapshot: z.boolean(),
      commonRandomNumbers: z.boolean(),
      workloadSha256: z.string().length(64),
      seedSandboxId: z.string().optional(),
    }),
    worlds: z.array(worldResultSchema).min(1).max(MAX_WORLDS),
    failures: z.array(worldFailureSchema).max(MAX_WORLDS).default([]),
    comparisons: z.array(interventionComparisonSchema),
    decision: z.object({
      winner: retryInterventionSchema.nullable(),
      conclusion: z.string().min(1),
      stopReason: z.string().min(1),
    }),
  })
  .superRefine((result, context) => {
    const successfulInterventions = result.worlds.map(
      (world) => world.intervention,
    );
    const failedInterventions = result.failures.map(
      (failure) => failure.intervention,
    );
    const interventions = [
      ...successfulInterventions,
      ...failedInterventions,
    ];
    if (new Set(interventions).size !== interventions.length) {
      context.addIssue({
        code: "custom",
        path: ["failures"],
        message:
          "successful and failed interventions must be unique and disjoint",
      });
    }
    if (
      interventions.filter((intervention) => intervention === "baseline")
        .length !== 1
    ) {
      context.addIssue({
        code: "custom",
        path: ["failures"],
        message:
          "result must account for baseline exactly once as successful or failed",
      });
    }
    if (result.budget.worlds !== interventions.length) {
      context.addIssue({
        code: "custom",
        path: ["budget", "worlds"],
        message:
          "budget world count does not match successful plus failed worlds",
      });
    }

    const forkTimeoutMinutes = Math.ceil(
      Math.max(60, result.budget.timeoutSeconds) / 60,
    );
    const commandTimeoutMinutes = Math.ceil(
      result.budget.timeoutSeconds / 60,
    );
    const waves = Math.ceil(
      result.budget.worlds / result.budget.maxConcurrency,
    );
    const expectedWorldMinutes =
      result.budget.worlds * result.budget.ttlMinutes;
    const expectedProvisioningMinutes =
      result.budget.worlds * forkTimeoutMinutes;
    const expectedSeedTtlMinutes = Math.max(
      10,
      5 +
        waves *
          (forkTimeoutMinutes +
            commandTimeoutMinutes +
            1 +
            2),
    );
    const expectedApprovedMinutes =
      expectedWorldMinutes +
      expectedProvisioningMinutes +
      expectedSeedTtlMinutes;
    const budgetChecks = [
      ["worldMinutes", expectedWorldMinutes],
      ["branchProvisioningMinutes", expectedProvisioningMinutes],
      ["seedTtlMinutes", expectedSeedTtlMinutes],
      ["approvedSandboxMinutes", expectedApprovedMinutes],
    ] as const;
    for (const [field, expected] of budgetChecks) {
      if (result.budget[field] !== expected) {
        context.addIssue({
          code: "custom",
          path: ["budget", field],
          message: `${field} must equal ${expected}`,
        });
      }
    }

    const expectedExecution =
      result.mode === "execute" ? "daytona" : "local";
    for (const [index, world] of result.worlds.entries()) {
      const coordinates = [
        ["seed", world.metrics.seed, result.seed],
        ["episodes", world.metrics.episodes, result.budget.episodes],
        ["agents", world.metrics.agents, result.budget.agents],
        ["ticks", world.metrics.ticks, result.budget.ticks],
      ] as const;
      for (const [field, actual, expected] of coordinates) {
        if (actual !== expected) {
          context.addIssue({
            code: "custom",
            path: ["worlds", index, "metrics", field],
            message: `${field} is ${actual}; expected ${expected}`,
          });
        }
      }
      if (world.execution !== expectedExecution) {
        context.addIssue({
          code: "custom",
          path: ["worlds", index, "execution"],
          message: `world execution must be ${expectedExecution}`,
        });
      }
      if (world.workloadSha256 !== result.provenance.workloadSha256) {
        context.addIssue({
          code: "custom",
          path: ["worlds", index, "workloadSha256"],
          message: "world workload digest does not match provenance",
        });
      }
    }

    const comparisonInterventions = result.comparisons.map(
      (comparison) => comparison.intervention,
    );
    const expectedComparisons = successfulInterventions.includes(
      "baseline",
    )
      ? successfulInterventions.filter(
          (intervention) => intervention !== "baseline",
        )
      : [];
    if (
      result.comparisons.length !== expectedComparisons.length ||
      new Set(comparisonInterventions).size !==
        comparisonInterventions.length ||
      expectedComparisons.some(
        (intervention) =>
          !comparisonInterventions.includes(intervention),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["comparisons"],
        message:
          "comparisons must contain exactly one entry per non-baseline world",
      });
    }
    for (const [index, comparison] of result.comparisons.entries()) {
      if (
        comparison.pairedEpisodes !== result.budget.episodes ||
        comparison.beneficialDiscordant +
          comparison.harmfulDiscordant >
          comparison.pairedEpisodes
      ) {
        context.addIssue({
          code: "custom",
          path: ["comparisons", index],
          message:
            "paired comparison counts do not match the approved episodes",
        });
      }
    }
    if (
      result.decision.winner &&
      (!successfulInterventions.includes(result.decision.winner) ||
        !comparisonInterventions.includes(result.decision.winner))
    ) {
      context.addIssue({
        code: "custom",
        path: ["decision", "winner"],
        message: "decision winner is not a compared intervention",
      });
    }
  });

export type RetryCascadeExperimentResult = z.infer<
  typeof retryCascadeExperimentResultSchema
>;

type RetryEvent = {
  agent: number;
  attempt: number;
  duplicate: boolean;
};

type EpisodeResult = {
  cascaded: boolean;
  peakFailed: number;
  recoveryLatencyTicks: number;
  retries: number;
  redundantRetries: number;
  uniqueFailed: number;
  computeUnits: number;
};

const CASCADE_THRESHOLD = 0.3;

function mix32(value: number): number {
  let mixed = value | 0;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

/**
 * Counter-based randomness makes the exogenous shocks identical in every
 * intervention. A branch can change control flow without shifting the random
 * stream used by its peers.
 */
function randomAt(seed: number, ...coordinates: number[]): number {
  let state = mix32(seed);
  for (const coordinate of coordinates) {
    state = mix32(state ^ mix32(coordinate + 0x9e3779b9));
  }
  return state / 4_294_967_296;
}

function quantile(values: number[], probability: number): number {
  if (values.length === 0) {
    return 0;
  }

  const ordered = [...values].sort((left, right) => left - right);
  const index = Math.min(
    ordered.length - 1,
    Math.max(0, Math.ceil(probability * ordered.length) - 1),
  );
  return ordered[index] ?? 0;
}

function round(value: number, digits = 6): number {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function interventionFlags(intervention: RetryIntervention) {
  return {
    broadcast:
      intervention === "failure_broadcast" ||
      intervention === "broadcast_plus_jitter",
    jitter:
      intervention === "retry_jitter" ||
      intervention === "broadcast_plus_jitter",
    memory: intervention === "increased_memory",
    latency: intervention === "increased_latency",
    forcedRestart: intervention === "forced_restart",
  };
}

function simulateEpisode(
  intervention: RetryIntervention,
  request: RetryCascadeRequest,
  episode: number,
): EpisodeResult {
  const { agents, ticks } = request.budget;
  const flags = interventionFlags(intervention);
  const failed = new Set<number>();
  const everFailed = new Set<number>();
  const schedule = new Map<number, RetryEvent[]>();
  let peakFailed = 0;
  let retries = 0;
  let redundantRetries = 0;
  let lastFailureTick = 0;
  let lastRecoveryTick = ticks;

  const enqueue = (
    agent: number,
    tick: number,
    attempt: number,
    duplicate = false,
  ) => {
    if (tick >= ticks) {
      return;
    }
    const events = schedule.get(tick) ?? [];
    events.push({ agent, attempt, duplicate });
    schedule.set(tick, events);
  };

  const scheduleRetry = (agent: number, tick: number, attempt: number) => {
    const jitterDelay = flags.jitter
      ? 1 +
        Math.floor(
          randomAt(request.seed, episode, tick, agent, attempt, 401) * 4,
        )
      : 1;
    const delay = jitterDelay + (flags.latency ? 1 : 0);
    enqueue(agent, tick + delay, attempt, false);

    const duplicateProbability = flags.broadcast ? 0.02 : 0.42;
    if (
      randomAt(request.seed, episode, tick, agent, attempt, 402) <
      duplicateProbability
    ) {
      enqueue(agent, tick + delay, attempt, true);
    }
  };

  const initialOrder = Array.from({ length: agents }, (_, agent) => ({
    agent,
    shock: randomAt(request.seed, episode, 0, agent, 101),
  })).sort((left, right) => left.shock - right.shock);

  const initialFailures =
    4 +
    Math.floor(randomAt(request.seed, episode, 0, 0, 102) * 3);
  for (const { agent } of initialOrder.slice(0, initialFailures)) {
    failed.add(agent);
    everFailed.add(agent);
    scheduleRetry(agent, 0, 1);
  }
  peakFailed = failed.size;

  for (let tick = 1; tick < ticks; tick += 1) {
    let due = schedule.get(tick) ?? [];
    schedule.delete(tick);

    const baseCapacity = flags.memory
      ? Math.max(7, Math.ceil(agents * 0.16))
      : Math.max(4, Math.ceil(agents * 0.08));
    if (flags.broadcast && due.length > baseCapacity) {
      const deferred = due.slice(baseCapacity);
      due = due.slice(0, baseCapacity);
      for (const event of deferred) {
        enqueue(event.agent, tick + 1, event.attempt, event.duplicate);
      }
    }

    const attemptedThisTick = due.length;
    const overload = Math.max(0, attemptedThisTick / baseCapacity - 1);
    const synchronizedBurst =
      !flags.jitter && attemptedThisTick >= baseCapacity ? 1 : 0;

    for (const event of due) {
      retries += 1;
      if (!failed.has(event.agent)) {
        redundantRetries += 1;
        continue;
      }

      const successProbability = Math.max(
        0.08,
        Math.min(
          0.94,
          0.78 -
            overload * 0.16 -
            synchronizedBurst * 0.07 +
            (flags.memory ? 0.1 : 0) -
            (flags.latency ? 0.06 : 0),
        ),
      );

      if (
        randomAt(
          request.seed,
          episode,
          tick,
          event.agent,
          event.attempt,
          201,
        ) < successProbability
      ) {
        failed.delete(event.agent);
        if (failed.size === 0) {
          lastRecoveryTick = tick;
        }
      } else if (!event.duplicate) {
        scheduleRetry(event.agent, tick, event.attempt + 1);
      }
    }

    const correlatedShock =
      randomAt(request.seed, episode, tick, 0, 301) < 0.045 ? 0.018 : 0;
    const broadcastAttenuation = flags.broadcast ? 0.34 : 1;
    const jitterAttenuation = flags.jitter ? 0.58 : 1;
    const propagationProbability =
      0.0015 +
      correlatedShock +
      overload * 0.036 * broadcastAttenuation * jitterAttenuation +
      synchronizedBurst * 0.02 * broadcastAttenuation +
      (flags.latency ? 0.007 : 0);

    for (let agent = 0; agent < agents; agent += 1) {
      if (
        !failed.has(agent) &&
        randomAt(request.seed, episode, tick, agent, 302) <
          propagationProbability
      ) {
        failed.add(agent);
        everFailed.add(agent);
        lastFailureTick = tick;
        scheduleRetry(agent, tick, 1);
      }
    }

    if (flags.forcedRestart && tick === 8 && failed.size > 0) {
      const restartTargets = [...failed];
      for (const agent of restartTargets) {
        if (randomAt(request.seed, episode, tick, agent, 501) < 0.48) {
          failed.delete(agent);
        } else {
          scheduleRetry(agent, tick, 1);
        }
      }

      const restartSpilloverProbability = 0.035;
      for (let agent = 0; agent < agents; agent += 1) {
        if (
          !failed.has(agent) &&
          randomAt(request.seed, episode, tick, agent, 502) <
            restartSpilloverProbability
        ) {
          failed.add(agent);
          everFailed.add(agent);
          lastFailureTick = tick;
          scheduleRetry(agent, tick, 1);
        }
      }
    }

    peakFailed = Math.max(peakFailed, failed.size);
  }

  const recoveryLatencyTicks =
    failed.size === 0
      ? Math.max(lastRecoveryTick, lastFailureTick)
      : ticks + failed.size / agents;
  const computeUnits =
    agents * ticks * 0.001 +
    retries * 0.027 +
    peakFailed * 0.006 +
    (flags.memory ? agents * ticks * 0.0003 : 0);

  return {
    cascaded: peakFailed >= Math.ceil(agents * CASCADE_THRESHOLD),
    peakFailed,
    recoveryLatencyTicks,
    retries,
    redundantRetries,
    uniqueFailed: everFailed.size,
    computeUnits,
  };
}

export function simulateRetryCascade(
  intervention: RetryIntervention,
  input: unknown,
): RetryCascadeMetrics {
  const request = retryCascadeRequestSchema.parse(input);
  const episodes = Array.from(
    { length: request.budget.episodes },
    (_, episode) => simulateEpisode(intervention, request, episode),
  );
  const cascadeCount = episodes.filter((episode) => episode.cascaded).length;
  const cascadeProbability = cascadeCount / episodes.length;
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  const retryAmplification = mean(
    episodes.map(
      (episode) => episode.retries / Math.max(1, episode.uniqueFailed),
    ),
  );

  return retryCascadeMetricsSchema.parse({
    intervention,
    seed: request.seed,
    episodes: episodes.length,
    agents: request.budget.agents,
    ticks: request.budget.ticks,
    cascadeCount,
    episodeCascades: episodes.map((episode) => episode.cascaded),
    cascadeProbability: round(cascadeProbability),
    cascadeStandardError: round(
      Math.sqrt(
        (cascadeProbability * (1 - cascadeProbability)) / episodes.length,
      ),
    ),
    meanPeakFailed: round(mean(episodes.map((episode) => episode.peakFailed))),
    p95PeakFailed: quantile(
      episodes.map((episode) => episode.peakFailed),
      0.95,
    ),
    meanRecoveryLatencyTicks: round(
      mean(episodes.map((episode) => episode.recoveryLatencyTicks)),
    ),
    meanRetries: round(mean(episodes.map((episode) => episode.retries))),
    meanRedundantRetries: round(
      mean(episodes.map((episode) => episode.redundantRetries)),
    ),
    retryAmplification: round(retryAmplification),
    meanComputeUnits: round(
      mean(episodes.map((episode) => episode.computeUnits)),
    ),
  });
}

export function summarizeComparisons(
  worlds: WorldResult[],
): InterventionComparison[] {
  const baseline = worlds.find(
    (world) => world.intervention === "baseline",
  )?.metrics;
  if (!baseline) {
    throw new Error("baseline world is required to summarize an experiment");
  }

  return worlds
    .filter((world) => world.intervention !== "baseline")
    .map((world) => {
      const baselineOutcomes = baseline.episodeCascades;
      const interventionOutcomes = world.metrics.episodeCascades;
      if (
        world.metrics.seed !== baseline.seed ||
        world.metrics.agents !== baseline.agents ||
        world.metrics.ticks !== baseline.ticks
      ) {
        throw new Error(
          `${world.intervention} does not share the baseline's randomization coordinates`,
        );
      }
      if (
        baselineOutcomes.length !== baseline.episodes ||
        interventionOutcomes.length !== world.metrics.episodes ||
        baselineOutcomes.length !== interventionOutcomes.length
      ) {
        throw new Error(
          `${world.intervention} does not contain one aligned cascade outcome per baseline episode`,
        );
      }

      let beneficialDiscordant = 0;
      let harmfulDiscordant = 0;
      for (let episode = 0; episode < baselineOutcomes.length; episode += 1) {
        const baselineCascaded = baselineOutcomes[episode] as boolean;
        const interventionCascaded = interventionOutcomes[episode] as boolean;
        if (baselineCascaded && !interventionCascaded) {
          beneficialDiscordant += 1;
        } else if (!baselineCascaded && interventionCascaded) {
          harmfulDiscordant += 1;
        }
      }

      const pairedEpisodes = baselineOutcomes.length;
      const discordantEpisodes =
        beneficialDiscordant + harmfulDiscordant;
      const riskReduction =
        (beneficialDiscordant - harmfulDiscordant) / pairedEpisodes;
      const zScore =
        discordantEpisodes > 0
          ? (beneficialDiscordant - harmfulDiscordant) /
            Math.sqrt(discordantEpisodes)
          : 0;
      const evidenceBits = Math.log2(1 + Math.max(0, zScore) ** 2);
      const relativeRiskReduction =
        baseline.cascadeProbability > 0
          ? riskReduction / baseline.cascadeProbability
          : 0;

      return {
        intervention: world.intervention,
        label: world.label,
        pairedEpisodes,
        beneficialDiscordant,
        harmfulDiscordant,
        absoluteRiskReduction: round(riskReduction),
        relativeRiskReduction: round(relativeRiskReduction),
        zScore: round(zScore),
        evidenceBits: round(evidenceBits),
        utility: round(
          evidenceBits / Math.max(0.001, world.metrics.meanComputeUnits),
        ),
      };
    })
    .sort(
      (left, right) =>
        right.utility - left.utility ||
        right.absoluteRiskReduction - left.absoluteRiskReduction ||
        left.intervention.localeCompare(right.intervention),
    );
}

export function calculateSandboxBudget(request: RetryCascadeRequest) {
  const worlds = request.interventions.length;
  const waves = Math.ceil(worlds / request.budget.maxConcurrency);
  const forkTimeoutMinutes = Math.ceil(
    Math.max(60, request.budget.timeoutSeconds) / 60,
  );
  const commandTimeoutMinutes = Math.ceil(
    request.budget.timeoutSeconds / 60,
  );
  const configurationMinutes = 1;
  const cleanupMinutes = 2;
  const lifecycleMinutesPerWave =
    forkTimeoutMinutes +
    commandTimeoutMinutes +
    configurationMinutes +
    cleanupMinutes;
  const seedTtlMinutes = Math.max(
    10,
    5 + waves * lifecycleMinutesPerWave,
  );
  const worldMinutes = worlds * request.budget.ttlMinutes;
  const branchProvisioningMinutes = worlds * forkTimeoutMinutes;

  return {
    ...request.budget,
    worlds,
    worldMinutes,
    seedTtlMinutes,
    branchProvisioningMinutes,
    approvedSandboxMinutes:
      worldMinutes + seedTtlMinutes + branchProvisioningMinutes,
  };
}
