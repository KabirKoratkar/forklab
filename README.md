# ForkLab

ForkLab is a causal experimentation system for distributed-agent failures. It
tests the hypothesis that broadcasting one agent's failure state can stop its
peers from entering the same synchronized retry cascade.

One immutable workload is uploaded to a seed VM, then inherited by eight
filesystem forks. Each world changes exactly one pre-registered intervention:
baseline, jitter, failure broadcast, retry-queue headroom, latency injection,
broadcast+jitter, forced restart, or a randomized placebo.

- **Daytona** — isolated sandboxes for counterfactual execution.
- **Fireworks AI** — bounded technical interpretation of collected evidence.
- **Braintrust** — model/tool traces and deterministic causal-policy evals.

## Architecture

```mermaid
flowchart LR
    O["Direct operator console"] -->|"zero-cost"| L["Local deterministic twin"]
    O -->|"preflight + human approval"| S["Daytona seed VM"]
    S --> W1["Baseline fork"]
    S --> W2["Broadcast fork"]
    S --> W3["Jitter fork"]
    S --> WN["Five controls"]
    W1 --> C["Typed metric collector"]
    W2 --> C
    W3 --> C
    WN --> C
    C --> R["Evidence / compute ranking"]
    R --> F["Fireworks technical readout"]
    R -. "traces + scorers" .-> B["Braintrust"]
    F -. "model + tool telemetry" .-> B
```

The retry-cascade policy ranks each intervention with a one-sided paired
evidence score:

```text
z_paired = (beneficial_discordant - harmful_discordant)
           / sqrt(total_discordant)

evidence_bits = log2(1 + max(0, z_paired)^2)
utility(intervention) = evidence_bits / mean_compute_units
```

The workload uses counter-based randomness, so every branch receives the same
exogenous shocks even when its control flow diverges. Each world returns all
160 ordered binary episode outcomes, enabling an aligned McNemar-style
comparison rather than an independent-arm approximation. The TypeScript local
twin and dependency-free Python VM workload are tested for bit-for-bit parity.

## Execution boundary

The local simulation is free and runs directly from the console. Real Daytona
execution has a two-stage human checkpoint: a read-only preflight resolves the
configured snapshot and fleet lock, then a second click authorizes compute with
a short-lived token bound to that exact request and VM resource fingerprint.
The default run is bounded to:

- 8 branch worlds plus 1 seed
- 1 branch fork at a time
- 10-minute TTL per branch
- 45-minute fail-safe TTL on the forkable VM seed
- 133 sandbox-minutes modeled allocation envelope, including provisioning
- `windows-small`: 1 vCPU, 4 GiB RAM, 0 GPU, and 30 GiB disk
- 133 vCPU-minutes and 532 GiB-memory-minutes at that resolved profile
- outbound networking explicitly disabled on the seed and every fork
- a process-local execution lock plus an account-wide existing-fleet preflight
- best-effort branch/seed deletion plus account-level zero-sandbox verification

The sequential default is deliberate: this account's 30 GiB Daytona tier
rejected three simultaneous forks. One branch at a time trades wall-clock time
for a fleet shape that fits the tier. The 133 sandbox-minutes are the
operator-approved plan for seed and branch
handles returned by Daytona, not an absolute provider billing cap. Daytona's
fork call accepts a name and timeout; the branch TTL can only be assigned after
the provider returns its handle. The seed is created with its TTL. Every
returned fork receives its own branch TTL before any workload runs; if TTL
assignment fails, that world does not run and cleanup starts. On an execution
failure, reconciliation keeps listing and deleting the run prefix for at least
the largest Daytona create/fork timeout. Cleanup is reported as complete only
when a final account-level list confirms zero matching sandboxes. A provider
fork that first becomes visible after that bounded window can exceed the
modeled envelope; the next account-wide preflight will block another local run
until it is reconciled or its TTL fires.

The execution lock is process-local. The account preflight protects the normal
single-process, loopback-only app, but the list-then-create check is not atomic
across separately running ForkLab processes.

Cancellation prevents new worlds from starting, but the Daytona SDK cannot
interrupt a command already running inside a branch. That command remains
bounded by its command timeout, followed by explicit cleanup and its TTL
fail-safe. The execution result also records the resolved snapshot class, CPU,
memory, GPU, and disk alongside the sandbox-minute budget.

World execution is failure-isolated. If an individual Daytona fork cannot
provision, execute, or clean up, ForkLab records the intervention, lifecycle
phase, and bounded provider error, then continues the remaining worlds already
inside the approved budget. Surviving baseline-aligned pairs are returned as
explicitly provisional evidence; a missing baseline withholds the causal
decision entirely. Fleet-level reconciliation must still confirm zero matching
sandboxes before any partial result is returned.

Real execution is intentionally restricted to a loopback-bound host. The paid
endpoint additionally requires same-origin JSON, a one-time 256-bit approval
token, request-bound idempotency, and the account-wide Daytona fleet preflight.
Remote deployments expose simulation only unless a real authenticated
execution service is added.

## Local setup

Requirements: Node.js 20.12 or newer and authenticated sponsor CLIs.

```bash
npm install
cp .env.example .env.local
# Set FORKLAB_DAYTONA_EXECUTION=enabled only on the trusted local demo host.
npm run doctor
npm run dev
```

Open `http://127.0.0.1:3000`.

`npm run doctor` verifies the local GitHub, Daytona, Fireworks, and Braintrust CLI
sessions without printing credentials. Runtime credentials remain in `.env.local`
and are never committed.

## Verification

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Run the acquisition and retry-cascade evaluations after setting
`BRAINTRUST_API_KEY`:

```bash
npm run eval
```

In the direct experiment console, run the local rehearsal first. To create real
VMs, click the no-compute Daytona inspection, verify the resolved resource
profile, and then approve the final checkpoint.
`DAYTONA_VM_SNAPSHOT` must name a Linux or Windows VM snapshot because Daytona
filesystem forks are VM-only. This account is configured with
`daytona-vm-small` (1 vCPU, 1 GiB memory, 3 GiB disk). The no-compute preflight
calculates `snapshot disk × (seed + peak forks)` against
`DAYTONA_DISK_QUOTA_GIB` and refuses approval if the fleet cannot fit. With one
active fork, the configured peak is 6 GiB inside the current 30 GiB tier.

Every real experiment becomes one Braintrust trace with a child span per
counterfactual world. The root trace scores world completion, common-ancestor
provenance, common random numbers, placebo fidelity, positive-control
direction, infrastructure fit, and overall causal validity. `npm run eval`
also publishes deterministic policy and Daytona-capacity regression suites.
