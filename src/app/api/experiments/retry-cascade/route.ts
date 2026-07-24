import { createHash, randomBytes } from "node:crypto";

import { NextResponse } from "next/server";
import { ZodError } from "zod";

import {
  describeExperimentError,
  runRetryCascadeExperiment,
} from "@/lib/experiments/run-retry-cascade";
import {
  INTERVENTION_METADATA,
  calculateSandboxBudget,
  retryCascadeRequestSchema,
} from "@/lib/experiments/retry-cascade";
import {
  assertDaytonaForkDiskCapacity,
  assertNoActiveForkLabFleet,
  assertDaytonaSnapshotRegion,
  getDaytonaDiskQuotaGiB,
  getDaytonaSnapshotResources,
  type DaytonaForkDiskEnvelope,
  type DaytonaSnapshotResources,
} from "@/lib/sponsors/daytona";

export const maxDuration = 300;
export const runtime = "nodejs";

const CONFIRMATION = "execute-daytona-worlds";
const EXECUTION_ENABLED = "enabled";
const IDEMPOTENCY_TTL_MS = 30 * 60 * 1_000;
const APPROVAL_TTL_MS = 5 * 60 * 1_000;
const LOOPBACK_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
]);

type ExecutionPayload = {
  ok: boolean;
  result?: Awaited<ReturnType<typeof runRetryCascadeExperiment>>;
  error?: string;
};

type CompletedExecution = {
  requestHash: string;
  payload: ExecutionPayload;
  status: number;
  expiresAt: number;
};

type ExecutionRecord =
  | {
      state: "running";
      requestHash: string;
      promise: Promise<CompletedExecution>;
    }
  | ({ state: "complete" } & CompletedExecution);

type ApprovalRecord = {
  idempotencyKey: string;
  requestHash: string;
  snapshotFingerprint: string;
  expiresAt: number;
};

declare global {
  var __forklabDaytonaExecutions:
    | Map<string, ExecutionRecord>
    | undefined;
  var __forklabDaytonaApprovals:
    | Map<string, ApprovalRecord>
    | undefined;
  var __forklabApprovalGenerations:
    | Map<string, number>
    | undefined;
  var __forklabActiveDaytonaExecution: string | undefined;
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(
    hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1"),
  );
}

function hostOrigin(
  requestUrl: URL,
  host: string,
): URL | undefined {
  try {
    return new URL(`${requestUrl.protocol}//${host}`);
  } catch {
    return undefined;
  }
}

function isTrustedLocalRequest(request: Request): boolean {
  const requestUrl = new URL(request.url);
  if (!isLoopbackHostname(requestUrl.hostname)) {
    return false;
  }

  const host = request.headers.get("host");
  if (!host) {
    return true;
  }

  const parsedHost = hostOrigin(requestUrl, host);
  return Boolean(
    parsedHost && isLoopbackHostname(parsedHost.hostname),
  );
}

function isExecutionEnabled(request: Request): boolean {
  return (
    isTrustedLocalRequest(request) &&
    process.env.FORKLAB_DAYTONA_EXECUTION === EXECUTION_ENABLED
  );
}

function getExecutionRecords(): Map<string, ExecutionRecord> {
  const records =
    globalThis.__forklabDaytonaExecutions ??
    new Map<string, ExecutionRecord>();
  globalThis.__forklabDaytonaExecutions = records;

  const now = Date.now();
  for (const [key, record] of records) {
    if (record.state === "complete" && record.expiresAt <= now) {
      records.delete(key);
    }
  }

  return records;
}

function getApprovalRecords(): Map<string, ApprovalRecord> {
  const records =
    globalThis.__forklabDaytonaApprovals ??
    new Map<string, ApprovalRecord>();
  globalThis.__forklabDaytonaApprovals = records;

  const now = Date.now();
  for (const [token, record] of records) {
    if (record.expiresAt <= now) {
      records.delete(token);
    }
  }

  return records;
}

function getApprovalGenerations(): Map<string, number> {
  const generations =
    globalThis.__forklabApprovalGenerations ??
    new Map<string, number>();
  globalThis.__forklabApprovalGenerations = generations;
  return generations;
}

function requestBoundaryError(
  request: Request,
): { status: number; error: string } | undefined {
  const contentType = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return {
      status: 415,
      error:
        "The paid execution endpoint accepts application/json requests only.",
    };
  }

  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin") {
    return {
      status: 403,
      error: "Cross-origin Daytona execution requests are forbidden.",
    };
  }

  const origin = request.headers.get("origin");
  const requestUrl = new URL(request.url);
  const host = request.headers.get("host");
  const allowedOrigins = new Set([requestUrl.origin]);
  if (host) {
    const parsedHost = hostOrigin(requestUrl, host);
    if (
      !parsedHost ||
      !isLoopbackHostname(parsedHost.hostname)
    ) {
      return {
        status: 403,
        error: "The paid execution host must be loopback-only.",
      };
    }
    allowedOrigins.add(parsedHost.origin);
  }
  let parsedOrigin: URL | undefined;
  if (origin) {
    try {
      parsedOrigin = new URL(origin);
    } catch {
      return {
        status: 403,
        error: "The request origin is invalid.",
      };
    }
  }
  if (
    parsedOrigin &&
    (!isLoopbackHostname(parsedOrigin.hostname) ||
      !allowedOrigins.has(parsedOrigin.origin))
  ) {
    return {
      status: 403,
      error: "Cross-origin Daytona execution requests are forbidden.",
    };
  }

  return undefined;
}

