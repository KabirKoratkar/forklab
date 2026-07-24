import {
  BuiltInAgent,
  CopilotRuntime,
  convertMessagesToVercelAISDKMessages,
  convertToolsToVercelAITools,
  createCopilotRuntimeHandler,
} from "@copilotkit/runtime/v2";
import {
  stepCountIs,
  streamText,
  tool,
  type ModelMessage,
  type ToolSet,
} from "ai";

import { runRetryCascadeExperiment } from "@/lib/experiments/run-retry-cascade";
import { retryCascadeParametersSchema } from "@/lib/experiments/retry-cascade";
import { registerBraintrustTelemetry } from "@/lib/sponsors/braintrust";
import { getFireworksModel } from "@/lib/sponsors/fireworks";

export const maxDuration = 300;

registerBraintrustTelemetry();

const simulationTools = {
  simulateRetryCascadeExperiment: tool({
    description:
      "Run the pre-registered retry-cascade experiment locally with deterministic common random numbers. This spends no Daytona compute and is simulated evidence, not observed VM evidence.",
    inputSchema: retryCascadeParametersSchema,
    execute: async (parameters, { abortSignal }) => {
      try {
        const result = await runRetryCascadeExperiment(
          {
            ...parameters,
            mode: "simulate",
            confirmExecution: false,
          },
          { signal: abortSignal },
        );
        return { ok: true as const, result };
      } catch (error) {
        return {
          ok: false as const,
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "Simulation failed.",
        };
      }
    },
  }),
} satisfies ToolSet;

const copilotRuntime = new CopilotRuntime({
  agents: () => ({
    forklab: new BuiltInAgent({
      type: "aisdk",
      factory: ({ input, abortSignal }) => {
        const response = streamText({
          model: getFireworksModel(),
          // CopilotKit currently bundles AI SDK 6 while Fireworks uses AI SDK
          // 7. Their text/tool message wire shapes overlap; this isolates the
          // package-level nominal type split at the adapter boundary.
          messages:
            convertMessagesToVercelAISDKMessages(
              input.messages,
            ) as unknown as ModelMessage[],
          system: [
            "You are ForkLab's causal acquisition operator.",
            "Reason in terms of falsifiable hypotheses, interventions, controls,",
            "shared seeds, paired outcomes, evidence per unit of compute,",
            "possible outcomes, and stopping conditions.",
            "Do not pretend that an experiment ran when no Daytona evidence exists.",
            "Use simulateRetryCascadeExperiment for a zero-cost dry run.",
            "The frontend tool runDaytonaRetryCascadeExperiment is the only way",
            "to create real worlds. Call it only when the user explicitly asks",
            "to run, launch, or execute the Daytona experiment; its interface",
            "requires the human to approve the sandbox-minute envelope.",
            "Make uncertainty explicit and prefer falsifiable next actions.",
          ].join(" "),
          tools: {
            ...convertToolsToVercelAITools(input.tools),
            ...simulationTools,
          },
          stopWhen: stepCountIs(4),
          abortSignal,
        });

        return { fullStream: response.stream };
      },
    }),
  }),
});

const handler = createCopilotRuntimeHandler({
  runtime: copilotRuntime,
  basePath: "/api/copilotkit",
  mode: "single-route",
});

export const GET = handler;
export const POST = handler;
export const OPTIONS = handler;
