"use client";

import {
  CopilotChat,
  useConfigureSuggestions,
} from "@copilotkit/react-core/v2";

export function ControlRoom() {
  useConfigureSuggestions(
    {
      available: "before-first-message",
      consumerAgentId: "forklab",
      suggestions: [
        {
          title: "Rank interventions",
          message:
            "Rank three experiments for distinguishing data leakage from genuine generalization.",
        },
        {
          title: "Define a stop rule",
          message:
            "Design a Bayesian stopping condition for a five-world counterfactual run.",
        },
      ],
    },
    [],
  );

  return (
    <section className="copilot-shell" aria-label="ForkLab operator">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Operator channel</span>
          <h2>Interrogate the acquisition policy</h2>
        </div>
        <span className="live-indicator">
          <i aria-hidden="true" />
          AG-UI
        </span>
      </div>
      <div className="copilot-frame">
        <CopilotChat
          agentId="forklab"
          labels={{
            modalHeaderTitle: "ForkLab Operator",
            welcomeMessageText:
              "Give me a hypothesis and an execution budget. I’ll identify the evidence with the highest expected information gain.",
            chatInputPlaceholder:
              "Describe a hypothesis, dataset, and what you can afford to test…",
          }}
        />
      </div>
    </section>
  );
}
