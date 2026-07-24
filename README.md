# ForkLab

ForkLab is an active causal data-acquisition engine. Instead of only analyzing a
dataset, it ranks which experiment should be run next, forks isolated execution
worlds, observes the outcomes, and updates its beliefs.

The first repository cut establishes the sponsor spine:

- **Daytona** — isolated sandboxes for counterfactual execution.
- **Fireworks AI** — low-latency inference for experiment proposals and synthesis.
- **Braintrust** — traces, datasets, and evals for acquisition-policy quality.
- **CopilotKit** — the operator-facing control plane and streaming agent protocol.

## Architecture

```mermaid
flowchart LR
    O["Operator / CopilotKit"] --> P["Acquisition policy"]
    P -->|"rank by expected information gain"| D["Daytona world forks"]
    D --> X1["World A"]
    D --> X2["World B"]
    D --> X3["World C"]
    X1 --> S["Evidence synthesizer / Fireworks"]
    X2 --> S
    X3 --> S
    S --> B["Posterior update"]
    B --> P
    P -. "traces + evals" .-> T["Braintrust"]
    D -. "execution telemetry" .-> T
    S -. "model telemetry" .-> T
```

The central policy maximizes:

```text
utility(intervention) =
  expected_information_gain / total_execution_cost
  + novelty_bonus
  - risk_penalty
```

This is intentionally more general than a data-cleaning agent. The system decides
which missing evidence is worth creating.

## Local setup

Requirements: Node.js 20.12 or newer and authenticated sponsor CLIs.

```bash
npm install
cp .env.example .env.local
npm run doctor
npm run dev
```

Open `http://localhost:3000`.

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

Run the first acquisition-policy evaluation after setting `BRAINTRUST_API_KEY`:

```bash
npm run eval
```

## Current boundary

This commit is the sponsor-ready foundation, not a prematurely frozen product.
The UI, runtime route, SDK adapters, deterministic policy core, tests, and first
Braintrust eval are present. The domain-specific experiment protocol can now be
selected without replacing the integration architecture.
