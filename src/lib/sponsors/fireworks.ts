import { fireworks } from "@ai-sdk/fireworks";

export const DEFAULT_FIREWORKS_MODEL =
  "accounts/fireworks/models/deepseek-v4-pro";

export function getFireworksModel() {
  if (!process.env.FIREWORKS_API_KEY) {
    throw new Error(
      "FIREWORKS_API_KEY is required for result interpretation",
    );
  }

  return fireworks(
    process.env.FIREWORKS_MODEL ?? DEFAULT_FIREWORKS_MODEL,
  );
}
