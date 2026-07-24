import {
  BuiltInAgent,
  CopilotRuntime,
  convertMessagesToVercelAISDKMessages,
  createCopilotRuntimeHandler,
} from "@copilotkit/runtime/v2";
import { streamText } from "ai";

import { getFireworksModel } from "@/lib/sponsors/fireworks";

export const maxDuration = 60;

const copilotRuntime = new CopilotRuntime({
  agents: () => ({
    forklab: new BuiltInAgent({
      type: "aisdk",
      factory: ({ input, abortSignal }) =>
        streamText({
          model: getFireworksModel(),
          messages: convertMessagesToVercelAISDKMessages(input.messages),
          system: [
            "You are ForkLab's causal acquisition operator.",
            "Reason in terms of hypotheses, interventions, possible outcomes,",
            "expected information gain, compute cost, and stopping conditions.",
            "Do not pretend that an experiment ran when no Daytona evidence exists.",
            "Make uncertainty explicit and prefer falsifiable next actions.",
          ].join(" "),
          abortSignal,
        }),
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
