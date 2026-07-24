import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const daytonaMocks = vi.hoisted(() => ({
  list: vi.fn(),
}));

vi.mock("@daytona/sdk", () => ({
  CodeLanguage: { PYTHON: "python" },
  DaytonaNotFoundError: class DaytonaNotFoundError extends Error {},
  Daytona: class Daytona {
    list(options: unknown) {
      return daytonaMocks.list(options);
    }
  },
}));

import { deleteSandboxesWithPrefix } from "../src/lib/sponsors/daytona";

function asyncSandboxList(sandbox?: unknown) {
  return (async function* () {
    if (sandbox) {
      yield sandbox;
    }
  })();
}

describe("Daytona fleet reconciliation", () => {
  const previousApiKey = process.env.DAYTONA_API_KEY;

  beforeEach(() => {
    vi.useFakeTimers();
    daytonaMocks.list.mockReset();
    process.env.DAYTONA_API_KEY = "test-daytona-key";
  });

  afterEach(() => {
    vi.useRealTimers();
    if (previousApiKey === undefined) {
      delete process.env.DAYTONA_API_KEY;
    } else {
      process.env.DAYTONA_API_KEY = previousApiKey;
    }
  });

  it("waits through eventual delete visibility and requires stable emptiness", async () => {
    let listReads = 0;
    const sandbox = {
      id: "sandbox-eventual-delete",
      name: "forklab-run-randomized-placebo",
      delete: vi.fn(async () => undefined),
    };
    daytonaMocks.list.mockImplementation(() => {
      listReads += 1;
      return asyncSandboxList(listReads <= 4 ? sandbox : undefined);
    });

    const cleanup = deleteSandboxesWithPrefix("forklab-run-", {
      horizonSeconds: 10,
      pollIntervalMs: 250,
      finishAfterEmptyConfirmations: 2,
      sweepFullHorizon: false,
    });
    await vi.runAllTimersAsync();
    await cleanup;

    expect(sandbox.delete).toHaveBeenCalled();
    expect(listReads).toBeGreaterThanOrEqual(7);
  });

  it("still fails closed when a sandbox remains past the horizon", async () => {
    const sandbox = {
      id: "sandbox-stuck",
      name: "forklab-run-randomized-placebo",
      delete: vi.fn(async () => undefined),
    };
    daytonaMocks.list.mockImplementation(() => asyncSandboxList(sandbox));

    const cleanup = deleteSandboxesWithPrefix("forklab-run-", {
      horizonSeconds: 1,
      pollIntervalMs: 250,
      finishAfterEmptyConfirmations: 2,
      sweepFullHorizon: false,
    });
    const assertion = expect(cleanup).rejects.toThrow(
      /could not confirm zero sandboxes.*sandbox-stuck/i,
    );
    await vi.runAllTimersAsync();
    await assertion;
  });
});
