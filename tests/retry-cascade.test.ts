import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import {
  ExperimentResultCard,
  parseEnvelope,
} from "../src/components/experiment-tool-card";
import {
  describeExperimentError,
  mapWithConcurrency,
  parseWorkloadResult,
  runRetryCascadeExperiment,
} from "../src/lib/experiments/run-retry-cascade";
import {
  calculateSandboxBudget,
  INTERVENTION_METADATA,
  RETRY_INTERVENTIONS,
  retryCascadeMetricsSchema,
  retryCascadeParametersSchema,
  retryCascadeExperimentResultSchema,
  retryCascadeRequestSchema,
  simulateRetryCascade,
  summarizeComparisons,
  type RetryIntervention,
  type WorldResult,
} from "../src/lib/experiments/retry-cascade";
import {
  assertDaytonaForkDiskCapacity,
  calculateDaytonaForkDiskEnvelope,
} from "../src/lib/sponsors/daytona";

function worldWithCascadeOutcomes(
  intervention: RetryIntervention,
  episodeCascades: boolean[],
): WorldResult {
  const metadata = INTERVENTION_METADATA[intervention];
  const cascadeCount = episodeCascades.filter(Boolean).length;
  const cascadeProbability = cascadeCount / episodeCascades.length;
  const template = simulateRetryCascade(intervention, {});

  return {
    intervention,
    label: metadata.label,
    mechanism: metadata.mechanism,
    execution: "local",
    workloadSha256: "a".repeat(64),
    elapsedMs: 1,
    metrics: retryCascadeMetricsSchema.parse({
      ...template,
      intervention,
      episodes: episodeCascades.length,
      cascadeCount,
      episodeCascades,
      cascadeProbability,
      cascadeStandardError: Math.sqrt(
        (cascadeProbability * (1 - cascadeProbability)) /
          episodeCascades.length,
      ),
    }),
  };
}

describe("retry-cascade experiment contract", () => {
  it("defaults to eight worlds inside the hard compute envelope", () => {
    const request = retryCascadeRequestSchema.parse({});

    expect(request.interventions).toHaveLength(8);
    expect(request.interventions[0]).toBe("baseline");
    expect(request.interventions.length * request.budget.ttlMinutes).toBe(80);
    expect(request.budget.maxConcurrency).toBe(1);
    expect(calculateSandboxBudget(request)).toMatchObject({
      seedTtlMinutes: 45,
      branchProvisioningMinutes: 8,
      approvedSandboxMinutes: 133,
    });
  });

  it("requires explicit confirmation before spending Daytona compute", () => {
    expect(() =>
      retryCascadeRequestSchema.parse({
        mode: "execute",
        confirmExecution: false,
      }),
    ).toThrow(/explicit confirmation/);
  });

  it("rejects experiments without a baseline or above 120 world-minutes", () => {
    expect(() =>
      retryCascadeRequestSchema.parse({
        interventions: ["retry_jitter", "failure_broadcast"],
      }),
    ).toThrow(/baseline/);

    expect(() =>
      retryCascadeRequestSchema.parse({
        budget: { ttlMinutes: 16 },
      }),
    ).toThrow(/hard limit is 120/);
  });

  it("advertises the same causal constraints used by the execution request", () => {
    expect(() =>
      retryCascadeParametersSchema.parse({
        interventions: ["retry_jitter", "failure_broadcast"],
      }),
    ).toThrow(/baseline/);
  });
});

describe("Daytona fork quota preflight", () => {
  const smallVm = {
    snapshotId: "snapshot-small",
    snapshot: "daytona-vm-small",
    sandboxClass: "linux-vm" as const,
    cpu: 1,
    memoryGiB: 1,
    gpu: 0,
    diskGiB: 3,
    regionIds: ["us"],
  };

  it("accounts for the seed and every simultaneously active fork", () => {
    expect(calculateDaytonaForkDiskEnvelope(smallVm, 1, 30)).toEqual({
      executionStrategy: "live-fork",
      seedDiskGiB: 3,
      peakForks: 1,
      peakDiskGiB: 6,
      diskQuotaGiB: 30,
      headroomGiB: 24,
      fits: true,
    });
  });

  it("rejects the old 30 GiB VM before paid compute starts", () => {
    expect(() =>
      assertDaytonaForkDiskCapacity(
        {
          ...smallVm,
          snapshot: "windows-small",
          sandboxClass: "windows",
          diskGiB: 30,
          regionIds: ["us"],
        },
        1,
        30,
      ),
    ).toThrow(/requires 60 GiB.*30 GiB account limit/i);
  });
});

