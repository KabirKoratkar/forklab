"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  ExperimentPreparingCard,
  ExperimentResultCard,
  ExperimentRunningCard,
} from "@/components/experiment-tool-card";
import {
  calculateSandboxBudget,
  retryCascadeRequestSchema,
  type RetryCascadeExperimentResult,
  type RetryCascadeRequest,
} from "@/lib/experiments/retry-cascade";

type ExperimentInput = Pick<
  RetryCascadeRequest,
  "hypothesis" | "seed" | "interventions" | "budget"
>;

type ResultEnvelope =
  | { ok: true; result: RetryCascadeExperimentResult }
  | {
      ok: false;
      error?: string;
      cancelled?: boolean;
    };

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
    peakDiskGiB: number;
    diskQuotaGiB: number;
    diskHeadroomGiB: number;
    executionStrategy: "common-snapshot" | "live-fork";
  };
  error?: string;
};

type Phase =
  | "idle"
  | "simulating"
  | "preparing"
  | "armed"
  | "running";

const parsedDefault = retryCascadeRequestSchema.parse({});
const INITIAL_INPUT: ExperimentInput = {
  hypothesis: parsedDefault.hypothesis,
  seed: parsedDefault.seed,
  interventions: parsedDefault.interventions,
  budget: parsedDefault.budget,
};

async function postJson<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ response: Response; payload: T }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  let payload: T;
  try {
    payload = (await response.json()) as T;
  } catch {
    throw new Error(`The server returned HTTP ${response.status} without JSON.`);
  }
  return { response, payload };
}

