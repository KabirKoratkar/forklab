import { getSponsorReadiness } from "@/lib/sponsors/readiness";

export const dynamic = "force-dynamic";

export function GET() {
  const sponsors = getSponsorReadiness();
  const configured = sponsors.filter((sponsor) => sponsor.runtimeReady).length;

  return Response.json({
    service: "forklab",
    status: configured === sponsors.length ? "ready" : "configuration_required",
    configured,
    total: sponsors.length,
    sponsors,
  });
}
