import { existsSync } from "node:fs";
import { chmod, cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../../scripts/release/owned-temporary-directory.mjs";

const require = createRequire(import.meta.url);
let temporaryDirectory;
let nodePtyPromise;

export function cleanupNodePty() {
  if (temporaryDirectory === undefined) return;
  removeOwnedDirectory(temporaryDirectory);
  temporaryDirectory = undefined;
  nodePtyPromise = undefined;
}

export function loadNodePty() {
  nodePtyPromise ??= loadNodePtyModule();
  return nodePtyPromise;
}

/**
 * node-pty for a PTY suite, or the reason the suite is skipped. With `SYTUI_TEST_REQUIRE_PTY=1` a
 * missing pseudo-terminal is an error, so a runner cannot count the suites as passed without
 * running them.
 */
export async function ptySupport(canonicalNode) {
  // Without the build every test of a suite fails on its own, each for the same reason.
  if (!existsSync(new URL("../../dist/index.js", import.meta.url))) {
    throw new Error("run the build first: pnpm --filter=@synthryn/sytui run build");
  }
  const nodePty = canonicalNode ? await loadGuardedNodePty() : null;
  if (nodePty !== null) return { nodePty, skip: false };
  const reason = canonicalNode ? "node-pty is unavailable" : "requires the supported Node 22 line";
  if (process.env.SYTUI_TEST_REQUIRE_PTY === "1")
    throw new Error(`SYTUI_TEST_REQUIRE_PTY=1: ${reason}`);
  return { nodePty: null, skip: reason };
}

/** The skip reason for a missing tool; where PTY tests are required it is not skipped, so it fails. */
export function toolSkip(installed, tool) {
  if (installed || process.env.SYTUI_TEST_REQUIRE_PTY === "1") return false;
  return `${tool} is not installed`;
}

async function loadNodePtyModule() {
  if (process.platform === "darwin" && process.arch === "arm64") {
    // Not installed is a skip, as on every other host; an installed copy that cannot be
    // prepared stays an error.
    try {
      require.resolve("node-pty");
    } catch {
      return null;
    }
    return loadDarwinNodePty();
  }

  try {
    return await import("node-pty");
  } catch {
    return null;
  }
}

export async function loadDarwinNodePty(copyPackage = cp) {
  let copyDirectory;
  try {
    const sourceEntry = require.resolve("node-pty");
    const sourceDirectory = dirname(dirname(sourceEntry));
    copyDirectory = createOwnedDirectory("sytui-pty-smoke-isolated-node-pty-");
    const copiedPackage = join(copyDirectory, "node-pty");
    await copyPackage(sourceDirectory, copiedPackage, { recursive: true });
    await chmod(join(copiedPackage, "prebuilds", "darwin-arm64", "spawn-helper"), 0o755);
    const module = await import(pathToFileURL(join(copiedPackage, "lib", "index.js")).href);
    temporaryDirectory = copyDirectory;
    return module;
  } catch {
    if (copyDirectory !== undefined) removeOwnedDirectory(copyDirectory);
    throw new Error(
      "Could not prepare isolated node-pty for macOS arm64; verify its installed Darwin helper.",
    );
  }
}

const GUARDIAN_SCRIPT = fileURLToPath(new URL("./owned-pty-guardian.py", import.meta.url));
const POSIX = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
const CONTROL_RETRY_MS = 20;

/**
 * Node-PTY whose `spawn` runs the app under the owning Python guardian
 * (owned-pty-guardian.py). Callers keep spawn/write/resize/onData/onExit/kill;
 * `kill()` and the added `stopApp()`/`continueApp()` go through the guardian's
 * private control socket instead of signalling a numeric PID, and a killed or hung
 * test closes the outer PTY, which makes the guardian tear the app group down.
 * Non-POSIX hosts get the plain module. An unusable guardian Python fails closed.
 */
export async function loadGuardedNodePty() {
  const module = await loadNodePty();
  if (module === null || !POSIX.has(process.platform)) return module;
  const { DRAG_PYTHON, cleanupPtySkipReason } = await import("./python-owner.mjs");
  if (cleanupPtySkipReason !== undefined) throw new Error(cleanupPtySkipReason);
  return Object.freeze({
    spawn: (file, args, options) => spawnGuarded(module, DRAG_PYTHON, file, args, options),
  });
}

function spawnGuarded(module, python, file, args, options) {
  const directory = createOwnedDirectory("sytui-pty-guardian-");
  const controlPath = join(directory, "control.sock");
  const terminal = module.spawn(
    python,
    [GUARDIAN_SCRIPT, "--control", controlPath, "--", file, ...args],
    options,
  );
  let exited = false;
  terminal.onExit(() => {
    exited = true;
    removeOwnedDirectory(directory);
  });
  // Retries while the guardian is still starting; resolves with its reply, or
  // "gone" once the guardian has exited (never signalling a stale PID).
  const control = (command) =>
    new Promise((resolve) => {
      const attempt = () => {
        if (exited) return resolve("gone");
        const socket = createConnection(controlPath);
        let reply = "";
        socket.setEncoding("utf8");
        socket.on("connect", () => socket.write(`${command}\n`));
        socket.on("data", (chunk) => {
          reply += String(chunk);
        });
        socket.on("close", () =>
          reply === "" ? setTimeout(attempt, CONTROL_RETRY_MS) : resolve(reply.trim()),
        );
        socket.on("error", () => {});
      };
      attempt();
    });
  const owned = {
    controlPath,
    kill: () => void control("terminate"),
    cleanup: () => control("terminate"),
    stopApp: () => control("stop"),
    continueApp: () => control("continue"),
  };
  return new Proxy(terminal, {
    get(target, property) {
      if (Object.hasOwn(owned, property)) return owned[property];
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
