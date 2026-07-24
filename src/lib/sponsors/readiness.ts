export type SponsorReadiness = {
  id: "daytona" | "fireworks" | "braintrust" | "copilotkit";
  name: string;
  role: string;
  runtimeReady: boolean;
  requirement: string | null;
};

export function getSponsorReadiness(): SponsorReadiness[] {
  const daytonaRequirements = [
    !process.env.DAYTONA_API_KEY && "DAYTONA_API_KEY",
    !process.env.DAYTONA_VM_SNAPSHOT && "DAYTONA_VM_SNAPSHOT",
    process.env.FORKLAB_DAYTONA_EXECUTION !== "enabled" &&
      "FORKLAB_DAYTONA_EXECUTION=enabled",
  ].filter(Boolean) as string[];

  return [
    {
      id: "daytona",
      name: "Daytona",
      role: "Fork isolated counterfactual VM worlds",
      runtimeReady: daytonaRequirements.length === 0,
      requirement:
        daytonaRequirements.length === 0
          ? null
          : daytonaRequirements.join(", "),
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
