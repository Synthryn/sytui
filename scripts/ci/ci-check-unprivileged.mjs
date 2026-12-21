import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// `check` runs the canonical gate with its pseudo-terminal suites deferred; `pty` builds and
// runs exactly those suites in a separate job, so each job stays inside its own deadline.
const part = process.argv[2] ?? "check";
if (part !== "check" && part !== "pty") throw new Error("unknown CI check part");
const root = resolve(import.meta.dirname, "../..");
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packedGate = " && pnpm run pack";
if (!scripts["check:serial"].endsWith(packedGate)) {
  throw new Error("CI requires the canonical check gate to end with pnpm run pack");
}
// The wrapper adopts and reaps orphans: the container's first process never does, and a zombie
// still counts against its process limit.
const subreaper = join(root, "scripts/ci/subreaper.py");
function run(command, args) {
  const result = spawnSync("python3", [subreaper, command, ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (part === "pty") {
  run("pnpm", ["run", "build"]);
  run("pnpm", ["run", "test:prepared:pty"]);
  process.exit(0);
}
const serial = scripts["check:serial"].slice(0, -packedGate.length);
const preparedTests = "pnpm run test:prepared";
if (!serial.endsWith(` && ${preparedTests}`)) {
  throw new Error("CI requires the canonical check gate to end with prepared tests and pack");
}
run("bash", ["-euc", `${serial.slice(0, -preparedTests.length)}pnpm run test:prepared:unit`]);
// These contracts run once per runtime with memory delegation on homelab-isolation.
// The Alpha pack list (root `pack` script) already omits the Beta-deferred extension packages.
const isolationConsumers = new Set(["@synthryn/sytui"]);
const selected = [...scripts.pack.matchAll(/--filter=(\S+)/gu)]
  .map((match) => match[1])
  .filter((name) => !isolationConsumers.has(name));
const result = spawnSync(
  "pnpm",
  [...selected.map((workspace) => `--filter=${workspace}`), "run", "--if-present", "pack:check"],
  { cwd: root, stdio: "inherit" },
);
if (result.error !== undefined) throw result.error;
process.exitCode = result.status ?? 1;