function responseFor(completed: CompletedExecution) {
  return NextResponse.json(completed.payload, {
    status: completed.status,
    headers: { "x-forklab-idempotent": "true" },
  });
}

function hashJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

function publicError(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues
      .map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`)
      .join("; ");
  }
  return describeExperimentError(error, 1_000);
}

export async function GET(httpRequest: Request) {
  const experimentRequest = retryCascadeRequestSchema.parse({});

  return NextResponse.json({
    hypothesis: experimentRequest.hypothesis,
    budget: calculateSandboxBudget(experimentRequest),
    interventions: experimentRequest.interventions.map((intervention) => ({
      id: intervention,
      ...INTERVENTION_METADATA[intervention],
    })),
    executionRequiresConfirmation: true,
    executionEnabled: isExecutionEnabled(httpRequest),
    executionBoundary: "trusted-local-host",
  });
}

export async function POST(request: Request) {
  const boundaryError = requestBoundaryError(request);
  if (boundaryError) {
    return NextResponse.json(
      {
        ok: false,
        error: boundaryError.error,
      },
      { status: boundaryError.status },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body must be valid JSON." },
      { status: 400 },
    );
  }

  if (!isExecutionEnabled(request)) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Daytona execution is disabled. It is available only from a trusted local host with FORKLAB_DAYTONA_EXECUTION=enabled.",
      },
      { status: 403 },
    );
  }

  const action = body.action ?? "execute";
  if (
    action !== "prepare" &&
    action !== "execute" &&
    action !== "cancel"
  ) {
    return NextResponse.json(
      { ok: false, error: "Unknown execution action." },
      { status: 400 },
    );
  }

  if (action === "execute" && body.confirmation !== CONFIRMATION) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Daytona execution was not confirmed. No sandboxes were created.",
      },
      { status: 409 },
    );
  }

  const idempotencyKey = body.idempotencyKey;
  if (
    typeof idempotencyKey !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: "A valid tool-call idempotency key is required.",
      },
      { status: 400 },
    );
  }

  let normalizedRequest;
  try {
    const input =
      body.request && typeof body.request === "object"
        ? (body.request as Record<string, unknown>)
        : {};
    normalizedRequest = retryCascadeRequestSchema.parse({
      ...input,
      mode: "execute",
      confirmExecution: true,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: publicError(error) },
      { status: 400 },
    );
  }

  const requestHash = hashJson(normalizedRequest);

  if (action === "cancel") {
    const generations = getApprovalGenerations();
    generations.set(
      idempotencyKey,
      (generations.get(idempotencyKey) ?? 0) + 1,
    );
    const approvals = getApprovalRecords();
    for (const [token, approval] of approvals) {
      if (
        approval.idempotencyKey === idempotencyKey &&
        approval.requestHash === requestHash
      ) {
        approvals.delete(token);
      }
    }

    return NextResponse.json({ ok: true, cancelled: true });
  }

  if (action === "prepare") {
    const generations = getApprovalGenerations();
    const approvalGeneration =
      (generations.get(idempotencyKey) ?? 0) + 1;
    generations.set(idempotencyKey, approvalGeneration);

    const snapshot = process.env.DAYTONA_VM_SNAPSHOT;
    if (!snapshot) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "DAYTONA_VM_SNAPSHOT is required before execution can be approved.",
        },
        { status: 503 },
      );
    }

    const budget = calculateSandboxBudget(normalizedRequest);
    let snapshotResources: DaytonaSnapshotResources;
    let diskEnvelope: DaytonaForkDiskEnvelope;
    try {
      [snapshotResources] = await Promise.all([
        getDaytonaSnapshotResources(snapshot),
        assertNoActiveForkLabFleet(),
      ]);
      diskEnvelope = assertDaytonaForkDiskCapacity(
        snapshotResources,
        budget.maxConcurrency,
      );
      assertDaytonaSnapshotRegion(snapshotResources);
    } catch (error) {
      return NextResponse.json(
        { ok: false, error: publicError(error) },
        { status: 503 },
      );
    }

    if (
      request.signal.aborted ||
      generations.get(idempotencyKey) !== approvalGeneration
    ) {
      return NextResponse.json(
        {
          ok: false,
          cancelled: true,
          error: "The resource preflight was cancelled.",
        },
        { status: 409 },
      );
    }

    const approvalToken = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + APPROVAL_TTL_MS;
    const approvals = getApprovalRecords();
    const snapshotFingerprint = hashJson({
      snapshotResources,
      diskQuotaGiB: diskEnvelope.diskQuotaGiB,
    });

    for (const [token, approval] of approvals) {
      if (approval.idempotencyKey === idempotencyKey) {
        approvals.delete(token);
      }
    }
    approvals.set(approvalToken, {
      idempotencyKey,
      requestHash,
      snapshotFingerprint,
      expiresAt,
    });

    return NextResponse.json({
      ok: true,
      approvalToken,
      expiresAt,
      snapshotResources,
      resourceEnvelope: {
        vCpuMinutes: budget.approvedSandboxMinutes * snapshotResources.cpu,
        memoryGiBMinutes:
          budget.approvedSandboxMinutes * snapshotResources.memoryGiB,
        gpuMinutes: budget.approvedSandboxMinutes * snapshotResources.gpu,
        peakDiskGiB: diskEnvelope.peakDiskGiB,
        diskQuotaGiB: diskEnvelope.diskQuotaGiB,
        diskHeadroomGiB: diskEnvelope.headroomGiB,
        executionStrategy: diskEnvelope.executionStrategy,
      },
    });
  }

  const records = getExecutionRecords();
  const existing = records.get(idempotencyKey);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "This idempotency key is already bound to a different experiment.",
        },
        { status: 409 },
      );
    }
    const completed =
      existing.state === "running" ? await existing.promise : existing;
    return responseFor(completed);
  }

  const approvalToken = body.approvalToken;
  const approvals = getApprovalRecords();
  const approval =
    typeof approvalToken === "string"
      ? approvals.get(approvalToken)
      : undefined;
  if (
    !approval ||
    approval.idempotencyKey !== idempotencyKey ||
    approval.requestHash !== requestHash
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "This execution does not have a valid one-time browser approval. No sandboxes were created.",
      },
      { status: 403 },
    );
  }

  const snapshot = process.env.DAYTONA_VM_SNAPSHOT;
  if (!snapshot) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "DAYTONA_VM_SNAPSHOT changed after approval. No sandboxes were created.",
      },
      { status: 409 },
    );
  }

  let approvedSnapshotResources: DaytonaSnapshotResources;
  try {
    approvedSnapshotResources =
      await getDaytonaSnapshotResources(snapshot);
    const diskEnvelope = assertDaytonaForkDiskCapacity(
      approvedSnapshotResources,
      normalizedRequest.budget.maxConcurrency,
      getDaytonaDiskQuotaGiB(),
    );
    assertDaytonaSnapshotRegion(approvedSnapshotResources);
    if (
      hashJson({
        snapshotResources: approvedSnapshotResources,
        diskQuotaGiB: diskEnvelope.diskQuotaGiB,
      }) !==
      approval.snapshotFingerprint
    ) {
      approvals.delete(approvalToken as string);
      return NextResponse.json(
        {
          ok: false,
          error:
            "The configured Daytona VM resources changed after approval. Inspect and approve the updated budget.",
        },
        { status: 409 },
      );
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: publicError(error) },
      { status: 503 },
    );
  }

  if (
    request.signal.aborted ||
    approvals.get(approvalToken as string) !== approval
  ) {
    return NextResponse.json(
      {
        ok: false,
        cancelled: true,
        error:
          "The one-time approval was revoked before execution started. No sandboxes were created.",
      },
      { status: 409 },
    );
  }

  if (globalThis.__forklabActiveDaytonaExecution) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Another Daytona experiment is already active. Wait for it to finish instead of opening a second paid fleet.",
      },
      { status: 429, headers: { "retry-after": "30" } },
    );
  }

  approvals.delete(approvalToken as string);

  const experimentId = `rc-idem-${createHash("sha256")
    .update(idempotencyKey)
    .digest("hex")
    .slice(0, 16)}`;
  globalThis.__forklabActiveDaytonaExecution = idempotencyKey;

  const execution = (async (): Promise<CompletedExecution> => {
    try {
      const result = await runRetryCascadeExperiment(normalizedRequest, {
        experimentId,
        signal: request.signal,
        approvedSnapshotResources,
      });
      return {
        requestHash,
        payload: { ok: true, result },
        status: 200,
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
      };
    } catch (error) {
      console.error("Retry-cascade execution failed", error);
      return {
        requestHash,
        payload: { ok: false, error: publicError(error) },
        status: error instanceof ZodError ? 400 : 500,
        expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
      };
    } finally {
      if (
        globalThis.__forklabActiveDaytonaExecution === idempotencyKey
      ) {
        globalThis.__forklabActiveDaytonaExecution = undefined;
      }
    }
  })();

  records.set(idempotencyKey, {
    state: "running",
    requestHash,
    promise: execution,
  });
  const completed = await execution;
  records.set(idempotencyKey, { state: "complete", ...completed });
  return responseFor(completed);
}
