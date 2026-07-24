import { Daytona, type Sandbox } from "@daytona/sdk";

let client: Daytona | null = null;

export type WorldSeed = {
  experimentId: string;
  snapshot?: string;
  ttlMinutes?: number;
};

export type WorldBranch = {
  experimentId: string;
  branchId: string;
  seedSandboxId: string;
  timeoutSeconds?: number;
};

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

/**
 * Creates the common ancestor for an experiment. Every intervention forks this
 * exact filesystem state, which keeps comparisons causally meaningful.
 */
export async function createWorldSeed({
  experimentId,
  snapshot,
  ttlMinutes = 45,
}: WorldSeed): Promise<Sandbox> {
  const daytona = getDaytonaClient();

  return daytona.create({
    name: `forklab-seed-${experimentId}`,
    snapshot,
    language: "typescript",
    ephemeral: true,
    ttlMinutes,
    labels: {
      "forklab.experiment": experimentId,
      "forklab.role": "seed",
    },
  });
}

/**
 * Uses Daytona's filesystem fork primitive rather than recreating environments
 * from images. The resulting worlds share history but not subsequent state.
 */
export async function forkCounterfactualWorld({
  experimentId,
  branchId,
  seedSandboxId,
  timeoutSeconds = 60,
}: WorldBranch): Promise<Sandbox> {
  const daytona = getDaytonaClient();
  const seed = await daytona.get(seedSandboxId);
  const branch = await daytona._experimental_fork(
    seed,
    { name: `forklab-${experimentId}-${branchId}` },
    timeoutSeconds,
  );

  await branch.setLabels({
    ...branch.labels,
    "forklab.experiment": experimentId,
    "forklab.branch": branchId,
    "forklab.parent": seedSandboxId,
    "forklab.role": "counterfactual",
  });

  return branch;
}

/**
 * Guarantees ephemeral branch cleanup even when the intervention throws.
 */
export async function withCounterfactualWorld<T>(
  branchSpec: WorldBranch,
  run: (sandbox: Sandbox) => Promise<T>,
): Promise<T> {
  const daytona = getDaytonaClient();
  const branch = await forkCounterfactualWorld(branchSpec);

  try {
    return await run(branch);
  } finally {
    await daytona.delete(branch, 60, true);
  }
}
