import { NextResponse } from "next/server";
import { ZodError } from "zod";

import { runRetryCascadeExperiment } from "@/lib/experiments/run-retry-cascade";
import { retryCascadeRequestSchema } from "@/lib/experiments/retry-cascade";

export const maxDuration = 60;
export const runtime = "nodejs";

function publicError(error: unknown) {
  if (error instanceof ZodError) {
    return error.issues
      .map(
        (issue) =>
          `${issue.path.join(".") || "request"}: ${issue.message}`,
      )
      .join("; ")
      .slice(0, 500);
  }
  return error instanceof Error
    ? error.message.slice(0, 500)
    : "Simulation failed.";
}

export async function POST(request: Request) {
  if (
    request.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase() !== "application/json"
  ) {
    return NextResponse.json(
      { ok: false, error: "Request must use application/json." },
      { status: 415 },
    );
  }

  try {
    const input = (await request.json()) as Record<string, unknown>;
    const experimentRequest = retryCascadeRequestSchema.parse({
      ...input,
      mode: "simulate",
      confirmExecution: false,
    });
    const result = await runRetryCascadeExperiment(experimentRequest, {
      signal: request.signal,
    });
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: publicError(error) },
      { status: error instanceof ZodError ? 400 : 500 },
    );
  }
}
