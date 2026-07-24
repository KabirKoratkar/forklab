import { Eval } from "braintrust";

import {
  calculateDaytonaForkDiskEnvelope,
  type DaytonaSnapshotResources,
} from "../src/lib/sponsors/daytona";

type CapacityCase = {
  snapshot: DaytonaSnapshotResources;
  peakForks: number;
  diskQuotaGiB: number;
};

type CapacityExpected = {
  fits: boolean;
  peakDiskGiB: number;
  executionStrategy: "common-snapshot" | "live-fork";
};

const snapshot = (
  name: string,
  diskGiB: number,
): DaytonaSnapshotResources => ({
  snapshotId: `snapshot-${name}`,
  snapshot: name,
  sandboxClass: name.startsWith("windows")
    ? "windows"
    : "linux-vm",
  cpu: 1,
  memoryGiB: 1,
  gpu: 0,
  diskGiB,
  regionIds: ["us"],
});

Eval("forklab-daytona-capacity-policy", {
  data: (): Array<{
    input: CapacityCase;
    expected: CapacityExpected;
  }> => [
    {
      input: {
        snapshot: snapshot("daytona-vm-small", 3),
        peakForks: 1,
        diskQuotaGiB: 30,
      },
      expected: {
        fits: true,
        peakDiskGiB: 6,
        executionStrategy: "live-fork",
      },
    },
    {
      input: {
        snapshot: snapshot("windows-small", 30),
        peakForks: 1,
        diskQuotaGiB: 30,
      },
      expected: {
        fits: false,
        peakDiskGiB: 60,
        executionStrategy: "live-fork",
      },
    },
    {
      input: {
        snapshot: snapshot("daytona-vm-small", 3),
        peakForks: 4,
        diskQuotaGiB: 30,
      },
      expected: {
        fits: true,
        peakDiskGiB: 15,
        executionStrategy: "live-fork",
      },
    },
    {
      input: {
        snapshot: snapshot("daytona-vm-medium", 8),
        peakForks: 3,
        diskQuotaGiB: 30,
      },
      expected: {
        fits: false,
        peakDiskGiB: 32,
        executionStrategy: "live-fork",
      },
    },
    {
      input: {
        snapshot: {
          ...snapshot("daytonaio/sandbox:0.8.0", 3),
          sandboxClass: "container",
        },
        peakForks: 1,
        diskQuotaGiB: 30,
      },
      expected: {
        fits: true,
        peakDiskGiB: 3,
        executionStrategy: "common-snapshot",
      },
    },
  ],
  task: async ({ snapshot, peakForks, diskQuotaGiB }) =>
    calculateDaytonaForkDiskEnvelope(
      snapshot,
      peakForks,
      diskQuotaGiB,
    ),
  scores: [
    ({ output, expected }) => ({
      name: "capacity_decision",
      score: output.fits === expected.fits ? 1 : 0,
    }),
    ({ output, expected }) => ({
      name: "seed_plus_forks_accounting",
      score: output.peakDiskGiB === expected.peakDiskGiB ? 1 : 0,
    }),
    ({ output, expected }) => ({
      name: "topology_selection",
      score:
        output.executionStrategy === expected.executionStrategy ? 1 : 0,
    }),
    ({ output }) => ({
      name: "headroom_consistency",
      score:
        output.headroomGiB ===
        output.diskQuotaGiB - output.peakDiskGiB
          ? 1
          : 0,
    }),
  ],
});