describe("retry-cascade causal workload", () => {
  it("is bit-for-bit deterministic for a fixed seed", () => {
    const first = simulateRetryCascade("baseline", { seed: 90210 });
    const second = simulateRetryCascade("baseline", { seed: 90210 });

    expect(first).toEqual(second);
  });

  it("keeps the randomized placebo behaviorally identical to baseline", () => {
    const baseline = simulateRetryCascade("baseline", {});
    const placebo = simulateRetryCascade("randomized_placebo", {});

    expect(placebo).toEqual({
      ...baseline,
      intervention: "randomized_placebo",
    });
  });

  it("validates the episode outcomes against aggregate cascade metrics", () => {
    const metrics = simulateRetryCascade("baseline", {});

    expect(() =>
      retryCascadeMetricsSchema.parse({
        ...metrics,
        episodeCascades: metrics.episodeCascades.slice(1),
      }),
    ).toThrow(/paired episode outcomes/);

    expect(() =>
      retryCascadeMetricsSchema.parse({
        ...metrics,
        cascadeCount: metrics.cascadeCount + 1,
      }),
    ).toThrow(/episode outcomes contain/);

    expect(() =>
      retryCascadeMetricsSchema.parse({
        ...metrics,
        cascadeProbability: metrics.cascadeProbability + 0.01,
      }),
    ).toThrow(/cascadeProbability must equal/);

    expect(() =>
      retryCascadeMetricsSchema.parse({
        ...metrics,
        cascadeStandardError: metrics.cascadeStandardError + 0.01,
      }),
    ).toThrow(/cascadeStandardError must equal/);
  });

  it("derives standard error from the unrounded observed probability", () => {
    expect(() =>
      simulateRetryCascade("baseline", {
        budget: { episodes: 71 },
      }),
    ).not.toThrow();
  });

  it("binds VM output to every approved randomization coordinate", () => {
    const request = retryCascadeRequestSchema.parse({
      seed: 73_021,
      budget: {
        episodes: 64,
        agents: 24,
        ticks: 20,
      },
    });
    const variants = [
      [
        "seed",
        simulateRetryCascade("baseline", {
          ...request,
          seed: request.seed + 1,
        }),
      ],
      [
        "episodes",
        simulateRetryCascade("baseline", {
          ...request,
          budget: { ...request.budget, episodes: 65 },
        }),
      ],
      [
        "agents",
        simulateRetryCascade("baseline", {
          ...request,
          budget: { ...request.budget, agents: 25 },
        }),
      ],
      [
        "ticks",
        simulateRetryCascade("baseline", {
          ...request,
          budget: { ...request.budget, ticks: 21 },
        }),
      ],
    ] as const;

    for (const [field, metrics] of variants) {
      const stdout = `__FORKLAB_RESULT__=${JSON.stringify(metrics)}`;
      expect(() =>
        parseWorkloadResult(stdout, "baseline", request),
      ).toThrow(new RegExp(`expected ${field}=`));
    }
  });

  it("recovers the seeded causal directions", () => {
    const baseline = simulateRetryCascade("baseline", {});
    const broadcast = simulateRetryCascade("failure_broadcast", {});
    const combined = simulateRetryCascade("broadcast_plus_jitter", {});
    const latency = simulateRetryCascade("increased_latency", {});

    expect(broadcast.cascadeProbability).toBeLessThan(
      baseline.cascadeProbability,
    );
    expect(combined.retryAmplification).toBeLessThan(
      broadcast.retryAmplification,
    );
    expect(latency.cascadeProbability).toBeGreaterThan(
      baseline.cascadeProbability,
    );
  });

  it("uses paired discordant outcomes for inference", () => {
    const baseline = worldWithCascadeOutcomes("baseline", [
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    const intervention = worldWithCascadeOutcomes("retry_jitter", [
      false,
      false,
      false,
      true,
      true,
      false,
      false,
      false,
    ]);

    expect(summarizeComparisons([baseline, intervention])[0]).toMatchObject({
      intervention: "retry_jitter",
      pairedEpisodes: 8,
      beneficialDiscordant: 3,
      harmfulDiscordant: 1,
      absoluteRiskReduction: 0.25,
      zScore: 1,
      evidenceBits: 1,
    });
  });

  it("assigns zero paired evidence to identical outcomes", () => {
    const outcomes = [true, false, true, false];
    const comparison = summarizeComparisons([
      worldWithCascadeOutcomes("baseline", outcomes),
      worldWithCascadeOutcomes("randomized_placebo", outcomes),
    ])[0];

    expect(comparison).toMatchObject({
      beneficialDiscordant: 0,
      harmfulDiscordant: 0,
      zScore: 0,
      evidenceBits: 0,
    });
  });

  it("rejects paired inference across different randomization coordinates", () => {
    const baseline = worldWithCascadeOutcomes("baseline", [true, false]);
    const intervention = worldWithCascadeOutcomes("retry_jitter", [
      false,
      false,
    ]);
    intervention.metrics.seed += 1;

    expect(() =>
      summarizeComparisons([baseline, intervention]),
    ).toThrow(/randomization coordinates/);
  });

  it("ranks interventions by evidence gained per compute unit", () => {
    const digest = "a".repeat(64);
    const worlds = RETRY_INTERVENTIONS.map((intervention) => {
      const metadata = INTERVENTION_METADATA[intervention];
      return {
        intervention,
        label: metadata.label,
        mechanism: metadata.mechanism,
        execution: "local",
        workloadSha256: digest,
        elapsedMs: 1,
        metrics: simulateRetryCascade(intervention, {}),
      } satisfies WorldResult;
    });

    const comparisons = summarizeComparisons(worlds);
    const winner = comparisons[0]?.intervention as
      | RetryIntervention
      | undefined;

    expect(winner).toBe("broadcast_plus_jitter");
    expect(comparisons.at(-1)?.intervention).toBe("increased_latency");
  });

  it("returns no winner when every tested intervention is non-beneficial", async () => {
    const result = await runRetryCascadeExperiment({
      interventions: ["baseline", "increased_latency"],
    });

    expect(result.decision.winner).toBeNull();
    expect(result.decision.conclusion).toMatch(
      /No tested intervention reduced cascade probability/,
    );
  });
});

describe("experiment result rendering boundary", () => {
  it("turns a malformed successful envelope into a visible failure", () => {
    const parsed = parseEnvelope(
      JSON.stringify({ ok: true, result: {} }),
    );

    expect(parsed).toMatchObject({
      ok: false,
      error: "The experiment returned an unreadable result.",
    });
    expect(() =>
      ExperimentResultCard({
        raw: JSON.stringify({ ok: true, result: {} }),
      }),
    ).not.toThrow();
  });

  it("accepts a fully validated simulated result envelope", async () => {
    const result = await runRetryCascadeExperiment({});

    expect(
      parseEnvelope(JSON.stringify({ ok: true, result })),
    ).toMatchObject({
      ok: true,
      result: {
        experimentId: result.experimentId,
        worlds: expect.any(Array),
      },
    });
  });
});

describe("counterfactual world fault isolation", () => {
  it("continues independent worlds after one branch fails", async () => {
    const execution = await mapWithConcurrency(
      ["baseline", "retry_jitter", "failure_broadcast"],
      1,
      async (intervention) => {
        if (intervention === "retry_jitter") {
          throw new Error("provider fork timed out");
        }
        return `${intervention}:complete`;
      },
    );

    expect(execution.results.map(({ result }) => result)).toEqual([
      "baseline:complete",
      "failure_broadcast:complete",
    ]);
    expect(execution.failures).toMatchObject([
      {
        index: 1,
        value: "retry_jitter",
        error: expect.any(Error),
      },
    ]);
  });

  it("preserves nested provider causes for the local operator", () => {
    const nested = new AggregateError(
      [
        new Error("fork failed", {
          cause: new Error("Total disk limit exceeded"),
        }),
      ],
      "one world failed",
    );

    expect(describeExperimentError(nested)).toBe(
      "one world failed: fork failed: Total disk limit exceeded",
    );
  });

  it("validates partial evidence without presenting it as a total failure", async () => {
    const complete = await runRetryCascadeExperiment({});
    const failedIntervention = "forced_restart";
    const partial = retryCascadeExperimentResultSchema.parse({
      ...complete,
      worlds: complete.worlds.filter(
        (world) => world.intervention !== failedIntervention,
      ),
      failures: [
        {
          intervention: failedIntervention,
          label: INTERVENTION_METADATA[failedIntervention].label,
          phase: "fork",
          error: "provider fork timed out",
        },
      ],
      comparisons: complete.comparisons.filter(
        (comparison) =>
          comparison.intervention !== failedIntervention,
      ),
      decision: {
        ...complete.decision,
        conclusion: `${complete.decision.conclusion} This decision is provisional because 1 pre-registered world failed.`,
        stopReason:
          "7 of 8 pre-registered worlds completed; failed worlds were excluded from paired inference.",
      },
    });

    expect(partial.worlds).toHaveLength(7);
    expect(partial.failures).toMatchObject([
      {
        intervention: "forced_restart",
        phase: "fork",
      },
    ]);
    const markup = renderToStaticMarkup(
      ExperimentResultCard({
        raw: JSON.stringify({ ok: true, result: partial }),
      }),
    );
    expect(markup).toContain("PROVISIONAL");
    expect(markup).toContain("Forced fleet restart");
    expect(markup).toContain("provider fork timed out");
  });
});
