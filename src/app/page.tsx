import { ExperimentConsole } from "@/components/experiment-console";
import {
  calculateSandboxBudget,
  retryCascadeRequestSchema,
} from "@/lib/experiments/retry-cascade";
import { getSponsorReadiness } from "@/lib/sponsors/readiness";

const defaultBudget = calculateSandboxBudget(
  retryCascadeRequestSchema.parse({}),
);

const acquisitionQueue = [
  {
    rank: "01",
    intervention: "Broadcast + retry jitter",
    target: "Coordination × desynchronization",
    score: "2.53 b/CU",
    worlds: "01",
  },
  {
    rank: "02",
    intervention: "Failure-state broadcast",
    target: "Shared causal state",
    score: "2.48 b/CU",
    worlds: "01",
  },
  {
    rank: "03",
    intervention: "Retry jitter",
    target: "Temporal decorrelation",
    score: "2.38 b/CU",
    worlds: "01",
  },
  {
    rank: "04",
    intervention: "Randomized placebo",
    target: "Counterfactual validity",
    score: "0.00 b/CU",
    worlds: "01",
  },
];

export default function Home() {
  const sponsors = getSponsorReadiness();
  const configured = sponsors.filter((sponsor) => sponsor.runtimeReady).length;

  return (
    <main>
      <nav className="topbar">
        <div className="wordmark">
          <span className="mark">F</span>
          <span>ForkLab</span>
          <em>/ control plane</em>
        </div>
        <div className="topbar-status">
          <span>
            {configured}/{sponsors.length} runtime adapters ready
          </span>
          <span className="status-orb" aria-hidden="true" />
        </div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <span className="kicker">DISTRIBUTED FAILURE IMMUNOLOGY</span>
          <h1>
            When one agent fails,
            <br />
            every peer learns <span>before the cascade.</span>
          </h1>
          <p>
            ForkLab turns a retry storm into a causal experiment. It creates
            eight isolated worlds from one immutable snapshot, changes exactly
            one coordination mechanism per world, and measures which policy
            stops local failure from becoming fleet failure.
          </p>
          <div className="hero-actions">
            <a href="#operator" className="primary-action">
              Open experiment console <span>↗</span>
            </a>
            <a href="/api/health" className="secondary-action">
              Inspect runtime JSON
            </a>
          </div>
        </div>

        <div
          className="equation-card"
          aria-label="Paired causal evidence per compute utility"
        >
          <div className="equation-top">
            <span>POLICY / 001</span>
            <span>LIVE SPEC</span>
          </div>
          <div className="equation">
            <span className="function">U</span>
            <span>(</span>
            <span className="variable">x</span>
            <span>) = </span>
            <span className="fraction">
              <span>I<sub>paired</sub>(x)</span>
              <i />
              <span>C<sub>compute</sub>(x)</span>
            </span>
          </div>
          <div className="signal-grid">
            <div>
              <small>WORLD BUDGET</small>
              <strong>{String(defaultBudget.worlds).padStart(2, "0")}</strong>
              <span>worlds</span>
            </div>
            <div>
              <small>PEAK CONCURRENCY</small>
              <strong>
                {String(defaultBudget.maxConcurrency).padStart(2, "0")}
              </strong>
              <span>worlds</span>
            </div>
            <div>
              <small>APPROVED ENVELOPE</small>
              <strong>{defaultBudget.approvedSandboxMinutes}</strong>
              <span>sandbox-min</span>
            </div>
          </div>
          <div className="waveform" aria-hidden="true">
            {Array.from({ length: 42 }, (_, index) => (
              <i
                key={index}
                style={{
                  height: `${12 + ((index * 17) % 38)}px`,
                  opacity: 0.24 + ((index * 13) % 70) / 100,
                }}
              />
            ))}
          </div>
        </div>
      </section>

      <section className="sponsor-section">
        <div className="section-label">
          <span>01</span>
          <p>Execution substrate</p>
          <i />
        </div>
        <div className="sponsor-grid">
          {sponsors.map((sponsor) => (
            <article className="sponsor-card" key={sponsor.id}>
              <div className="sponsor-card-top">
                <span className={`sponsor-glyph ${sponsor.id}`}>
                  {sponsor.name.slice(0, 1)}
                </span>
                <span
                  className={sponsor.runtimeReady ? "ready" : "pending"}
                  title={
                    sponsor.requirement
                      ? `Set ${sponsor.requirement} in .env.local`
                      : "Runtime ready"
                  }
                >
                  {sponsor.runtimeReady ? "wired" : "secret pending"}
                </span>
              </div>
              <h3>{sponsor.name}</h3>
              <p>{sponsor.role}</p>
              <code>{sponsor.id.toUpperCase()}_ADAPTER</code>
            </article>
          ))}
        </div>
      </section>

      <section className="queue-section">
        <div className="section-label">
          <span>02</span>
          <p>Pre-registered causal worlds</p>
          <i />
        </div>
        <div className="queue-panel">
          <div className="queue-header">
            <span>RANK</span>
            <span>INTERVENTION</span>
            <span>HYPOTHESIS TARGET</span>
            <span>DRY-RUN UTILITY</span>
            <span>WORLDS</span>
          </div>
          {acquisitionQueue.map((item) => (
            <div className="queue-row" key={item.rank}>
              <span className="rank">{item.rank}</span>
              <strong>{item.intervention}</strong>
              <span>{item.target}</span>
              <span className="gain">{item.score}</span>
              <span className="worlds">{item.worlds}</span>
            </div>
          ))}
        </div>
      </section>

      <div id="operator">
        <ExperimentConsole />
      </div>

      <footer>
        <span>FORKLAB / DAYTONA HACKSPRINT 05</span>
        <span>PROPAGATE FAILURE STATE — NOT FAILURE</span>
      </footer>
    </main>
  );
}
