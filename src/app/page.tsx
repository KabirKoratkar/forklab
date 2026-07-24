import { ControlRoom } from "@/components/control-room";
import { getSponsorReadiness } from "@/lib/sponsors/readiness";

const acquisitionQueue = [
  {
    rank: "01",
    intervention: "Counterfactual feature ablation",
    target: "Leakage vs. generalization",
    eig: "0.74 bits",
    worlds: "6",
  },
  {
    rank: "02",
    intervention: "Temporal boundary perturbation",
    target: "Hidden regime dependency",
    eig: "0.51 bits",
    worlds: "4",
  },
  {
    rank: "03",
    intervention: "Synthetic minority manifold",
    target: "Support coverage failure",
    eig: "0.38 bits",
    worlds: "8",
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
          <span>{configured}/4 runtime adapters ready</span>
          <span className="status-orb" aria-hidden="true" />
        </div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <span className="kicker">ACTIVE CAUSAL DATA ACQUISITION</span>
          <h1>
            Don’t analyze the dataset.
            <br />
            Decide what data should <span>exist next.</span>
          </h1>
          <p>
            ForkLab spends compute like a scientist: it chooses the intervention
            most likely to collapse uncertainty, executes isolated counterfactual
            worlds, and feeds the evidence back into the next decision.
          </p>
          <div className="hero-actions">
            <a href="#operator" className="primary-action">
              Open operator channel <span>↗</span>
            </a>
            <a href="/api/health" className="secondary-action">
              Inspect runtime JSON
            </a>
          </div>
        </div>

        <div className="equation-card" aria-label="Acquisition utility function">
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
              <span>EIG(x)</span>
              <i />
              <span>C<sub>compute</sub> + C<sub>latency</sub></span>
            </span>
            <span> + N(x) − R(x)</span>
          </div>
          <div className="signal-grid">
            <div>
              <small>PRIOR ENTROPY</small>
              <strong>1.82</strong>
              <span>bits</span>
            </div>
            <div>
              <small>STOP THRESHOLD</small>
              <strong>0.16</strong>
              <span>bits</span>
            </div>
            <div>
              <small>WORLD BUDGET</small>
              <strong>18</strong>
              <span>forks</span>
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
          <p>Candidate interventions</p>
          <i />
        </div>
        <div className="queue-panel">
          <div className="queue-header">
            <span>RANK</span>
            <span>INTERVENTION</span>
            <span>HYPOTHESIS TARGET</span>
            <span>EXPECTED GAIN</span>
            <span>WORLDS</span>
          </div>
          {acquisitionQueue.map((item) => (
            <div className="queue-row" key={item.rank}>
              <span className="rank">{item.rank}</span>
              <strong>{item.intervention}</strong>
              <span>{item.target}</span>
              <span className="gain">{item.eig}</span>
              <span className="worlds">{item.worlds}</span>
            </div>
          ))}
        </div>
      </section>

      <div id="operator">
        <ControlRoom />
      </div>

      <footer>
        <span>FORKLAB / DAYTONA HACKSPRINT 05</span>
        <span>MAKE THE MISSING EVIDENCE</span>
      </footer>
    </main>
  );
}
