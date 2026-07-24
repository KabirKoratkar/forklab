import {
  CodeLanguage,
  Daytona,
  DaytonaNotFoundError,
  type Sandbox,
} from "@daytona/sdk";

let client: Daytona | null = null;

export type WorldSeed = {
  experimentId: string;
  snapshot: string;
  approvedSnapshotResources?: DaytonaSnapshotResources;
  peakForks: number;
  diskQuotaGiB?: number;
  ttlMinutes?: number;
  timeoutSeconds?: number;
};

export type WorldBranch = {
  experimentId: string;
  branchId: string;
  seedSandbox: Sandbox;
  ttlMinutes: number;
  timeoutSeconds?: number;
};

export type SnapshotWorld = {
  experimentId: string;
  branchId: string;
  snapshotResources: DaytonaSnapshotResources;
  peakWorlds: number;
  ttlMinutes: number;
  timeoutSeconds?: number;
};

export type DaytonaSnapshotResources = {
  snapshotId: string;
  snapshot: string;
  sandboxClass: "container" | "linux-vm" | "windows";
  cpu: number;
  memoryGiB: number;
  gpu: number;
  diskGiB: number;
  regionIds: string[];
};

export type DaytonaForkDiskEnvelope = {
  executionStrategy: "common-snapshot" | "live-fork";
  seedDiskGiB: number;
  peakForks: number;
  peakDiskGiB: number;
  diskQuotaGiB: number;
  headroomGiB: number;
  fits: boolean;
};

export type WorldSeedHandle = {
  sandbox: Sandbox;
  snapshotResources: DaytonaSnapshotResources;
};

export type SandboxReconciliationOptions = {
  /**
   * Keep polling for sandboxes that can appear after a timed-out create/fork
   * request. A zero value performs one immediate sweep and verification.
   */
  horizonSeconds?: number;
  pollIntervalMs?: number;
  /**
   * Successful creates cannot become visible late, so they may finish cleanup
   * after several consecutive empty reads instead of waiting out the complete
   * late-create horizon.
   */
  finishAfterEmptyConfirmations?: number;
  sweepFullHorizon?: boolean;
};

const FORKLAB_PREFIX = "forklab-";
const DEFAULT_DAYTONA_DISK_QUOTA_GIB = 30;

export function getDaytonaDiskQuotaGiB(): number {
  const configured = Number(process.env.DAYTONA_DISK_QUOTA_GIB);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_DAYTONA_DISK_QUOTA_GIB;
}

export function calculateDaytonaForkDiskEnvelope(
  snapshotResources: DaytonaSnapshotResources,
  peakForks: number,
  diskQuotaGiB = getDaytonaDiskQuotaGiB(),
): DaytonaForkDiskEnvelope {
  const executionStrategy =
    snapshotResources.sandboxClass === "container"
      ? "common-snapshot"
      : "live-fork";
  const seedDiskGiB =
    executionStrategy === "live-fork"
      ? snapshotResources.diskGiB
      : 0;
  const peakDiskGiB =
    seedDiskGiB + snapshotResources.diskGiB * peakForks;

  return {
    executionStrategy,
    seedDiskGiB,
    peakForks,
    peakDiskGiB,
    diskQuotaGiB,
    headroomGiB: diskQuotaGiB - peakDiskGiB,
    fits: peakDiskGiB <= diskQuotaGiB,
  };
}

export function assertDaytonaForkDiskCapacity(
  snapshotResources: DaytonaSnapshotResources,
  peakForks: number,
  diskQuotaGiB = getDaytonaDiskQuotaGiB(),
): DaytonaForkDiskEnvelope {
  const envelope = calculateDaytonaForkDiskEnvelope(
    snapshotResources,
    peakForks,
    diskQuotaGiB,
  );
  if (!envelope.fits) {
    const topology =
      envelope.executionStrategy === "live-fork"
        ? `the ${envelope.seedDiskGiB} GiB seed plus ${envelope.peakForks} active fork(s)`
        : `${envelope.peakForks} active snapshot world(s)`;
    throw new Error(
      `Daytona disk preflight rejected ${snapshotResources.snapshot}: ${topology} requires ${envelope.peakDiskGiB} GiB, above the ${envelope.diskQuotaGiB} GiB account limit. Select a smaller snapshot before approving compute.`,
    );
  }
  return envelope;
}

