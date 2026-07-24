"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import {
  calculateSandboxBudget,
  retryCascadeExperimentResultSchema,
  retryCascadeRequestSchema,
  type RetryCascadeExperimentResult,
  type RetryCascadeRequest,
} from "@/lib/experiments/retry-cascade";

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

type ApprovalEnvelope = {
  ok: boolean;
  approvalToken?: string;
  expiresAt?: number;
  snapshotResources?: NonNullable<
    RetryCascadeExperimentResult["budget"]["snapshotResources"]
  >;
  resourceEnvelope?: {
    vCpuMinutes: number;
    memoryGiBMinutes: number;
    gpuMinutes: number;
  };
  error?: string;
};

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
        <small>{mode === "daytona" ? "DAYTONA WORLDS LIVE" : "LOCAL TWIN"}</small>
        <strong>
          {mode === "daytona"
            ? "Forking, executing, and collecting evidence…"
            : "Running paired counterfactual episodes…"}
        </strong>
      </div>
    </div>
  );
}

export function DaytonaApprovalCard({
  request,
  idempotencyKey,
  respond,
}: {
  request: Omit<RetryCascadeRequest, "mode" | "confirmExecution">;
  idempotencyKey: string;
  respond: (result: unknown) => Promise<void>;
}) {
  const [state, setState] = useState<
    "idle" | "preparing" | "armed" | "running"
  >("idle");
  const [prepared, setPrepared] = useState<ApprovalEnvelope | null>(
    null,
  );
  const [preflightError, setPreflightError] = useState<string | null>(
    null,
  );
  const requestController = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      requestController.current?.abort();
    },
    [],
  );

  const validation = retryCascadeRequestSchema.safeParse({
    ...request,
    mode: "execute",
    confirmExecution: true,
  });

  if (!validation.success) {
    const error = validation.error.issues
      .map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`)
      .join("; ");

    return (
      <div className="experiment-card experiment-error">
        <small>INVALID EXPERIMENT CONTRACT</small>
        <strong>{error}</strong>
        <button
          type="button"
          className="decline-button"
          onClick={() => respond({ ok: false, error })}
        >
          Return validation failure
        </button>
      </div>
    );
  }

  const executableRequest = validation.data;
  const budget = calculateSandboxBudget(executableRequest);

  const prepare = async () => {
    setState("preparing");
    setPreflightError(null);
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const prepareResponse = await fetch(
        "/api/experiments/retry-cascade",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "prepare",
            idempotencyKey,
            request,
          }),
          signal: controller.signal,
        },
      );
      const prepared =
        (await prepareResponse.json()) as ApprovalEnvelope;
      if (!prepareResponse.ok || !prepared.ok || !prepared.approvalToken) {
        throw new Error(
          prepared.error ?? "The local approval handshake was rejected.",
        );
      }
      if (!prepared.snapshotResources || !prepared.resourceEnvelope) {
        throw new Error(
          "Daytona did not return a complete VM resource profile.",
        );
      }

      setPrepared(prepared);
      setState("armed");
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      setPreflightError(
        error instanceof Error
          ? error.message
          : "The Daytona resource preflight failed.",
      );
      setState("idle");
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
    }
  };

  const execute = async () => {
    if (!prepared?.approvalToken) {
      setPreflightError(
        "Inspect the configured Daytona VM before authorizing it.",
      );
      return;
    }

    setState("running");
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const response = await fetch("/api/experiments/retry-cascade", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "execute",
          approvalToken: prepared.approvalToken,
          confirmation: "execute-daytona-worlds",
          idempotencyKey,
          request,
        }),
        signal: controller.signal,
      });
      const payload = (await response.json()) as ToolEnvelope;
      await respond(payload);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      await respond({
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "The browser lost contact with the experiment.",
      });
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
    }
  };

  const cancel = async () => {
    requestController.current?.abort();
    requestController.current = null;
    try {
      await fetch("/api/experiments/retry-cascade", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "cancel",
          idempotencyKey,
          request,
        }),
      });
    } catch {
      // The approval token is still short-lived and unguessable if this
      // best-effort revocation cannot reach the local endpoint.
    }

    await respond({
      ok: false,
      cancelled: true,
      error: "Execution declined. No Daytona sandboxes were created.",
    });
  };

  if (state === "running") {
    return <ExperimentRunningCard mode="daytona" />;
  }

  const resources = prepared?.snapshotResources;
  const resourceEnvelope = prepared?.resourceEnvelope;
  const isArmed =
    state === "armed" && Boolean(resources && resourceEnvelope);

  return (
    <div className="experiment-card approval-card">
      <div className="experiment-card-head">
        <div>
          <small>
            {isArmed
              ? "RESOURCES VERIFIED / FINAL CHECKPOINT"
              : "HUMAN CHECKPOINT / EXTERNAL COMPUTE"}
          </small>
          <h3>
            {isArmed
              ? "Authorize the resolved VM fleet?"
              : "Inspect the counterfactual fleet"}
          </h3>
        </div>
        <span className="approval-lock">
          {isArmed ? "ARMED" : "LOCKED"}
        </span>
      </div>

      <p>
        One immutable seed will be forked into {budget.worlds} isolated worlds.
        Each branch changes exactly one retry policy, runs the same seeded
        workload, returns bounded metrics, and is then deleted.
      </p>

      <div className="approval-metrics">
        <div>
          <small>APPROVED ENVELOPE</small>
          <strong>{budget.approvedSandboxMinutes}</strong>
          <span>sandbox-min</span>
        </div>
        <div>
          <small>{isArmed ? "VM PROFILE" : "PEAK FORKS"}</small>
          <strong>
            {isArmed
              ? `${resources?.cpu} / ${resources?.memoryGiB}`
              : budget.maxConcurrency}
          </strong>
          <span>{isArmed ? "vCPU / GiB" : "parallel"}</span>
        </div>
        <div>
          <small>{isArmed ? "CPU ENVELOPE" : "BRANCH TTL"}</small>
          <strong>
            {isArmed
              ? resourceEnvelope?.vCpuMinutes
              : budget.ttlMinutes}
          </strong>
          <span>{isArmed ? "vCPU-min" : "minutes"}</span>
        </div>
      </div>

      <div className="approval-guards">
        {resources ? (
          <span>
            {resources.snapshot.toUpperCase()} /{" "}
            {resources.sandboxClass.toUpperCase()} / {resources.gpu} GPU /{" "}
            {resources.diskGiB} GIB DISK
          </span>
        ) : null}
        <span>ONE-TIME LOCAL APPROVAL</span>
        <span>OUTBOUND NETWORK BLOCKED</span>
        <span>TTL + BOUNDED RECONCILIATION</span>
        <span>COMMON ANCESTOR</span>
      </div>

      {preflightError ? (
        <p className="approval-error">{preflightError}</p>
      ) : null}

      <div className="approval-actions">
        <button
          type="button"
          className="approve-button"
          onClick={isArmed ? execute : prepare}
          disabled={state === "preparing"}
        >
          {state === "preparing"
            ? "Resolving Daytona resources…"
            : isArmed
              ? `Confirm and run ${budget.worlds} worlds`
              : "Inspect configured VM (no compute)"}
        </button>
        <button type="button" className="decline-button" onClick={cancel}>
          Keep simulation only
        </button>
      </div>
    </div>
  );
}

export function ExperimentResultCard({
  raw,
}: {
  raw: string;
}) {
  const envelope = parseEnvelope(raw);

  if (envelope.ok === false) {
    return (
      <div
        className={`experiment-card experiment-error ${
          envelope.cancelled ? "experiment-cancelled" : ""
        }`}
      >
        <small>{envelope.cancelled ? "EXECUTION SKIPPED" : "RUN FAILED"}</small>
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
              ? "DAYTONA CAUSAL EVIDENCE"
              : "DETERMINISTIC DRY RUN"}
          </small>
          <h3>
            {hasWinner
              ? winner?.label
              : "No intervention cleared baseline"}
          </h3>
        </div>
        <span className={result.mode === "execute" ? "evidence-live" : "evidence-sim"}>
          {result.mode === "execute" ? "OBSERVED" : "SIMULATED"}
        </span>
      </div>

      <p className="result-conclusion">{result.decision.conclusion}</p>

      <div className="result-metrics">
        <div>
          <small>BASELINE CASCADE</small>
          <strong>
            {((baseline?.metrics.cascadeProbability ?? 0) * 100).toFixed(1)}%
          </strong>
        </div>
        <div>
          <small>{hasWinner ? "WINNER CASCADE" : "REFERENCE CASCADE"}</small>
          <strong>
            {(
              (selectedWorld?.metrics.cascadeProbability ?? 0) * 100
            ).toFixed(1)}
            %
          </strong>
        </div>
        <div>
          <small>RETRY AMPLIFICATION</small>
          <strong>
            {(selectedWorld?.metrics.retryAmplification ?? 0).toFixed(2)}×
          </strong>
        </div>
        <div>
          <small>WORLDS</small>
          <strong>{result.worlds.length}</strong>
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
            : "LOCAL TWIN"}
        </span>
      </div>
    </div>
  );
}
