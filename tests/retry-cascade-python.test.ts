import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { RETRY_CASCADE_PYTHON_SOURCE } from "../src/lib/experiments/retry-cascade-python";
import {
  RETRY_INTERVENTIONS,
  retryCascadeMetricsSchema,
  retryCascadeRequestSchema,
  simulateRetryCascade,
  type RetryCascadeMetrics,
  type RetryIntervention,
} from "../src/lib/experiments/retry-cascade";

const RESULT_PREFIX = "__FORKLAB_RESULT__=";

function runPythonWorkload(
  intervention: RetryIntervention,
): RetryCascadeMetrics {
  const request = retryCascadeRequestSchema.parse({
    seed: 73_021,
    budget: {
      episodes: 64,
      agents: 24,
      ticks: 20,
    },
  });
  const result = spawnSync("python3", ["-c", RETRY_CASCADE_PYTHON_SOURCE], {
    encoding: "utf8",
    env: {
      ...process.env,
      FORKLAB_CONFIG: JSON.stringify({ intervention, request }),
    },
  });

  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);

  const outputLine = result.stdout
    .trim()
    .split("\n")
    .findLast((line) => line.startsWith(RESULT_PREFIX));
  expect(outputLine).toBeDefined();

  return retryCascadeMetricsSchema.parse(
    JSON.parse(outputLine!.slice(RESULT_PREFIX.length)),
  );
}

describe("Daytona Python retry-cascade workload", () => {
  it.each(RETRY_INTERVENTIONS)(
    "stays bit-for-bit aligned with TypeScript for %s",
    (intervention) => {
      const request = retryCascadeRequestSchema.parse({
        seed: 73_021,
        budget: {
          episodes: 64,
          agents: 24,
          ticks: 20,
        },
      });

      expect(runPythonWorkload(intervention)).toEqual(
        simulateRetryCascade(intervention, request),
      );
    },
  );
});