/**
 * Daytona reads DAYTONA_API_KEY and DAYTONA_API_URL from the server environment.
 * Keeping construction lazy prevents builds and static rendering from touching
 * credentials or the network.
 */
export function getDaytonaClient(): Daytona {
  if (!process.env.DAYTONA_API_KEY) {
    throw new Error("DAYTONA_API_KEY is required to create counterfactual worlds");
  }

  client ??= new Daytona();
  return client;
}

export async function getDaytonaSnapshotResources(
  snapshot: string,
): Promise<DaytonaSnapshotResources> {
  const snapshotMetadata = await getDaytonaClient().snapshot.get(snapshot);
  if (
    snapshotMetadata.sandboxClass !== "container" &&
    snapshotMetadata.sandboxClass !== "linux-vm" &&
    snapshotMetadata.sandboxClass !== "windows"
  ) {
    throw new Error(
      `DAYTONA_VM_SNAPSHOT must resolve to a Daytona container or VM snapshot; ${snapshot} is ${snapshotMetadata.sandboxClass ?? "unclassified"}`,
    );
  }

  return {
    snapshotId: snapshotMetadata.id,
    snapshot: snapshotMetadata.name,
    sandboxClass: snapshotMetadata.sandboxClass,
    cpu: snapshotMetadata.cpu,
    memoryGiB: snapshotMetadata.mem,
    gpu: snapshotMetadata.gpu,
    diskGiB: snapshotMetadata.disk,
    regionIds: snapshotMetadata.regionIds ?? [],
  };
}

export function assertDaytonaSnapshotRegion(
  snapshotResources: DaytonaSnapshotResources,
  targetRegion = process.env.DAYTONA_TARGET ?? "us",
): void {
  if (!snapshotResources.regionIds.includes(targetRegion)) {
    throw new Error(
      `Daytona snapshot ${snapshotResources.snapshot} is not available in region ${targetRegion}. Available regions: ${snapshotResources.regionIds.join(", ") || "none"}.`,
    );
  }
}

export async function createSnapshotCounterfactualWorld({
  experimentId,
  branchId,
  snapshotResources,
  peakWorlds,
  ttlMinutes,
  timeoutSeconds = 120,
}: SnapshotWorld): Promise<Sandbox> {
  assertDaytonaSnapshotRegion(snapshotResources);
  assertDaytonaForkDiskCapacity(snapshotResources, peakWorlds);

  return getDaytonaClient().create(
    {
      name: `forklab-${experimentId}-${branchId}`,
      snapshot: snapshotResources.snapshotId,
      language: CodeLanguage.PYTHON,
      ephemeral: true,
      autoStopInterval: 0,
      networkBlockAll: true,
      ttlMinutes,
      labels: {
        "forklab.experiment": experimentId,
        "forklab.branch": branchId,
        "forklab.snapshot": snapshotResources.snapshotId,
        "forklab.role": "counterfactual",
      },
    },
    { timeout: timeoutSeconds },
  );
}

/**
 * Creates the common ancestor for an experiment. Every intervention forks this
 * exact filesystem state, which keeps comparisons causally meaningful.
 */
export async function createWorldSeed({
  experimentId,
  snapshot,
  approvedSnapshotResources,
  peakForks,
  diskQuotaGiB,
  ttlMinutes = 10,
  timeoutSeconds = 120,
}: WorldSeed): Promise<WorldSeedHandle> {
  const daytona = getDaytonaClient();
  const snapshotResources =
    approvedSnapshotResources ??
    (await getDaytonaSnapshotResources(snapshot));
  assertDaytonaForkDiskCapacity(
    snapshotResources,
    peakForks,
    diskQuotaGiB,
  );

  const sandbox = await daytona.create(
    {
      name: `forklab-${experimentId}-seed`,
      // Snapshot names can be replaced between approval and creation. The
      // immutable ID binds paid compute to the exact profile the user saw.
      snapshot: snapshotResources.snapshotId,
      language: CodeLanguage.PYTHON,
      ephemeral: true,
      autoStopInterval: 0,
      networkBlockAll: true,
      ttlMinutes,
      labels: {
        "forklab.experiment": experimentId,
        "forklab.role": "seed",
      },
    },
    { timeout: timeoutSeconds },
  );

  return {
    sandbox,
    snapshotResources,
  };
}

