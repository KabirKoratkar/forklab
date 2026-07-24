import { createHash, randomUUID } from "node:crypto";

import type { Sandbox } from "@daytona/sdk";

import { RETRY_CASCADE_PYTHON_SOURCE } from "@/lib/experiments/retry-cascade-python";
import {
  INTERVENTION_METADATA,
  calculateSandboxBudget,
  retryCascadeExperimentResultSchema,
  retryCascadeMetricsSchema,
  retryCascadeRequestSchema,
  simulateRetryCascade,
  summarizeComparisons,
  type RetryCascadeExperimentResult,
  type RetryCascadeRequest,
  type RetryIntervention,
  type WorldResult,
} from "@/lib/experiments/retry-cascade";
import {
  finishBraintrustSpan,
  startBraintrustSpan,
} from "@/lib/sponsors/braintrust";
import {
  assertNoActiveForkLabFleet,
  createWorldSeed,
  deleteSandboxSafely,
  deleteSandboxesWithPrefix,
  type DaytonaSnapshotResources,
  withCounterfactualWorld,
} from "@/lib/sponsors/daytona";

const RESULT_PREFIX = "__FORKLAB_RESULT__=";
const WORKLOAD_ROOT = "forklab";
const WORKLOAD_PATH = `${WORKLOAD_ROOT}/retry_cascade.py`;
const SEED_CREATE_TIMEOUT_SECONDS = 120;

export type ExperimentRunOptions = {
  experimentId?: string;
  signal?: AbortSignal;
  approvedSnapshotResources?: DaytonaSnapshotResources;
};

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("experiment execution was aborted");
  }
}

function boundedOutput(value: string, maximum = 2_000): string {
  if (value.length <= maximum) {
    return value;
  }
  return `${value.slice(0, maximum)}… [truncated]`;
}

