import { Eval } from "braintrust";

import {
  INTERVENTION_METADATA,
  RETRY_INTERVENTIONS,
  calculateSandboxBudget,
  retryCascadeRequestSchema,
  simulateRetryCascade,
  summarizeComparisons,
  type WorldResult,
} from "../src/lib/experiments/retry-cascade";

type RetryCascadeEvalInput = {
  seed: number;
};

type RetryCascadeEvalOutput = {
  winner: string;
  baselineCascade: number;
  broadcastCascade: number;
  latencyCascade: number;
  baselineAmplification: number;
  placeboAmplification: number;
  approvedSandboxMinutes: number;
  deterministicReplay: boolean;
};

Eval("forklab-retry-cascade-policy", {
  data: (): Array<{
    input: RetryCascadeEvalInput;
    expected: { winner: string };
  }> =>
    [17_291, 8_128, 44_001].map((seed) => ({
      input: { seed },
      expected: { winner: "broadcast_plus_jitter" },
    })),
  task: async ({ seed }): Promise<RetryCascadeEvalOutput> => {
    const request = retryCascadeRequestSchema.parse({ seed });
    const worlds = RETRY_INTERVENTIONS.map((intervention) => {
      const metadata = INTERVENTION_METADATA[intervention];
      return {
        intervention,
        label: metadata.label,
        mechanism: metadata.mechanism,
        execution: "local",
        workloadSha256: "0".repeat(64),
        elapsedMs: 0,
        metrics: simulateRetryCascade(intervention, request),
      } satisfies WorldResult;
    });
    const find = (intervention: (typeof RETRY_INTERVENTIONS)[number]) => {
      const world = worlds.find(
        (candidate) => candidate.intervention === intervention,
      );
      if (!world) {
        throw new Error(`${intervention} world is missing`);
      }
      return world.metrics;
    };
    const baseline = find("baseline");
    const replay = simulateRetryCascade("baseline", request);

    return {
      winner: summarizeComparisons(worlds)[0]?.intervention ?? "none",
      baselineCascade: baseline.cascadeProbability,
      broadcastCascade: find("failure_broadcast").cascadeProbability,
      latencyCascade: find("increased_latency").cascadeProbability,
      baselineAmplification: baseline.retryAmplification,
      placeboAmplification: find("randomized_placebo").retryAmplification,
      approvedSandboxMinutes:
        calculateSandboxBudget(request).approvedSandboxMinutes,
      deterministicReplay: JSON.stringify(baseline) === JSON.stringify(replay),
    };
  },
  scores: [
    ({ output, expected }) => ({
      name: "correct_intervention",
      score: output.winner === expected.winner ? 1 : 0,
    }),
    ({ output }) => ({
      name: "placebo_invariance",
      score:
        output.baselineAmplification === output.placeboAmplification ? 1 : 0,
    }),
    ({ output }) => ({
      name: "positive_control_direction",
      score: output.latencyCascade > output.baselineCascade ? 1 : 0,
    }),
    ({ output }) => ({
      name: "broadcast_effect",
      score: Math.max(
        0,
        Math.min(1, output.baselineCascade - output.broadcastCascade),
      ),
    }),
    ({ output }) => ({
      name: "budget_compliance",
      score: output.approvedSandboxMinutes <= 130 ? 1 : 0,
    }),
    ({ output }) => ({
      name: "deterministic_replay",
      score: output.deterministicReplay ? 1 : 0,
    }),
  ],
});
