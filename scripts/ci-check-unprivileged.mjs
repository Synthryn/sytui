import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const { workspaces, scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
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
const isolationConsumers = new Set(["sytui", "@sytui/extension-host", "@sytui/extension-sdk"]);
const selected = globSync(
  workspaces.map((workspace) => `${workspace}/package.json`),
  { cwd: root },
)
  .filter((path) => {
    const manifest = JSON.parse(readFileSync(join(root, path), "utf8"));
    return !isolationConsumers.has(manifest.name);
  })
  .map(dirname);
const result = spawnSync(
  "npm",
  ["run", "pack:check", "--if-present", ...selected.map((workspace) => `--workspace=${workspace}`)],
  { cwd: root, stdio: "inherit" },
);
if (result.error !== undefined) throw result.error;
process.exitCode = result.status ?? 1;
