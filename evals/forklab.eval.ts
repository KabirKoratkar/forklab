import { Eval } from "braintrust";

import {
  rankInterventions,
  type InterventionCandidate,
} from "../src/lib/acquisition";

type AcquisitionCase = {
  candidates: InterventionCandidate[];
};

Eval("forklab-acquisition-policy", {
  data: (): Array<{ input: AcquisitionCase; expected: string }> => [
    {
      input: {
        candidates: [
          {
            id: "cheap-discriminator",
            priorEntropy: 1,
            outcomes: [
              { probability: 0.5, posteriorEntropy: 0.1 },
              { probability: 0.5, posteriorEntropy: 0.3 },
            ],
            computeCost: 0.5,
          },
          {
            id: "expensive-confirmation",
            priorEntropy: 1,
            outcomes: [
              { probability: 0.5, posteriorEntropy: 0.05 },
              { probability: 0.5, posteriorEntropy: 0.15 },
            ],
            computeCost: 3,
          },
        ],
      },
      expected: "cheap-discriminator",
    },
  ],
  task: async (input) => rankInterventions(input.candidates)[0]?.id ?? "",
  scores: [
    ({ output, expected }) => ({
      name: "correct_intervention",
      score: output === expected ? 1 : 0,
    }),
  ],
});