function createIdempotencyKey() {
  return `console_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function ExperimentConsole() {
  const [input, setInput] = useState<ExperimentInput>(() => ({
    ...INITIAL_INPUT,
    interventions: [...INITIAL_INPUT.interventions],
    budget: { ...INITIAL_INPUT.budget },
  }));
  const [phase, setPhase] = useState<Phase>("idle");
  const [approval, setApproval] = useState<ApprovalEnvelope | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(
    null,
  );
  const [resultEnvelope, setResultEnvelope] =
    useState<ResultEnvelope | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interpretation, setInterpretation] = useState<string | null>(
    null,
  );
  const [interpretationError, setInterpretationError] = useState<
    string | null
  >(null);
  const requestController = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      requestController.current?.abort();
    },
    [],
  );

  const validation = useMemo(
    () =>
      retryCascadeRequestSchema.safeParse({
        ...input,
        mode: "execute",
        confirmExecution: true,
      }),
    [input],
  );
  const budget = validation.success
    ? calculateSandboxBudget(validation.data)
    : null;
  const busy = phase !== "idle" && phase !== "armed";

  const updateBudget = (
    field: keyof ExperimentInput["budget"],
    value: number,
  ) => {
    setInput((current) => ({
      ...current,
      budget: { ...current.budget, [field]: value },
    }));
  };

  const interpret = async (
    result: RetryCascadeExperimentResult,
    signal?: AbortSignal,
  ) => {
    setInterpretation(null);
    setInterpretationError(null);
    try {
      const { response, payload } = await postJson<{
        ok: boolean;
        analysis?: string;
        error?: string;
      }>(
        "/api/experiments/retry-cascade/interpret",
        { result },
        signal,
      );
      if (!response.ok || !payload.ok || !payload.analysis) {
        throw new Error(
          payload.error ?? "Fireworks did not return an interpretation.",
        );
      }
      setInterpretation(payload.analysis);
    } catch (interpretError) {
      if (signal?.aborted) {
        return;
      }
      setInterpretationError(
        interpretError instanceof Error
          ? interpretError.message
          : "Fireworks interpretation was unavailable.",
      );
    }
  };

  const simulate = async () => {
    if (!validation.success) {
      setError(
        validation.error.issues
          .map(
            (issue) =>
              `${issue.path.join(".") || "request"}: ${issue.message}`,
          )
          .join("; "),
      );
      return;
    }

    setPhase("simulating");
    setError(null);
    setResultEnvelope(null);
    setInterpretation(null);
    setInterpretationError(null);
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const { response, payload } = await postJson<ResultEnvelope>(
        "/api/experiments/retry-cascade/simulate",
        input,
        controller.signal,
      );
      setResultEnvelope(payload);
      if (!response.ok || !payload.ok) {
        return;
      }
      await interpret(payload.result, controller.signal);
    } catch (simulationError) {
      if (!controller.signal.aborted) {
        setError(
          simulationError instanceof Error
            ? simulationError.message
            : "Simulation failed.",
        );
      }
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
      setPhase("idle");
    }
  };

  const prepare = async () => {
    if (!validation.success) {
      setError("Fix the experiment contract before Daytona preflight.");
      return;
    }

    const key = createIdempotencyKey();
    setIdempotencyKey(key);
    setPhase("preparing");
    setError(null);
    setResultEnvelope(null);
    setInterpretation(null);
    setInterpretationError(null);
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const { response, payload } = await postJson<ApprovalEnvelope>(
        "/api/experiments/retry-cascade",
        { action: "prepare", idempotencyKey: key, request: input },
        controller.signal,
      );
      if (
        !response.ok ||
        !payload.ok ||
        !payload.approvalToken ||
        !payload.snapshotResources ||
        !payload.resourceEnvelope
      ) {
        throw new Error(
          payload.error ?? "Daytona resource preflight was rejected.",
        );
      }
      setApproval(payload);
      setPhase("armed");
    } catch (prepareError) {
      if (!controller.signal.aborted) {
        setError(
          prepareError instanceof Error
            ? prepareError.message
            : "Daytona resource preflight failed.",
        );
      }
      setPhase("idle");
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
    }
  };

  const execute = async () => {
    if (!approval?.approvalToken || !idempotencyKey) {
      setError("Run the no-compute Daytona preflight first.");
      return;
    }

    setPhase("running");
    setError(null);
    const controller = new AbortController();
    requestController.current = controller;
    try {
      const { response, payload } = await postJson<ResultEnvelope>(
        "/api/experiments/retry-cascade",
        {
          action: "execute",
          approvalToken: approval.approvalToken,
          confirmation: "execute-daytona-worlds",
          idempotencyKey,
          request: input,
        },
        controller.signal,
      );
      setResultEnvelope(payload);
      if (!response.ok || !payload.ok) {
        return;
      }
      await interpret(payload.result, controller.signal);
    } catch (executionError) {
      if (!controller.signal.aborted) {
        setError(
          executionError instanceof Error
            ? executionError.message
            : "Daytona execution failed.",
        );
      }
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
      }
      setApproval(null);
      setIdempotencyKey(null);
      setPhase("idle");
    }
  };

  const cancelApproval = async () => {
    if (idempotencyKey) {
      try {
        await postJson("/api/experiments/retry-cascade", {
          action: "cancel",
          idempotencyKey,
          request: input,
        });
      } catch {
        // The one-time token also expires after five minutes.
      }
    }
    setApproval(null);
    setIdempotencyKey(null);
    setPhase("idle");
    setError(null);
  };

  return (
    <section className="experiment-shell" aria-label="ForkLab operator">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Direct experiment console</span>
          <h2>Run the counterfactual acquisition policy</h2>
        </div>
        <span className="live-indicator">
          <i aria-hidden="true" />
          3-SPONSOR PATH
        </span>
      </div>

      <div className="experiment-console-frame">
        <div className="experiment-config">
          <div className="console-intro">
            <small>PRE-REGISTERED HYPOTHESIS</small>
            <p>
              Rehearse locally, inspect Daytona resources without spending
              compute, then authorize the same immutable request.
            </p>
          </div>

          <fieldset disabled={phase !== "idle"}>
            <label className="hypothesis-field">
              <span>Hypothesis</span>
              <textarea
                value={input.hypothesis}
                onChange={(event) =>
                  setInput((current) => ({
                    ...current,
                    hypothesis: event.target.value,
                  }))
                }
                rows={4}
              />
            </label>

            <div className="console-fields">
              <label>
                <span>Seed</span>
                <input
                  type="number"
                  min={1}
                  value={input.seed}
                  onChange={(event) =>
                    setInput((current) => ({
                      ...current,
                      seed: Number(event.target.value),
                    }))
                  }
                />
              </label>
              <label>
                <span>Episodes</span>
                <input
                  type="number"
                  min={64}
                  max={256}
                  value={input.budget.episodes}
                  onChange={(event) =>
                    updateBudget("episodes", Number(event.target.value))
                  }
                />
              </label>
              <label>
                <span>Agents</span>
                <input
                  type="number"
                  min={24}
                  max={96}
                  value={input.budget.agents}
                  onChange={(event) =>
                    updateBudget("agents", Number(event.target.value))
                  }
                />
              </label>
              <label>
                <span>Ticks</span>
                <input
                  type="number"
                  min={20}
                  max={64}
                  value={input.budget.ticks}
                  onChange={(event) =>
                    updateBudget("ticks", Number(event.target.value))
                  }
                />
              </label>
              <label>
                <span>Branch TTL</span>
                <input
                  type="number"
                  min={3}
                  max={15}
                  value={input.budget.ttlMinutes}
                  onChange={(event) =>
                    updateBudget("ttlMinutes", Number(event.target.value))
                  }
                />
              </label>
              <label>
                <span>Timeout sec</span>
                <input
                  type="number"
                  min={15}
                  max={120}
                  value={input.budget.timeoutSeconds}
                  onChange={(event) =>
                    updateBudget(
                      "timeoutSeconds",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
            </div>
          </fieldset>

          <div className="budget-ribbon">
            <div>
              <small>WORLDS</small>
              <strong>{budget?.worlds ?? "—"}</strong>
            </div>
            <div>
              <small>PEAK FORKS</small>
              <strong>{budget?.maxConcurrency ?? "—"}</strong>
            </div>
            <div>
              <small>ORCH. RESERVE</small>
              <strong>{budget?.seedTtlMinutes ?? "—"}</strong>
            </div>
            <div>
              <small>APPROVAL ENVELOPE</small>
              <strong>{budget?.approvedSandboxMinutes ?? "—"}</strong>
            </div>
          </div>
          <p className="quota-note">
            The no-compute inspection must prove the live seed plus peak
            forks fit inside the Daytona disk tier before approval is enabled.
          </p>

          <div className="console-actions">
            <button
              type="button"
              className="secondary-console-action"
              onClick={simulate}
              disabled={busy || phase === "armed" || !validation.success}
            >
              Run local rehearsal
            </button>
            <button
              type="button"
              className="primary-console-action"
              onClick={prepare}
              disabled={busy || phase === "armed" || !validation.success}
            >
              Inspect Daytona VM — no compute
            </button>
          </div>
        </div>

        <div className="experiment-output" aria-live="polite">
          {phase === "simulating" ? (
            <ExperimentRunningCard mode="simulation" />
          ) : null}
          {phase === "preparing" ? (
            <ExperimentPreparingCard label="Resolving Daytona VM resources" />
          ) : null}
          {phase === "running" ? (
            <ExperimentRunningCard mode="daytona" />
          ) : null}

          {phase === "armed" &&
          approval?.snapshotResources &&
          approval.resourceEnvelope &&
          budget ? (
            <div className="experiment-card approval-card">
              <div className="experiment-card-head">
                <div>
                  <small>RESOURCES VERIFIED / FINAL CHECKPOINT</small>
                  <h3>Authorize the sequential Daytona worlds?</h3>
                </div>
                <span className="approval-lock">ARMED</span>
              </div>
              <p>
                The request is frozen. Daytona will create all{" "}
                {budget.worlds} worlds sequentially from one immutable
                snapshot, deleting each world after its metrics return.
              </p>
              <div className="approval-metrics">
                <div>
                  <small>ENVELOPE</small>
                  <strong>{budget.approvedSandboxMinutes}</strong>
                  <span>sandbox-min</span>
                </div>
                <div>
                  <small>VM PROFILE</small>
                  <strong>
                    {approval.snapshotResources.cpu} /{" "}
                    {approval.snapshotResources.memoryGiB}
                  </strong>
                  <span>vCPU / GiB</span>
                </div>
                <div>
                  <small>PEAK DISK</small>
                  <strong>
                    {approval.resourceEnvelope.peakDiskGiB} /{" "}
                    {approval.resourceEnvelope.diskQuotaGiB}
                  </strong>
                  <span>
                    GiB · {approval.resourceEnvelope.diskHeadroomGiB} free
                  </span>
                </div>
              </div>
              <div className="approval-guards">
                <span>ONE-TIME 5-MINUTE TOKEN</span>
                <span>OUTBOUND NETWORK BLOCKED</span>
                <span>ONE WORLD AT A TIME</span>
                <span>
                  {approval.resourceEnvelope.executionStrategy ===
                  "live-fork"
                    ? "COMMON ANCESTOR"
                    : "COMMON SNAPSHOT"}
                </span>
                <span>DISK QUOTA PROVEN</span>
              </div>
              <div className="approval-actions">
                <button
                  type="button"
                  className="approve-button"
                  onClick={execute}
                >
                  Confirm and run {budget.worlds} worlds
                </button>
                <button
                  type="button"
                  className="decline-button"
                  onClick={cancelApproval}
                >
                  Revoke approval
                </button>
              </div>
            </div>
          ) : null}

          {error ? (
            <div className="experiment-card experiment-error">
              <small>REQUEST STOPPED</small>
              <strong>{error}</strong>
            </div>
          ) : null}

          {resultEnvelope ? (
            <ExperimentResultCard raw={JSON.stringify(resultEnvelope)} />
          ) : null}

          {interpretation ? (
            <div className="interpretation-card">
              <small>FIREWORKS / BRAINTRUST-TRACED READOUT</small>
              <p>{interpretation}</p>
            </div>
          ) : null}
          {interpretationError ? (
            <p className="interpretation-error">
              Evidence is valid; optional Fireworks readout failed:{" "}
              {interpretationError}
            </p>
          ) : null}

          {phase === "idle" && !resultEnvelope && !error ? (
            <div className="console-empty">
              <span>01</span>
              <strong>Rehearse</strong>
              <i />
              <span>02</span>
              <strong>Preflight</strong>
              <i />
              <span>03</span>
              <strong>Authorize</strong>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