/**
 * Uses Daytona's filesystem fork primitive rather than recreating environments
 * from images. The resulting worlds share history but not subsequent state.
 */
export async function forkCounterfactualWorld({
  experimentId,
  branchId,
  seedSandbox,
  ttlMinutes,
  timeoutSeconds = 60,
}: WorldBranch): Promise<Sandbox> {
  const branch = await seedSandbox._experimental_fork(
    { name: `forklab-${experimentId}-${branchId}` },
    timeoutSeconds,
  );

  try {
    // A returned fork gets its independent fail-safe TTL before labels or
    // workload execution. If this fails, the branch is cleaned immediately.
    await branch.setTtl(ttlMinutes);

    // VM forks normally inherit the seed's network policy. Restricted Daytona
    // accounts can reject network-policy updates, so only request an update
    // when the inherited state is not already blocked.
    if (branch.networkBlockAll !== true) {
      await branch.refreshData();
    }
    if (branch.networkBlockAll !== true) {
      try {
        await branch.updateNetworkSettings({ networkBlockAll: true });
      } catch (error) {
        throw new Error(
          `branch ${branch.name} did not inherit the seed's blocked network policy, and this Daytona account could not enforce it`,
          { cause: error },
        );
      }
      await branch.refreshData();
    }
    if (branch.networkBlockAll !== true) {
      throw new Error(
        `branch ${branch.name} does not have outbound networking blocked`,
      );
    }

    await branch.setLabels({
      ...branch.labels,
      "forklab.experiment": experimentId,
      "forklab.branch": branchId,
      "forklab.parent": seedSandbox.id,
      "forklab.role": "counterfactual",
    });
    return branch;
  } catch (error) {
    try {
      await deleteSandboxSafely(branch);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `failed to configure or clean branch ${branch.name}`,
      );
    }
    throw error;
  }
}

export async function deleteSandboxSafely(
  sandbox: Sandbox,
  attempts = 2,
): Promise<void> {
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await sandbox.delete(60, true);
      return;
    } catch (error) {
      if (error instanceof DaytonaNotFoundError) {
        return;
      }
      lastError = error;
    }
  }

  throw lastError;
}

async function listSandboxesWithPrefix(prefix: string): Promise<Sandbox[]> {
  const daytona = getDaytonaClient();
  const sandboxes: Sandbox[] = [];

  for await (const sandbox of daytona.list({ name: prefix, limit: 25 })) {
    if (sandbox.name.startsWith(prefix)) {
      sandboxes.push(sandbox);
    }
  }

  // Daytona prevents deleting a VM parent while fork children are active.
  // Sorting the seed last makes every reconciliation pass child-first.
  sandboxes.sort(
    (left, right) =>
      Number(left.name.endsWith("-seed")) -
      Number(right.name.endsWith("-seed")),
  );

  return sandboxes;
}

/**
 * Refuses to start a second paid ForkLab fleet in the Daytona organization.
 * This account-wide read is intentionally separate from per-run cleanup: a
 * new run must not delete a still-active run owned by another request.
 */
export async function assertNoActiveForkLabFleet(): Promise<void> {
  const sandboxes = await listSandboxesWithPrefix(FORKLAB_PREFIX);
  if (sandboxes.length === 0) {
    return;
  }

  const identities = sandboxes
    .slice(0, 5)
    .map((sandbox) => `${sandbox.name} (${sandbox.id})`)
    .join(", ");
  const overflow =
    sandboxes.length > 5 ? `, plus ${sandboxes.length - 5} more` : "";

  throw new Error(
    `Refusing to launch a duplicate ForkLab fleet: found ${sandboxes.length} existing Daytona sandbox${sandboxes.length === 1 ? "" : "es"} (${identities}${overflow}). Reconcile them in Daytona or wait for their TTLs before retrying.`,
  );
}

