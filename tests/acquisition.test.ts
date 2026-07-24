import { describe, expect, it } from "vitest";

import {
  rankInterventions,
  scoreIntervention,
  type InterventionCandidate,
} from "../src/lib/acquisition";

const highValue: InterventionCandidate = {
  id: "ablate-leaky-feature",
  priorEntropy: 1.4,
  outcomes: [
    { probability: 0.6, posteriorEntropy: 0.2 },
    { probability: 0.4, posteriorEntropy: 0.5 },
  ],
  computeCost: 0.5,
  latencyCost: 0.1,
};

describe("causal acquisition policy", () => {
  it("computes expected information gain across counterfactual outcomes", () => {
    const result = scoreIntervention(highValue);

    expect(result.expectedPosteriorEntropy).toBeCloseTo(0.32);
    expect(result.expectedInformationGain).toBeCloseTo(1.08);
    expect(result.utility).toBeCloseTo(1.8);
  });

  it("ranks information gain relative to execution cost", () => {
    const expensiveClone: InterventionCandidate = {
      ...highValue,
      id: "expensive-clone",
      computeCost: 4,
    };

    const [first] = rankInterventions([expensiveClone, highValue]);
    expect(first.id).toBe(highValue.id);
  });

  it("rejects an invalid outcome distribution", () => {
    expect(() =>
      scoreIntervention({
        ...highValue,
        outcomes: [
          { probability: 0.8, posteriorEntropy: 0.2 },
          { probability: 0.8, posteriorEntropy: 0.4 },
        ],
      }),
    ).toThrow(/sum to 1/);
  });
});
