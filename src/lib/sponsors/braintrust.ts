import { initLogger, type Logger } from "braintrust";

let logger: Logger<true> | null = null;

export function getBraintrustLogger() {
  if (!process.env.BRAINTRUST_API_KEY) {
    throw new Error("BRAINTRUST_API_KEY is required for runtime tracing");
  }

  logger ??= initLogger({
    projectName: process.env.BRAINTRUST_PROJECT ?? "forklab",
    apiKey: process.env.BRAINTRUST_API_KEY,
  });

  return logger;
}