async function deleteSandboxBatch(sandboxes: Sandbox[]): Promise<void> {
  const errors: unknown[] = [];

  for (const sandbox of sandboxes) {
    try {
      await deleteSandboxSafely(sandbox);
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `failed to delete ${errors.length} Daytona sandboxes`,
    );
  }
}

export async function deleteSandboxesWithPrefix(
  prefix: string,
  {
    horizonSeconds = 60,
    pollIntervalMs = 2_000,
    finishAfterEmptyConfirmations = 1,
    sweepFullHorizon = true,
  }: SandboxReconciliationOptions = {},
): Promise<void> {
  const boundedHorizonSeconds = Math.max(0, horizonSeconds);
  const boundedPollIntervalMs = Math.max(250, pollIntervalMs);
  const boundedEmptyConfirmations = Math.max(
    1,
    Math.floor(finishAfterEmptyConfirmations),
  );
  const deadline = Date.now() + boundedHorizonSeconds * 1_000;
  let consecutiveEmptyReads = 0;

  // A create/fork request can time out after the control plane accepted it.
  // Failed launches sweep the full timeout-sized horizon to catch late
  // visibility. Successful launches can stop after a short stability window,
  // but not after a single eventually-consistent empty read.
  do {
    try {
      await deleteSandboxBatch(await listSandboxesWithPrefix(prefix));
    } catch {
      // Transient list/delete failures are retried until final verification.
    }

    try {
      const remaining = await listSandboxesWithPrefix(prefix);
      consecutiveEmptyReads =
        remaining.length === 0 ? consecutiveEmptyReads + 1 : 0;
    } catch {
      consecutiveEmptyReads = 0;
    }

    if (
      !sweepFullHorizon &&
      consecutiveEmptyReads >= boundedEmptyConfirmations
    ) {
      return;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      break;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(boundedPollIntervalMs, remainingMs)),
    );
  } while (true);

  // Cleanup is only reported as successful after an account-level list
  // confirms the run prefix is empty. A successful delete call alone is not
  // sufficient because a timed-out fork may become visible later.
  const finalMatches = await listSandboxesWithPrefix(prefix);
  try {
    await deleteSandboxBatch(finalMatches);
  } catch {
    // The verification below determines whether a thrown delete still removed
    // the sandbox or whether cleanup is genuinely incomplete.
  }

  const remaining = await listSandboxesWithPrefix(prefix);
  if (remaining.length > 0) {
    throw new Error(
      `Daytona cleanup could not confirm zero sandboxes with prefix ${prefix}; ${remaining.length} remain: ${remaining
        .map((sandbox) => `${sandbox.name} (${sandbox.id})`)
        .join(", ")}`,
    );
  }
}

/**
 * Runs one branch and attempts explicit deletion when it settles. The branch's
 * TTL is the fail-safe; account-level reconciliation performs the final
 * zero-sandbox confirmation for the complete run.
 */
export async function withCounterfactualWorld<T>(
  branchSpec: WorldBranch,
  run: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  const branch = await forkCounterfactualWorld(branchSpec);
  let primaryError: unknown;

  try {
    return await run(branch);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await deleteSandboxSafely(branch);
    } catch (cleanupError) {
      if (primaryError) {
        throw new AggregateError(
          [primaryError, cleanupError],
          `branch ${branch.name} failed and could not be cleaned`,
        );
      }
      // Preserve valid evidence when an individual delete call is transient.
      // The experiment-level prefix reconciler still runs before any result is
      // returned and remains responsible for proving the account is clean.
      console.warn(
        "[retry-cascade] branch cleanup deferred to fleet reconciliation",
        {
          branch: branch.name,
          error:
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError),
        },
      );
    }
  }
}

export async function withSnapshotCounterfactualWorld<T>(
  worldSpec: SnapshotWorld,
  run: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  const world = await createSnapshotCounterfactualWorld(worldSpec);
  let primaryError: unknown;

  try {
    return await run(world);
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await deleteSandboxSafely(world);
    } catch (cleanupError) {
      if (primaryError) {
        throw new AggregateError(
          [primaryError, cleanupError],
          `world ${world.name} failed and could not be cleaned`,
        );
      }
      console.warn(
        "[retry-cascade] world cleanup deferred to fleet reconciliation",
        {
          world: world.name,
          error:
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError),
        },
      );
    }
  }
}
