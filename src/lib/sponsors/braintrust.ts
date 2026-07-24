import {
  braintrustAISDKTelemetry,
  initLogger,
  type Logger,
  type Span,
} from "braintrust";
import { registerTelemetry, type Telemetry } from "ai";

let logger: Logger<true> | null = null;

type BraintrustSpanEvent = {
  output?: unknown;
  error?: string;
  scores?: Record<string, number>;
  metadata?: Record<string, unknown>;
};

declare global {
  var __forklabBraintrustTelemetryRegistered: boolean | undefined;
}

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

export function registerBraintrustTelemetry() {
  if (
    !process.env.BRAINTRUST_API_KEY ||
    globalThis.__forklabBraintrustTelemetryRegistered
  ) {
    return;
  }

  try {
    getBraintrustLogger();
    registerTelemetry(
      braintrustAISDKTelemetry() as unknown as Telemetry,
    );
    globalThis.__forklabBraintrustTelemetryRegistered = true;
  } catch (error) {
    console.warn("Braintrust AI telemetry registration failed", error);
  }
}

export function startBraintrustSpan({
  name,
  input,
  metadata,
}: {
  name: string;
  input: unknown;
  metadata?: Record<string, unknown>;
}): Span | undefined {
  if (!process.env.BRAINTRUST_API_KEY) {
    return undefined;
  }

  try {
    return getBraintrustLogger().startSpan({
      name,
      type: "task",
      event: { input, metadata },
    });
  } catch (error) {
    console.warn("Braintrust span initialization failed", error);
    return undefined;
  }
}

export function startBraintrustChildSpan({
  parent,
  name,
  input,
  metadata,
}: {
  parent: Span | undefined;
  name: string;
  input: unknown;
  metadata?: Record<string, unknown>;
}): Span | undefined {
  if (!parent) {
    return undefined;
  }

  try {
    return parent.startSpan({
      name,
      type: "tool",
      event: { input, metadata },
    });
  } catch (error) {
    console.warn("Braintrust child span initialization failed", error);
    return undefined;
  }
}

export function finishBraintrustChildSpan(
  span: Span | undefined,
  event: BraintrustSpanEvent,
) {
  if (!span) {
    return;
  }

  try {
    span.log(event);
    span.end();
  } catch (error) {
    console.warn("Braintrust child span logging failed", error);
  }
}

export async function finishBraintrustSpan(
  span: Span | undefined,
  event: BraintrustSpanEvent,
) {
  if (!span) {
    return;
  }

  try {
    span.log(event);
    span.end();
    await getBraintrustLogger().flush();
  } catch (error) {
    console.warn("Braintrust trace flush failed", error);
  }
}
