import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const localEnvPath = join(process.cwd(), ".env.local");
if (existsSync(localEnvPath)) {
  process.loadEnvFile(localEnvPath);
}

const candidates = [
  process.env.BT_BIN,
  join(homedir(), ".local", "bin", "bt"),
  "bt",
].filter(Boolean);

let executable = null;
for (const candidate of candidates) {
  if (candidate === "bt") {
    const probe = spawnSync("which", ["bt"], { encoding: "utf8" });
    if (probe.status === 0) {
      executable = probe.stdout.trim();
      break;
    }
    continue;
  }

  try {
    accessSync(candidate, constants.X_OK);
    executable = candidate;
    break;
  } catch {
    // Try the next candidate.
  }
}

if (!executable) {
  console.error("Braintrust CLI not found. Install it or set BT_BIN.");
  process.exit(1);
}

const args = process.argv.slice(2);
const result = spawnSync(executable, args, {
  stdio: "inherit",
  env: process.env,
});

process.exit(result.status ?? 1);
