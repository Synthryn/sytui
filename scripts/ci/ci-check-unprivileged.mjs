import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const packedGate = " && npm run pack";
if (!scripts["check:serial"].endsWith(packedGate)) {
  throw new Error("CI requires the canonical check gate to end with npm run pack");
}
const checks = spawnSync("bash", ["-euc", scripts["check:serial"].slice(0, -packedGate.length)], {
  cwd: root,
  stdio: "inherit",
});
if (checks.error !== undefined) throw checks.error;
if (checks.status !== 0) process.exit(checks.status ?? 1);
// These contracts run once per runtime with memory delegation on homelab-isolation.
// The Alpha pack list (root `pack` script) already omits the Beta-deferred extension packages.
const isolationConsumers = new Set(["sytui"]);
const selected = [...scripts.pack.matchAll(/--workspace=(\S+)/gu)]
  .map((match) => match[1])
  .filter((name) => !isolationConsumers.has(name));
const result = spawnSync(
  "npm",
  ["run", "pack:check", "--if-present", ...selected.map((workspace) => `--workspace=${workspace}`)],
  { cwd: root, stdio: "inherit" },
);
if (result.error !== undefined) throw result.error;
process.exitCode = result.status ?? 1;
