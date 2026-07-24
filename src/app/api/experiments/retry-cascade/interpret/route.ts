import { generateText, Output } from "ai";
import { NextResponse } from "next/server";
import { z, ZodError } from "zod";

import { retryCascadeExperimentResultSchema } from "@/lib/experiments/retry-cascade";
import { registerBraintrustTelemetry } from "@/lib/sponsors/braintrust";
import { getFireworksModel } from "@/lib/sponsors/fireworks";

export const maxDuration = 60;
export const runtime = "nodejs";

const interpretationRequestSchema = z.object({
  result: retryCascadeExperimentResultSchema,
});

const interpretationSchema = z.object({
  strongestConclusion: z.string().min(12).max(480),
  caveat: z.string().min(12).max(360),
  nextExperiment: z.string().min(12).max(360),
});

function publicError(error: unknown) {
  if (error instanceof ZodError) {
    return "The evidence payload failed validation.";
  }
  return error instanceof Error
    ? error.message.slice(0, 500)
    : "Fireworks interpretation failed.";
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
    const { result } = interpretationRequestSchema.parse(
      await request.json(),
    );
    const boundedEvidence = {
      hypothesis: result.hypothesis,
      evidenceClass:
        result.mode === "execute"
          ? "observed Daytona VM evidence"
          : "deterministic simulation",
      seed: result.seed,
      budget: {
        episodes: result.budget.episodes,
        agents: result.budget.agents,
        ticks: result.budget.ticks,
        worlds: result.budget.worlds,
        maxConcurrency: result.budget.maxConcurrency,
        approvedSandboxMinutes:
          result.budget.approvedSandboxMinutes,
      },
      worlds: result.worlds.map((world) => ({
        intervention: world.intervention,
        cascadeProbability: world.metrics.cascadeProbability,
        retryAmplification: world.metrics.retryAmplification,
        meanRecoveryLatencyTicks:
          world.metrics.meanRecoveryLatencyTicks,
        meanComputeUnits: world.metrics.meanComputeUnits,
      })),
      pairedComparisons: result.comparisons,
      failedWorlds: result.failures,
      registeredDecision: result.decision,
      provenance: {
        workloadSha256: result.provenance.workloadSha256,
        commonAncestor: result.provenance.commonAncestor,
        commonSnapshot: result.provenance.commonSnapshot,
      },
    };

    registerBraintrustTelemetry();
    const { output } = await generateText({
      model: getFireworksModel(),
      output: Output.object({ schema: interpretationSchema }),
      system: [
        "You are ForkLab's causal evidence reviewer.",
        "Separate observed Daytona evidence from deterministic simulation.",
        "Use the paired comparison counts and do not invent confidence,",
        "mechanisms, runs, measurements, or statistical significance.",
        "Return exactly the requested strongest conclusion, caveat, and",
        "one next experiment through the provided structured schema.",
      ].join(" "),
      prompt: JSON.stringify(boundedEvidence),
      maxOutputTokens: 500,
      temperature: 0.1,
      providerOptions: {
        fireworks: {
          thinking: { type: "disabled" },
          reasoningHistory: "disabled",
        },
      },
    });

    const evidenceClass =
      result.mode === "execute"
        ? "Observed Daytona VM evidence"
        : "Deterministic simulation only";
    const strongestPair =
      result.comparisons.find(
        (comparison) =>
          comparison.intervention === result.decision.winner,
      ) ?? result.comparisons[0];
    const analysis = [
      `${evidenceClass}.`,
      strongestPair
        ? `Paired evidence: ${strongestPair.intervention} prevented a cascade in ${strongestPair.beneficialDiscordant}/${strongestPair.pairedEpisodes} aligned episodes where baseline cascaded, versus ${strongestPair.harmfulDiscordant}/${strongestPair.pairedEpisodes} in the harmful direction.`
        : "Paired evidence: no non-baseline comparison was available.",
      `Strongest conclusion: ${output.strongestConclusion}`,
      `Caveat: ${output.caveat}`,
      `Next experiment: ${output.nextExperiment}`,
    ].join("\n\n");

    return NextResponse.json({ ok: true, analysis });
  } catch (error) {
    console.error("Fireworks interpretation failed", error);
    return NextResponse.json(
      { ok: false, error: publicError(error) },
      { status: error instanceof ZodError ? 400 : 502 },
    );
  }
}
