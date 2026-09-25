import { rmSync } from "node:fs";
import { chmod, cp, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let temporaryDirectory;
let nodePtyPromise;

process.once("exit", cleanupNodePty);

export function cleanupNodePty() {
  if (temporaryDirectory === undefined) return;
  rmSync(temporaryDirectory, { force: true, recursive: true });
  temporaryDirectory = undefined;
  nodePtyPromise = undefined;
}

export function loadNodePty() {
  nodePtyPromise ??= loadNodePtyModule();
  return nodePtyPromise;
}

async function loadNodePtyModule() {
  if (process.platform === "darwin" && process.arch === "arm64") return loadDarwinNodePty();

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
    copyDirectory = await mkdtemp(join(tmpdir(), "sytui-pty-smoke-isolated-node-pty-"));
    const copiedPackage = join(copyDirectory, "node-pty");
    await copyPackage(sourceDirectory, copiedPackage, { recursive: true });
    await chmod(join(copiedPackage, "prebuilds", "darwin-arm64", "spawn-helper"), 0o755);
    const module = await import(pathToFileURL(join(copiedPackage, "lib", "index.js")).href);
    temporaryDirectory = copyDirectory;
    return module;
  } catch {
    if (copyDirectory !== undefined) await rm(copyDirectory, { force: true, recursive: true });
    throw new Error(
      "Could not prepare isolated node-pty for macOS arm64; verify its installed Darwin helper.",
    );
  }
}
