# ForkLab

### A causal debugger for distributed AI systems.

[![CI](https://github.com/KabirKoratkar/forklab/actions/workflows/ci.yml/badge.svg)](https://github.com/KabirKoratkar/forklab/actions)
[![Daytona](https://img.shields.io/badge/Daytona-counterfactual_compute-B5FF3D?style=flat-square)](https://www.daytona.io/)
[![Braintrust](https://img.shields.io/badge/Braintrust-traces_%2B_evals-6C5CE7?style=flat-square)](https://www.braintrust.dev/)
[![Fireworks AI](https://img.shields.io/badge/Fireworks_AI-interpretation-FF5A36?style=flat-square)](https://fireworks.ai/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

> Fork one production failure into isolated counterfactual worlds. Change one
> variable in each. Return causal evidence—not another confident guess.

ForkLab asks a deceptively difficult question: **when one agent fails, should
its peers learn about that failure?** It tests whether broadcasting one
agent's failure state can stop an entire fleet from entering a synchronized
retry cascade.

One immutable workload is uploaded into eight isolated Daytona worlds created
from the same immutable container snapshot. Each world changes exactly one pre-registered intervention:
baseline, jitter, failure broadcast, retry-queue headroom, latency injection,
broadcast+jitter, forced restart, or a randomized placebo.

- **Daytona** — isolated sandboxes for counterfactual execution.
- **Braintrust** — the experiment ledger: root trace, child world spans,
  deterministic scorers, and policy regression suites.
- **Fireworks AI** — bounded technical interpretation after evidence collection.

## Live result

Experiment `rc-idem-c76577482663660c` executed all eight worlds from the same
Daytona snapshot and cleaned the fleet back to zero sandboxes.

| Counterfactual world | Fleet failure rate | Readout |
|---|---:|---|
| Baseline | **22.500%** | Untreated control |
| Failure broadcast | **0.000%** | Hypothesis supported |
| Retry jitter | **0.000%** | Effective alternate treatment |
| Broadcast + jitter | **0.000%** | No regression when combined |
| Randomized placebo | **22.500%** | Reproduced baseline |
| Increased latency | **40.625%** | Positive control worsened failure |
| Forced restart | **26.875%** | Destabilizing under load |

The result is more than a chart. Braintrust recorded one root experiment trace
and eight scored child spans. All worlds completed and verified the shared
workload, while causal validity, common random numbers, placebo fidelity,
positive-control direction, infrastructure fit, and cleanup each scored `1`.

**Evidence:** [retry-cascade policy eval](https://www.braintrust.dev/app/daytona%20sprinthack/p/forklab-retry-cascade-policy/experiments/agent%2Fimplement-retry-cascade-lab-1784928151)
· [Daytona capacity eval](https://www.braintrust.dev/app/daytona%20sprinthack/p/forklab-daytona-capacity-policy/experiments/agent%2Fimplement-retry-cascade-lab-1784928151)
· [acquisition policy eval](https://www.braintrust.dev/app/daytona%20sprinthack/p/forklab-acquisition-policy/experiments/agent%2Fimplement-retry-cascade-lab-1784928151)
· root trace `0589e317db671f764f5b5ef60ea27e58`

[Read the hackathon submission story →](SUBMISSION.md)

## Architecture

```mermaid
flowchart LR
    O["Direct operator console"] -->|"zero-cost"| L["Local deterministic twin"]
    O -->|"preflight + human approval"| S["Immutable Daytona snapshot"]
    S --> W1["Baseline world"]
    S --> W2["Broadcast world"]
    S --> W3["Jitter world"]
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

The workload uses counter-based randomness, so every world receives the same
exogenous shocks even when its control flow diverges. Each world returns all
160 ordered binary episode outcomes, enabling an aligned McNemar-style
comparison rather than an independent-arm approximation. The TypeScript local
twin and dependency-free Python sandbox workload are tested for bit-for-bit parity.

## Execution boundary

The local simulation is free and runs directly from the console. Real Daytona
execution has a two-stage human checkpoint: a read-only preflight resolves the
configured snapshot and fleet lock, then a second click authorizes compute with
a short-lived token bound to that exact request and snapshot resource fingerprint.
The default run is bounded to:

- 8 common-snapshot worlds
- 1 active world at a time
- 10-minute TTL per world
- a conservative 133 sandbox-minute approval ceiling
- `daytonaio/sandbox:0.8.0`: 1 vCPU, 1 GiB RAM, and 3 GiB disk
- outbound networking explicitly disabled on every world
- a process-local execution lock plus an account-wide existing-fleet preflight
- best-effort world deletion plus account-level zero-sandbox verification

The account exposes only the `us` region, where Linux VM runners are
unavailable, while the 30 GiB Windows VM consumes the full organization disk
quota before a child fork can be created. ForkLab therefore uses the strongest
feasible isolation topology on this tier: sequential containers from one
immutable snapshot ID. The preflight verifies snapshot-region membership and
`snapshot disk × peak worlds` before approval. Every world also receives the
same workload digest and counter-based random coordinates. Provenance is
reported honestly as `common_snapshot`, never as `common_ancestor`.

The execution lock is process-local. The account preflight protects the normal
single-process, loopback-only app, but the list-then-create check is not atomic
across separately running ForkLab processes.

Cancellation prevents new worlds from starting, but the Daytona SDK cannot
interrupt a command already running inside a world. That command remains
bounded by its command timeout, followed by explicit cleanup and its TTL
fail-safe. The execution result also records the resolved snapshot class, CPU,
memory, GPU, and disk alongside the sandbox-minute budget.

World execution is failure-isolated. If an individual Daytona sandbox cannot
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
sandboxes, click the no-compute Daytona inspection, verify the resolved
resource profile, and then approve the final checkpoint. This account uses the
region-compatible `daytonaio/sandbox:0.8.0` container snapshot. The preflight
verifies that it is active in `DAYTONA_TARGET`, calculates
`snapshot disk × peak worlds` against `DAYTONA_DISK_QUOTA_GIB`, and refuses
approval if either constraint fails.

Every real experiment becomes one Braintrust trace with a child span per
counterfactual world. The root trace scores world completion, common-snapshot
provenance, common random numbers, placebo fidelity, positive-control
direction, infrastructure fit, and overall causal validity. `npm run eval`
also publishes deterministic policy and Daytona-capacity regression suites.

## Built with

Daytona · Braintrust · Fireworks AI · Next.js · React · TypeScript · Python ·
Vercel AI SDK · Zod · Vitest · GitHub Actions

## Team

Built by [Kabir Koratkar](https://github.com/KabirKoratkar) at Daytona
HackSprint SF.
