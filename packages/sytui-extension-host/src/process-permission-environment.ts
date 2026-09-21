import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";

const NODE_WORKER_MIN_MAJOR = 22;
const NODE_WORKER_MAX_MAJOR = 25;
export const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
// A private image has a fresh inode, so its first macOS launch can spend longer
// in kernel and code-signature validation when hosts materialize concurrently.
export const NODE_WORKER_COLD_START_TIMEOUT_MS = 10_000;
export const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
export const NODE_WORKER_HASH_CHUNK_BYTES = 64 * 1024;
const NODE_WORKER_EXECUTABLE_ENV = "SYTUI_NODE_WORKER_EXECUTABLE";
const NODE_WORKER_DIGEST_ENV = "SYTUI_NODE_WORKER_SHA256";
const NPM_NODE_EXECUTABLE_ENV = "npm_node_execpath";

// Bun has no permission-mode equivalent. Its companion Node executable must
// be supplied by the host launcher; a PATH lookup would allow a caller-owned
// shim to become the process boundary.
export const HOST_IS_BUN = typeof process.versions.bun === "string";
const HOST_EXECUTABLE = process.execPath;
export const HOST_NODE_WORKER_EXECUTABLE = process.env[NODE_WORKER_EXECUTABLE_ENV];
export const HOST_NODE_WORKER_DIGEST = process.env[NODE_WORKER_DIGEST_ENV];
export const HOST_NPM_NODE_EXECUTABLE = process.env[NPM_NODE_EXECUTABLE_ENV];
export const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};
export const NODE_WORKER_ATTESTATION_SOURCE = String.raw`
if (
  process.release?.name !== "node" ||
  typeof process.versions.node !== "string" ||
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(process.versions.node)
) {
  process.exitCode = 71;
} else {
  process.stdout.write("sytui-node-worker");
}
`;

export function resolveNodeWorkerCandidates(): readonly string[] {
  if (!HOST_IS_BUN) {
    const executable = normalizeExecutable(HOST_EXECUTABLE);
    return executable === null ? [] : [executable];
  }
  const candidates: string[] = [];
  const explicit = candidateFromHost(HOST_NODE_WORKER_EXECUTABLE);
  if (explicit !== null) candidates.push(explicit);
  const npmNode = candidateFromHost(HOST_NPM_NODE_EXECUTABLE);
  if (npmNode !== null && !candidates.includes(npmNode)) candidates.push(npmNode);
  return candidates;
}

function normalizeExecutable(candidate: string): string | null {
  try {
    if (!isAbsolute(candidate)) return null;
    const executable = realpathSync(candidate);
    // A host path that resolves through a symlink is not a stable executable
    // identity. The host can provide the canonical path explicitly instead.
    if (executable !== candidate) return null;
    if (!statSync(executable).isFile()) return null;
    accessSync(executable, constants.X_OK);
    return executable;
  } catch {
    return null;
  }
}

function candidateFromHost(candidate: string | undefined): string | null {
  if (typeof candidate !== "string" || candidate.length === 0) return null;
  return normalizeExecutable(candidate);
}

export function hostNodePermissionFlag(): "--permission" | "--experimental-permission" | null {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

export { NODE_WORKER_MAX_MAJOR, NODE_WORKER_MIN_MAJOR };
