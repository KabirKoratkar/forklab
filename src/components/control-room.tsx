"use client";

import { useEffect, useRef } from "react";

import {
  CopilotChat,
  UseAgentUpdate,
  useAgent,
  useConfigureSuggestions,
  useHumanInTheLoop,
  useRenderTool,
} from "@copilotkit/react-core/v2";

import {
  DaytonaApprovalCard,
  ExperimentPreparingCard,
  ExperimentResultCard,
  ExperimentRunningCard,
} from "@/components/experiment-tool-card";
import { retryCascadeParametersSchema } from "@/lib/experiments/retry-cascade";

export function ControlRoom() {
  const { agent, isReady } = useAgent({
    agentId: "forklab",
    updates: [UseAgentUpdate.OnRunStatusChanged],
  });
  const runningRef = useRef(false);

  useEffect(() => {
    runningRef.current = isReady && agent.isRunning;
  }, [agent.isRunning, isReady]);

  useEffect(
    () => () => {
      if (runningRef.current) {
        agent.abortRun();
      }
    },
    [agent],
  );

  useConfigureSuggestions(
    {
      available: "before-first-message",
      consumerAgentId: "forklab",
      suggestions: [
        {
          title: "Simulate cascade",
          message:
            "Run the zero-cost retry-cascade simulation and explain which intervention wins.",
        },
        {
          title: "Launch Daytona worlds",
          message:
            "Execute the retry-cascade experiment in Daytona. Show me the exact budget and ask for my approval first.",
        },
      ],
    },
    [],
  );

  useRenderTool(
    {
      name: "simulateRetryCascadeExperiment",
      agentId: "forklab",
      parameters: retryCascadeParametersSchema,
      render: ({ status, result }) => {
        if (status === "inProgress") {
          return <ExperimentPreparingCard label="Retry-cascade local twin" />;
        }
        if (status === "executing") {
          return <ExperimentRunningCard mode="simulation" />;
        }
        return <ExperimentResultCard raw={result} />;
      },
    },
    [],
  );

  useHumanInTheLoop(
    {
      name: "runDaytonaRetryCascadeExperiment",
      agentId: "forklab",
      description:
        "Request human approval, then execute the pre-registered retry-cascade experiment in isolated Daytona forks. Use only after the user explicitly asks to run, launch, or execute it.",
      parameters: retryCascadeParametersSchema,
      render: ({ status, args, result, respond, toolCallId }) => {
        if (status === "inProgress") {
          return <ExperimentPreparingCard label="Daytona execution request" />;
        }
        if (status === "executing") {
          return (
            <DaytonaApprovalCard
              request={args}
              idempotencyKey={toolCallId}
              respond={respond}
            />
          );
        }
        return <ExperimentResultCard raw={result} />;
      },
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
              "Give me a hypothesis and an execution budget. I’ll rank the paired causal evidence created per unit of compute.",
            chatInputPlaceholder:
              "Describe a hypothesis, dataset, and what you can afford to test…",
          }}
        />
      </div>
    </section>
  );
}