export function parseWorkloadResult(
  stdout: string,
  expectedIntervention: RetryIntervention,
  expectedRequest: RetryCascadeRequest,
) {
  const line = stdout
    .trim()
    .split("\n")
    .findLast((candidate) => candidate.startsWith(RESULT_PREFIX));

  if (!line) {
    throw new Error(
      `workload did not emit ${RESULT_PREFIX}; stdout=${boundedOutput(stdout)}`,
    );
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(line.slice(RESULT_PREFIX.length));
  } catch (error) {
    throw new Error(
      `workload emitted invalid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const metrics = retryCascadeMetricsSchema.parse(decoded);
  if (metrics.intervention !== expectedIntervention) {
    throw new Error(
      `world returned ${metrics.intervention}; expected ${expectedIntervention}`,
    );
  }
  const coordinates = [
    ["seed", metrics.seed, expectedRequest.seed],
    ["episodes", metrics.episodes, expectedRequest.budget.episodes],
    ["agents", metrics.agents, expectedRequest.budget.agents],
    ["ticks", metrics.ticks, expectedRequest.budget.ticks],
  ] as const;
  for (const [field, actual, expected] of coordinates) {
    if (actual !== expected) {
      throw new Error(
        `world returned ${field}=${actual}; expected ${field}=${expected}`,
      );
    }
  }
  return metrics;
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  map: (value: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  const errors: unknown[] = [];
  let cursor = 0;
  let stopped = false;

  const worker = async () => {
    while (!stopped && cursor < values.length) {
      try {
        throwIfAborted(signal);
      } catch (error) {
        if (errors.length === 0) {
          errors.push(error);
        }
        stopped = true;
        return;
      }

      const index = cursor;
      cursor += 1;
      try {
        results[index] = await map(values[index] as T, index);
      } catch (error) {
        errors.push(error);
        stopped = true;
        return;
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, values.length) },
      () => worker(),
    ),
  );

  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `${errors.length} of ${values.length} counterfactual worlds failed`,
    );
  }

  return results;
}

function localWorld(
  intervention: RetryIntervention,
  request: RetryCascadeRequest,
  workloadSha256: string,
): WorldResult {
  const started = performance.now();
  const metrics = simulateRetryCascade(intervention, request);
  const metadata = INTERVENTION_METADATA[intervention];

  return {
    intervention,
    label: metadata.label,
    mechanism: metadata.mechanism,
    execution: "local",
    workloadSha256,
    elapsedMs: Math.round(performance.now() - started),
    metrics,
  };
}

async function daytonaWorld(
  seed: Sandbox,
  experimentId: string,
  intervention: RetryIntervention,
  request: RetryCascadeRequest,
  workloadSha256: string,
  signal?: AbortSignal,
): Promise<WorldResult> {
  throwIfAborted(signal);
  const started = performance.now();
  const metadata = INTERVENTION_METADATA[intervention];
  const branchId = intervention.replaceAll("_", "-");

  const branchOutput = await withCounterfactualWorld(
    {
      experimentId,
      branchId,
      seedSandbox: seed,
      ttlMinutes: request.budget.ttlMinutes,
      timeoutSeconds: Math.max(60, request.budget.timeoutSeconds),
    },
    async (branch) => {
      throwIfAborted(signal);
      // The current Daytona SDK does not accept an AbortSignal for an active
      // command. User cancellation stops new forks; an already-running branch
      // remains bounded by this command timeout, then explicit cleanup + TTL.
      const response = await branch.process.executeCommand(
        "python -u retry_cascade.py",
        WORKLOAD_ROOT,
        {
          FORKLAB_CONFIG: JSON.stringify({ intervention, request }),
          PYTHONHASHSEED: "0",
        },
        request.budget.timeoutSeconds,
      );
      throwIfAborted(signal);

      const stdout =
        response.result || response.artifacts?.stdout || "(empty stdout)";
      if (!Number.isInteger(response.exitCode) || response.exitCode !== 0) {
        throw new Error(
          `${intervention} exited with ${String(
            response.exitCode,
          )}; stdout=${boundedOutput(stdout)}`,
        );
      }

      return {
        sandboxId: branch.id,
        metrics: parseWorkloadResult(stdout, intervention, request),
      };
    },
  );

  return {
    intervention,
    label: metadata.label,
    mechanism: metadata.mechanism,
    execution: "daytona",
    sandboxId: branchOutput.sandboxId,
    parentSandboxId: seed.id,
    workloadSha256,
    elapsedMs: Math.round(performance.now() - started),
    metrics: branchOutput.metrics,
  };
}

async function executeInDaytona(
  experimentId: string,
  request: RetryCascadeRequest,
  workloadSha256: string,
  signal?: AbortSignal,
  approvedSnapshotResources?: DaytonaSnapshotResources,
): Promise<{
  seedSandboxId: string;
  snapshotResources: DaytonaSnapshotResources;
  worlds: WorldResult[];
}> {
  const budget = calculateSandboxBudget(request);
  const runPrefix = `forklab-${experimentId}-`;
  const forkTimeoutSeconds = Math.max(60, request.budget.timeoutSeconds);
  const reconciliationHorizonSeconds = Math.max(
    SEED_CREATE_TIMEOUT_SECONDS,
    forkTimeoutSeconds,
  );
  const vmSnapshot = process.env.DAYTONA_VM_SNAPSHOT;
  if (!vmSnapshot) {
    throw new Error(
      "DAYTONA_VM_SNAPSHOT is required and must name a fork-capable VM snapshot",
    );
  }
  if (
    approvedSnapshotResources &&
    approvedSnapshotResources.snapshot !== vmSnapshot
  ) {
    throw new Error(
      "DAYTONA_VM_SNAPSHOT no longer matches the approved VM profile",
    );
  }
  let seed: Sandbox | undefined;
  let snapshotResources: DaytonaSnapshotResources | undefined;
  let launchAttempted = false;
  let primaryError: unknown;

  try {
    throwIfAborted(signal);

    // This account-wide preflight refuses rather than deleting another
    // request's paid fleet. It also catches an orphan that outlived an earlier
    // reconciliation window.
    await assertNoActiveForkLabFleet();
    throwIfAborted(signal);

    launchAttempted = true;
    const seedHandle = await createWorldSeed({
      experimentId,
      snapshot: vmSnapshot,
      approvedSnapshotResources,
      ttlMinutes: budget.seedTtlMinutes,
      timeoutSeconds: SEED_CREATE_TIMEOUT_SECONDS,
    });
    seed = seedHandle.sandbox;
    snapshotResources = seedHandle.snapshotResources;
    throwIfAborted(signal);

    await seed.fs.createFolder(WORKLOAD_ROOT, "755");
    await seed.fs.uploadFile(
      Buffer.from(RETRY_CASCADE_PYTHON_SOURCE, "utf8"),
      WORKLOAD_PATH,
      60,
    );
    throwIfAborted(signal);

    const worlds = await mapWithConcurrency(
      request.interventions,
      request.budget.maxConcurrency,
      (intervention) =>
        daytonaWorld(
          seed as Sandbox,
          experimentId,
          intervention,
          request,
          workloadSha256,
          signal,
        ),
      signal,
    );

    return {
      seedSandboxId: seed.id,
      snapshotResources,
      worlds,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];

    try {
      await deleteSandboxesWithPrefix(runPrefix, {
        // Successful runs have no unresolved control-plane request, so one
        // verified sweep is sufficient. On failure, poll for at least the
        // largest Daytona create/fork timeout to catch late-visible sandboxes.
        horizonSeconds:
          primaryError && launchAttempted ? reconciliationHorizonSeconds : 0,
      });
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (seed) {
      try {
        await deleteSandboxSafely(seed);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (cleanupErrors.length > 0) {
      if (primaryError) {
        throw new AggregateError(
          [primaryError, ...cleanupErrors],
          "experiment failed and Daytona cleanup was incomplete",
        );
      }
      throw new AggregateError(
        cleanupErrors,
        "experiment completed but Daytona cleanup was incomplete",
      );
    }
  }
}

function createExperimentId(seed: number): string {
  const timestamp = Date.now().toString(36);
  const nonce = randomUUID().replaceAll("-", "").slice(0, 12);
  return `rc-${timestamp}-${seed.toString(36)}-${nonce}`;
}

function buildDecision(
  worlds: WorldResult[],
  comparisons: ReturnType<typeof summarizeComparisons>,
) {
  const bestComparison = comparisons[0];
  if (!bestComparison) {
    throw new Error("at least one non-baseline world is required");
  }

  const baseline = worlds.find(
    (world) => world.intervention === "baseline",
  )?.metrics;
  if (!baseline) {
    throw new Error("baseline world is missing");
  }

  const winner =
    bestComparison.absoluteRiskReduction > 0 ? bestComparison : undefined;
  const winnerWorld = winner
    ? worlds.find((world) => world.intervention === winner.intervention)
    : undefined;
  if (winner && !winnerWorld) {
    throw new Error(`winning world ${winner.intervention} is missing`);
  }

  const conclusion =
    winner && winnerWorld
      ? `${winner.label} reduced cascade probability by ${(
          winner.absoluteRiskReduction * 100
        ).toFixed(
          1,
        )} percentage points versus baseline while using ${winnerWorld.metrics.meanComputeUnits.toFixed(
          2,
        )} mean compute units.`
      : `No tested intervention reduced cascade probability versus the ${(baseline.cascadeProbability * 100).toFixed(
          1,
        )}% baseline.`;

  return {
    winner: winner?.intervention ?? null,
    conclusion,
    stopReason:
      "All pre-registered worlds completed; the fixed world budget was exhausted.",
  };
}

export async function runRetryCascadeExperiment(
  input: unknown,
  options: ExperimentRunOptions = {},
): Promise<RetryCascadeExperimentResult> {
  const request = retryCascadeRequestSchema.parse(input);
  const experimentId =
    options.experimentId ?? createExperimentId(request.seed);
  const workloadSha256 = sha256(RETRY_CASCADE_PYTHON_SOURCE);
  const startedAt = new Date().toISOString();
  const trace = startBraintrustSpan({
    name: "retry-cascade-experiment",
    input: request,
    metadata: {
      experimentId,
      mode: request.mode,
      workloadSha256,
      integration: request.mode === "execute" ? "daytona" : "local",
    },
  });

  try {
    const execution =
      request.mode === "execute"
        ? await executeInDaytona(
            experimentId,
            request,
            workloadSha256,
            options.signal,
            options.approvedSnapshotResources,
          )
        : {
            worlds: request.interventions.map((intervention) =>
              localWorld(intervention, request, workloadSha256),
            ),
            seedSandboxId: undefined,
            snapshotResources: undefined,
          };
    const comparisons = summarizeComparisons(execution.worlds);
    const result = retryCascadeExperimentResultSchema.parse({
      experimentId,
      hypothesis: request.hypothesis,
      mode: request.mode,
      seed: request.seed,
      startedAt,
      completedAt: new Date().toISOString(),
      budget: {
        ...calculateSandboxBudget(request),
        snapshotResources: execution.snapshotResources,
      },
      provenance: {
        commonAncestor: request.mode === "execute",
        commonRandomNumbers: true,
        workloadSha256,
        seedSandboxId: execution.seedSandboxId,
      },
      worlds: execution.worlds,
      comparisons,
      decision: buildDecision(execution.worlds, comparisons),
    }) satisfies RetryCascadeExperimentResult;
    const baseline = result.worlds.find(
      (world) => world.intervention === "baseline",
    );
    const placebo = result.worlds.find(
      (world) => world.intervention === "randomized_placebo",
    );
    const latency = result.worlds.find(
      (world) => world.intervention === "increased_latency",
    );
    const topComparison = result.comparisons[0];

    await finishBraintrustSpan(trace, {
      output: {
        decision: result.decision,
        budget: result.budget,
        provenance: result.provenance,
        worlds: result.worlds.map((world) => ({
          intervention: world.intervention,
          execution: world.execution,
          metrics: world.metrics,
        })),
      },
      scores: {
        budget_compliance: 1,
        common_random_numbers: result.provenance.commonRandomNumbers ? 1 : 0,
        placebo_fidelity:
          baseline &&
          placebo &&
          baseline.metrics.cascadeProbability ===
            placebo.metrics.cascadeProbability &&
          baseline.metrics.retryAmplification ===
            placebo.metrics.retryAmplification
            ? 1
            : 0,
        positive_control_direction:
          baseline &&
          latency &&
          latency.metrics.cascadeProbability >
            baseline.metrics.cascadeProbability
            ? 1
            : 0,
        intervention_effect: Math.max(
          0,
          Math.min(1, topComparison?.relativeRiskReduction ?? 0),
        ),
      },
      metadata: {
        winner: result.decision.winner,
        worldsCompleted: result.worlds.length,
      },
    });

    return result;
  } catch (error) {
    await finishBraintrustSpan(trace, {
      error: error instanceof Error ? error.message : String(error),
      scores: { completed: 0 },
      metadata: { experimentId },
    });
    throw error;
  }
}
