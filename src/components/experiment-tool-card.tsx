import { z } from "zod";

import { retryCascadeExperimentResultSchema } from "@/lib/experiments/retry-cascade";

const toolEnvelopeSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    result: retryCascadeExperimentResultSchema,
  }),
  z.object({
    ok: z.literal(false),
    error: z.string().optional(),
    cancelled: z.boolean().optional(),
  }),
]);

type ToolEnvelope = z.infer<typeof toolEnvelopeSchema>;

export function parseEnvelope(raw: string): ToolEnvelope {
  try {
    return toolEnvelopeSchema.parse(JSON.parse(raw));
  } catch {
    return {
      ok: false,
      error: "The experiment returned an unreadable result.",
    };
  }
}

export function ExperimentPreparingCard({
  label,
}: {
  label: string;
}) {
  return (
    <div className="experiment-card experiment-card-loading">
      <span className="experiment-pulse" aria-hidden="true" />
      <div>
        <small>COMPILING EXPERIMENT</small>
        <strong>{label}</strong>
      </div>
    </div>
  );
}

export function ExperimentRunningCard({
  mode,
}: {
  mode: "simulation" | "daytona";
}) {
  return (
    <div className="experiment-card experiment-card-loading">
      <span className="experiment-pulse" aria-hidden="true" />
      <div>
        <small>
          {mode === "daytona" ? "DAYTONA WORLDS LIVE" : "LOCAL TWIN"}
        </small>
        <strong>
          {mode === "daytona"
            ? "Forking, executing, and collecting evidence…"
            : "Running paired counterfactual episodes…"}
        </strong>
      </div>
    </div>
  );
}

export function ExperimentResultCard({ raw }: { raw: string }) {
  const envelope = parseEnvelope(raw);

  if (envelope.ok === false) {
    return (
      <div
        className={`experiment-card experiment-error ${
          envelope.cancelled ? "experiment-cancelled" : ""
        }`}
      >
        <small>
          {envelope.cancelled ? "EXECUTION SKIPPED" : "RUN FAILED"}
        </small>
        <strong>{envelope.error ?? "No result was returned."}</strong>
      </div>
    );
  }

  const result = envelope.result;
  const baseline = result.worlds.find(
    (world) => world.intervention === "baseline",
  );
  const winner = result.worlds.find(
    (world) => world.intervention === result.decision.winner,
  );
  const selectedWorld = winner ?? baseline;
  const hasWinner = Boolean(result.decision.winner && winner);
  const isPartial = result.failures.length > 0;
  const decisionComparison =
    result.comparisons.find(
      (comparison) =>
        comparison.intervention === result.decision.winner,
    ) ?? result.comparisons[0];

  return (
    <div className="experiment-card experiment-result">
      <div className="experiment-card-head">
        <div>
          <small>
            {result.mode === "execute"
              ? isPartial
                ? "DAYTONA PARTIAL CAUSAL EVIDENCE"
                : "DAYTONA CAUSAL EVIDENCE"
              : "DETERMINISTIC DRY RUN"}
          </small>
          <h3>
            {hasWinner
              ? winner?.label
              : "No intervention cleared baseline"}
          </h3>
        </div>
        <span
          className={
            isPartial
              ? "evidence-partial"
              : result.mode === "execute"
                ? "evidence-live"
                : "evidence-sim"
          }
        >
          {isPartial
            ? "PROVISIONAL"
            : result.mode === "execute"
              ? "OBSERVED"
              : "SIMULATED"}
        </span>
      </div>

      <p className="result-conclusion">{result.decision.conclusion}</p>

      <div className="result-metrics">
        <div>
          <small>BASELINE CASCADE</small>
          <strong>
            {baseline
              ? `${(baseline.metrics.cascadeProbability * 100).toFixed(
                  1,
                )}%`
              : "FAILED"}
          </strong>
        </div>
        <div>
          <small>
            {hasWinner ? "WINNER CASCADE" : "REFERENCE CASCADE"}
          </small>
          <strong>
            {selectedWorld
              ? `${(
                  selectedWorld.metrics.cascadeProbability * 100
                ).toFixed(1)}%`
              : "UNAVAILABLE"}
          </strong>
        </div>
        <div>
          <small>RETRY AMPLIFICATION</small>
          <strong>
            {selectedWorld
              ? `${selectedWorld.metrics.retryAmplification.toFixed(2)}×`
              : "UNAVAILABLE"}
          </strong>
        </div>
        <div>
          <small>WORLDS</small>
          <strong>
            {result.worlds.length}/{result.budget.worlds}
          </strong>
        </div>
      </div>

      <div className="world-strip">
        {result.worlds.map((world) => (
          <div className="world-line" key={world.intervention}>
            <span>{world.intervention.replaceAll("_", " ")}</span>
            <i>
              <b
                className={
                  world.intervention === result.decision.winner
                    ? "winner-bar"
                    : ""
                }
                style={{
                  width: `${Math.max(
                    2,
                    world.metrics.cascadeProbability * 100,
                  )}%`,
                }}
              />
            </i>
            <code>
              {(world.metrics.cascadeProbability * 100).toFixed(1)}%
            </code>
          </div>
        ))}
      </div>

      {result.failures.length > 0 ? (
        <div className="failed-worlds">
          <small>ISOLATED WORLD FAILURES</small>
          {result.failures.map((failure) => (
            <div key={failure.intervention}>
              <strong>{failure.label}</strong>
              <span>{failure.phase}</span>
              <p>{failure.error}</p>
            </div>
          ))}
        </div>
      ) : null}

      <div className="provenance-line">
        <span>SHA {result.provenance.workloadSha256.slice(0, 12)}</span>
        <span>SEED {result.seed}</span>
        <span>
          PAIRED N={decisionComparison?.pairedEpisodes ?? 0} / D+
          {decisionComparison?.beneficialDiscordant ?? 0} / D−
          {decisionComparison?.harmfulDiscordant ?? 0}
        </span>
        {result.budget.snapshotResources ? (
          <span>
            {result.budget.snapshotResources.snapshot.toUpperCase()} /{" "}
            {result.budget.snapshotResources.cpu} VCPU /{" "}
            {result.budget.snapshotResources.memoryGiB} GIB
          </span>
        ) : null}
        <span>
          {result.provenance.commonAncestor
            ? "ANCESTOR VERIFIED"
            : result.provenance.commonSnapshot
              ? "COMMON SNAPSHOT VERIFIED"
            : "LOCAL TWIN"}
        </span>
      </div>
    </div>
  );
}
