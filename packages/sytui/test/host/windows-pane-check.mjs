// Tries programs in a pane on this computer from packed packages. It needs Node and nothing else:
//
//   node windows-pane-check.mjs            the automatic checks, then an app to try by hand
//   node windows-pane-check.mjs --no-app   the automatic checks only
//
// It runs from the folder `scripts/release/pane-check-bundle.mjs` makes, installs into a temporary
// folder without a network, and removes that folder at the end.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKS_LIMIT_MS = 300_000;
const say = (line) => process.stdout.write(`${line}\n`);

/** Below zero, zero or above zero, as `left` is older than, the same as or newer than `right`. */
function compareVersions(left, right) {
  const [a, b] = [left, right].map((text) => text.split(".").map(Number));
  const at = [0, 1, 2].find((index) => (a[index] ?? 0) !== (b[index] ?? 0));
  return at === undefined ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
}

/** Whether `version` lies in a range such as `>=22.22.1 <23 || >=24.15.0 <25`. */
function inRange(version, range) {
  return range.split("||").some((part) => {
    const [from, below] = part.trim().split(" ");
    return (
      compareVersions(version, from.slice(2)) >= 0 && compareVersions(version, below.slice(1)) < 0
    );
  });
}

function step(what, command, args, options) {
  say(`\n== ${what}`);
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error?.code === "ETIMEDOUT") throw new Error(`${what}: no end after 5 minutes`);
  if (result.error !== undefined) throw new Error(`${what}: ${result.error.message}`);
  if (result.status !== 0) {
    const how = result.status === null ? `signal ${result.signal}` : `code ${result.status}`;
    throw new Error(`${what}: ended with ${how}; the lines above say why`);
  }
}

function check(folder, withApp) {
  for (const name of ["package.json", "packages", "windows-pane-smoke.mjs", "windows-pane-app.mjs"])
    cpSync(join(HERE, name), join(folder, name), { recursive: true });
  const install =
    "npm install --offline --ignore-scripts --no-audit --no-fund --no-package-lock --loglevel=error";
  step("Install from the packed files", install, [], {
    cwd: folder,
    shell: true,
    env: {
      ...process.env,
      npm_config_cache: join(folder, "npm-cache"),
      npm_config_update_notifier: "false",
    },
  });
  step(
    "Automatic checks with real programs in a pane",
    process.execPath,
    ["windows-pane-smoke.mjs"],
    {
      cwd: folder,
      timeout: CHECKS_LIMIT_MS,
    },
  );
  if (withApp) step("The app", process.execPath, ["windows-pane-app.mjs"], { cwd: folder });
}

function main() {
  const withApp = !process.argv.includes("--no-app");
  const { engines, sourceRevision } = JSON.parse(readFileSync(join(HERE, "package.json"), "utf8"));
  const { node } = process.versions;
  say(
    `System ${process.platform} ${release()} ${process.arch}, Node ${node}, SyTUI ${sourceRevision}`,
  );
  if (!inRange(node, engines.node)) {
    throw new Error(`Node ${node} is not supported; install one of: ${engines.node}`);
  }
  if (withApp && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error("the app needs a terminal window; start this in one, or add --no-app");
  }
  const folder = mkdtempSync(join(tmpdir(), "sytui-pane-check-"));
  // Ctrl+C ends the running step, not this program, which still has to remove the folder.
  process.on("SIGINT", () => {});
  try {
    check(folder, withApp);
  } finally {
    // Windows holds the files of a program for a moment after its end.
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  say(`\nAll automatic checks passed${withApp ? ", and the app ended normally" : ""}.`);
  say("The temporary folder is removed.");
}

try {
  main();
} catch (error) {
  process.stderr.write(`\nFAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
