import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const localEnvPath = join(process.cwd(), ".env.local");
if (existsSync(localEnvPath)) {
  process.loadEnvFile(localEnvPath);
}

const findExecutable = (name, extraCandidates = []) => {
  const located = spawnSync("which", [name], { encoding: "utf8" });
  const candidates = [
    located.status === 0 ? located.stdout.trim() : "",
    ...extraCandidates,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }

  return null;
};

const commandChecks = [
  {
    name: "GitHub",
    executable: findExecutable("gh"),
    args: ["auth", "status"],
  },
  {
    name: "Daytona",
    executable: findExecutable("daytona"),
    args: ["list"],
  },
  {
    name: "Fireworks",
    executable: findExecutable("firectl"),
    args: ["whoami"],
  },
  {
    name: "Braintrust",
    executable: findExecutable("bt", [join(homedir(), ".local", "bin", "bt")]),
    args: ["status"],
  },
];

const results = commandChecks.map((check) => {
  if (!check.executable) {
    return { name: check.name, ok: false, detail: "CLI not found" };
  }

  const result = spawnSync(check.executable, check.args, {
    encoding: "utf8",
    stdio: "ignore",
    timeout: 20_000,
  });

  return {
    name: check.name,
    ok: result.status === 0,
    detail: result.status === 0 ? "authenticated" : "authentication check failed",
  };
});

const envChecks = [
  ["DAYTONA_API_KEY", "Daytona SDK"],
  ["DAYTONA_VM_SNAPSHOT", "Daytona forkable VM"],
  ["FORKLAB_DAYTONA_EXECUTION", "Local execution gate"],
  ["FIREWORKS_API_KEY", "Fireworks runtime"],
  ["BRAINTRUST_API_KEY", "Braintrust SDK"],
];

console.log("\nForkLab sponsor doctor\n");
for (const result of results) {
  console.log(`${result.ok ? "✓" : "✗"} ${result.name.padEnd(12)} ${result.detail}`);
}

console.log("\nRuntime configuration\n");
for (const [variable, label] of envChecks) {
  const ready =
    variable === "FORKLAB_DAYTONA_EXECUTION"
      ? process.env[variable] === "enabled"
      : Boolean(process.env[variable]);
  console.log(`${ready ? "✓" : "○"} ${label.padEnd(20)} ${ready ? "configured" : `${variable} pending`}`);
}

const dependenciesReady = existsSync(join(process.cwd(), "node_modules"));
console.log(
  `${dependenciesReady ? "✓" : "○"} ${"CopilotKit packages".padEnd(20)} ${
    dependenciesReady ? "installed" : "run npm install"
  }`,
);

const failures = results.filter((result) => !result.ok);
if (failures.length > 0) {
  process.exitCode = 1;
}
