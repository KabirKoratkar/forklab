export type CounterfactualOutcome = {
  probability: number;
  posteriorEntropy: number;
};

export type InterventionCandidate = {
  id: string;
  priorEntropy: number;
  outcomes: CounterfactualOutcome[];
  computeCost: number;
  latencyCost?: number;
  noveltyBonus?: number;
  riskPenalty?: number;
};

export type ScoredIntervention = InterventionCandidate & {
  expectedPosteriorEntropy: number;
  expectedInformationGain: number;
  utility: number;
};

const EPSILON = 1e-9;

function assertFiniteNonNegative(value: number, label: string) {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite, non-negative number`);
  }
}

/**
 * Scores an intervention by how much uncertainty its possible outcomes are
 * expected to remove, normalized by execution cost.
 */
export function scoreIntervention(
  candidate: InterventionCandidate,
): ScoredIntervention {
  assertFiniteNonNegative(candidate.priorEntropy, "priorEntropy");
  assertFiniteNonNegative(candidate.computeCost, "computeCost");

  if (candidate.outcomes.length === 0) {
    throw new RangeError("an intervention must define at least one outcome");
  }

  let probabilityMass = 0;
  let expectedPosteriorEntropy = 0;

  for (const [index, outcome] of candidate.outcomes.entries()) {
    assertFiniteNonNegative(outcome.probability, `outcomes[${index}].probability`);
    assertFiniteNonNegative(
      outcome.posteriorEntropy,
      `outcomes[${index}].posteriorEntropy`,
    );
    probabilityMass += outcome.probability;
    expectedPosteriorEntropy +=
      outcome.probability * outcome.posteriorEntropy;
  }

  if (Math.abs(probabilityMass - 1) > 1e-6) {
    throw new RangeError(
      `outcome probabilities must sum to 1; received ${probabilityMass}`,
    );
  }

  const expectedInformationGain = Math.max(
    0,
    candidate.priorEntropy - expectedPosteriorEntropy,
  );
  const totalCost =
    candidate.computeCost + (candidate.latencyCost ?? 0) + EPSILON;
  const utility =
    expectedInformationGain / totalCost +
    (candidate.noveltyBonus ?? 0) -
    (candidate.riskPenalty ?? 0);

  return {
    ...candidate,
    expectedPosteriorEntropy,
    expectedInformationGain,
    utility,
  };
}

export function rankInterventions(
  candidates: InterventionCandidate[],
): ScoredIntervention[] {
  return candidates
    .map(scoreIntervention)
    .sort(
      (left, right) =>
        right.utility - left.utility ||
        right.expectedInformationGain - left.expectedInformationGain ||
        left.id.localeCompare(right.id),
    );
}
