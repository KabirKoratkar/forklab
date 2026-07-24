export type SponsorReadiness = {
  id: "daytona" | "fireworks" | "braintrust" | "copilotkit";
  name: string;
  role: string;
  runtimeReady: boolean;
  requirement: string | null;
};

export function getSponsorReadiness(): SponsorReadiness[] {
  return [
    {
      id: "daytona",
      name: "Daytona",
      role: "Fork isolated counterfactual execution worlds",
      runtimeReady: Boolean(process.env.DAYTONA_API_KEY),
      requirement: process.env.DAYTONA_API_KEY ? null : "DAYTONA_API_KEY",
    },
    {
      id: "fireworks",
      name: "Fireworks AI",
      role: "Stream low-latency proposal and synthesis inference",
      runtimeReady: Boolean(process.env.FIREWORKS_API_KEY),
      requirement: process.env.FIREWORKS_API_KEY ? null : "FIREWORKS_API_KEY",
    },
    {
      id: "braintrust",
      name: "Braintrust",
      role: "Trace and evaluate the acquisition policy",
      runtimeReady: Boolean(process.env.BRAINTRUST_API_KEY),
      requirement: process.env.BRAINTRUST_API_KEY ? null : "BRAINTRUST_API_KEY",
    },
    {
      id: "copilotkit",
      name: "CopilotKit",
      role: "Expose the streaming operator control plane",
      runtimeReady: true,
      requirement: null,
    },
  ];
}
