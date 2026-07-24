import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/sponsors/daytona", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../src/lib/sponsors/daytona")
    >();

  return {
    ...actual,
    assertNoActiveForkLabFleet: vi.fn(async () => undefined),
    getDaytonaSnapshotResources: vi.fn(async () => ({
      snapshotId: "snapshot-test-001",
      snapshot: "daytonaio/sandbox:0.8.0",
      sandboxClass: "container" as const,
      cpu: 1,
      memoryGiB: 1,
      gpu: 0,
      diskGiB: 3,
      regionIds: ["us"],
    })),
  };
});

vi.mock(
  "@/lib/experiments/run-retry-cascade",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../src/lib/experiments/run-retry-cascade")
      >();

    return {
      ...actual,
      runRetryCascadeExperiment: vi.fn(async () => {
        throw new Error(
          "paid execution must not start in route security tests",
        );
      }),
    };
  },
);

import {
  GET,
  POST,
} from "../src/app/api/experiments/retry-cascade/route";
import { runRetryCascadeExperiment } from "../src/lib/experiments/run-retry-cascade";
import { getDaytonaSnapshotResources } from "../src/lib/sponsors/daytona";

const ENDPOINT = "http://127.0.0.1:3000/api/experiments/retry-cascade";
const IDEMPOTENCY_KEY = "security-test-0001";

function jsonRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "http://127.0.0.1:3000",
      "sec-fetch-site": "same-origin",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("paid execution HTTP boundary", () => {
  const previousExecutionGate = process.env.FORKLAB_DAYTONA_EXECUTION;
  const previousSnapshot = process.env.DAYTONA_VM_SNAPSHOT;
  const previousDiskQuota = process.env.DAYTONA_DISK_QUOTA_GIB;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.FORKLAB_DAYTONA_EXECUTION = "enabled";
    process.env.DAYTONA_VM_SNAPSHOT = "daytonaio/sandbox:0.8.0";
    process.env.DAYTONA_DISK_QUOTA_GIB = "30";
    globalThis.__forklabDaytonaApprovals = undefined;
    globalThis.__forklabApprovalGenerations = undefined;
    globalThis.__forklabDaytonaExecutions = undefined;
    globalThis.__forklabActiveDaytonaExecution = undefined;
    vi.mocked(getDaytonaSnapshotResources).mockResolvedValue({
      snapshotId: "snapshot-test-001",
      snapshot: "daytonaio/sandbox:0.8.0",
      sandboxClass: "container",
      cpu: 1,
      memoryGiB: 1,
      gpu: 0,
      diskGiB: 3,
      regionIds: ["us"],
    });
  });

  afterEach(() => {
    if (previousExecutionGate === undefined) {
      delete process.env.FORKLAB_DAYTONA_EXECUTION;
    } else {
      process.env.FORKLAB_DAYTONA_EXECUTION = previousExecutionGate;
    }
    if (previousSnapshot === undefined) {
      delete process.env.DAYTONA_VM_SNAPSHOT;
    } else {
      process.env.DAYTONA_VM_SNAPSHOT = previousSnapshot;
    }
    if (previousDiskQuota === undefined) {
      delete process.env.DAYTONA_DISK_QUOTA_GIB;
    } else {
      process.env.DAYTONA_DISK_QUOTA_GIB = previousDiskQuota;
    }
  });

  it("rejects a simple cross-site content type before parsing the body", async () => {
    const response = await POST(
      new Request(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ action: "prepare" }),
      }),
    );

    expect(response.status).toBe(415);
  });

  it("rejects cross-origin JSON requests", async () => {
    const response = await POST(
      jsonRequest(
        { action: "prepare" },
        {
          origin: "https://attacker.example",
          "sec-fetch-site": "cross-site",
        },
      ),
    );

    expect(response.status).toBe(403);
  });

  it("rejects a forged non-loopback Host even when browser headers agree", async () => {
    const headers = {
      host: "attacker.example:3000",
      origin: "http://attacker.example:3000",
      "sec-fetch-site": "same-origin",
    };
    const status = await GET(new Request(ENDPOINT, { headers }));
    const statusBody = (await status.json()) as {
      executionEnabled: boolean;
    };
    const response = await POST(
      jsonRequest(
        {
          action: "prepare",
          idempotencyKey: IDEMPOTENCY_KEY,
          request: {},
        },
        headers,
      ),
    );

    expect(statusBody.executionEnabled).toBe(false);
    expect(response.status).toBe(403);
    expect(getDaytonaSnapshotResources).not.toHaveBeenCalled();
    expect(runRetryCascadeExperiment).not.toHaveBeenCalled();
  });

  it("binds a short-lived approval to the request and tool call", async () => {
    const prepared = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: { seed: 17_291 },
      }),
    );
    const approval = (await prepared.json()) as {
      ok: boolean;
      approvalToken?: string;
      snapshotResources?: { cpu: number; memoryGiB: number };
      resourceEnvelope?: {
        vCpuMinutes: number;
        memoryGiBMinutes: number;
      };
    };

    expect(prepared.status).toBe(200);
    expect(approval.ok).toBe(true);
    expect(approval.approvalToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(approval.snapshotResources).toMatchObject({
      cpu: 1,
      memoryGiB: 1,
    });
    expect(approval.resourceEnvelope).toEqual({
      vCpuMinutes: 133,
      memoryGiBMinutes: 133,
      gpuMinutes: 0,
      peakDiskGiB: 3,
      diskQuotaGiB: 30,
      diskHeadroomGiB: 27,
      executionStrategy: "common-snapshot",
    });

    const mismatched = await POST(
      jsonRequest({
        action: "execute",
        confirmation: "execute-daytona-worlds",
        approvalToken: approval.approvalToken,
        idempotencyKey: IDEMPOTENCY_KEY,
        request: { seed: 17_292 },
      }),
    );

    expect(mismatched.status).toBe(403);
  });

  it("refuses approval when the seed and peak forks exceed disk quota", async () => {
    vi.mocked(getDaytonaSnapshotResources).mockResolvedValueOnce({
      snapshotId: "snapshot-windows-001",
      snapshot: "windows-small",
      sandboxClass: "windows",
      cpu: 1,
      memoryGiB: 4,
      gpu: 0,
      diskGiB: 30,
      regionIds: ["us"],
    });

    const response = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/requires 60 GiB.*30 GiB account limit/i),
    });
    expect(runRetryCascadeExperiment).not.toHaveBeenCalled();
  });

  it("refuses approval when the snapshot is unavailable in the target region", async () => {
    vi.mocked(getDaytonaSnapshotResources).mockResolvedValueOnce({
      snapshotId: "snapshot-eu-only",
      snapshot: "eu-only-container",
      sandboxClass: "container",
      cpu: 1,
      memoryGiB: 1,
      gpu: 0,
      diskGiB: 3,
      regionIds: ["eu"],
    });

    const response = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/not available in region us/i),
    });
    expect(runRetryCascadeExperiment).not.toHaveBeenCalled();
  });

  it("invalidates approval if the configured VM profile changes", async () => {
    const prepared = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    const approval = (await prepared.json()) as {
      approvalToken: string;
    };

    vi.mocked(getDaytonaSnapshotResources).mockResolvedValueOnce({
      snapshotId: "snapshot-test-002",
      snapshot: "windows-large",
      sandboxClass: "windows",
      cpu: 2,
      memoryGiB: 8,
      gpu: 0,
      diskGiB: 10,
      regionIds: ["us"],
    });

    const response = await POST(
      jsonRequest({
        action: "execute",
        confirmation: "execute-daytona-worlds",
        approvalToken: approval.approvalToken,
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/resources changed/i),
    });
  });

  it("revokes the one-time approval when the operator cancels", async () => {
    const prepared = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    const approval = (await prepared.json()) as {
      approvalToken: string;
    };

    const cancelled = await POST(
      jsonRequest({
        action: "cancel",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    expect(cancelled.status).toBe(200);

    const response = await POST(
      jsonRequest({
        action: "execute",
        confirmation: "execute-daytona-worlds",
        approvalToken: approval.approvalToken,
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    expect(response.status).toBe(403);
  });

  it("cannot launch when cancellation races the VM fingerprint check", async () => {
    const prepared = await POST(
      jsonRequest({
        action: "prepare",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    const approval = (await prepared.json()) as {
      approvalToken: string;
    };
    let resolveSnapshot:
      | ((
          value: Awaited<
            ReturnType<typeof getDaytonaSnapshotResources>
          >,
        ) => void)
      | undefined;
    const delayedSnapshot = new Promise<
      Awaited<ReturnType<typeof getDaytonaSnapshotResources>>
    >((resolve) => {
      resolveSnapshot = resolve;
    });
    vi.mocked(getDaytonaSnapshotResources).mockReturnValueOnce(
      delayedSnapshot,
    );

    const execution = POST(
      jsonRequest({
        action: "execute",
        confirmation: "execute-daytona-worlds",
        approvalToken: approval.approvalToken,
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    await vi.waitFor(() =>
      expect(getDaytonaSnapshotResources).toHaveBeenCalledTimes(2),
    );
    await POST(
      jsonRequest({
        action: "cancel",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );
    resolveSnapshot?.({
      snapshotId: "snapshot-test-001",
      snapshot: "daytonaio/sandbox:0.8.0",
      sandboxClass: "container",
      cpu: 1,
      memoryGiB: 1,
      gpu: 0,
      diskGiB: 3,
      regionIds: ["us"],
    });

    expect((await execution).status).toBe(409);
    expect(runRetryCascadeExperiment).not.toHaveBeenCalled();
  });

  it("rejects execution without a server-minted approval", async () => {
    const response = await POST(
      jsonRequest({
        action: "execute",
        confirmation: "execute-daytona-worlds",
        approvalToken: "not-a-valid-token",
        idempotencyKey: IDEMPOTENCY_KEY,
        request: {},
      }),
    );

    expect(response.status).toBe(403);
  });
});
