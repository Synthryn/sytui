import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;

const NODE_WORKER_MIN_MAJOR = 22;
const NODE_WORKER_MAX_MAJOR = 25;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_EXECUTABLE_ENV = "SYTUI_NODE_WORKER_EXECUTABLE";
const NODE_WORKER_DIGEST_ENV = "SYTUI_NODE_WORKER_SHA256";
const NPM_NODE_EXECUTABLE_ENV = "npm_node_execpath";
const NODE_WORKER_HASH_CHUNK_BYTES = 64 * 1024;
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};

// Bun has no permission-mode equivalent. Its companion Node executable must
// be supplied by the host launcher; a PATH lookup would allow a caller-owned
// shim to become the process boundary.
const HOST_IS_BUN = typeof process.versions.bun === "string";
const HOST_EXECUTABLE = process.execPath;
const HOST_NODE_WORKER_EXECUTABLE = process.env[NODE_WORKER_EXECUTABLE_ENV];
const HOST_NODE_WORKER_DIGEST = process.env[NODE_WORKER_DIGEST_ENV];
const HOST_NPM_NODE_EXECUTABLE = process.env[NPM_NODE_EXECUTABLE_ENV];
const NODE_WORKER_ATTESTATION_SOURCE = String.raw`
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

const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
if (HASH_PROTOTYPE === null) throw new Error("hash prototype is unavailable");
type Hash = ReturnType<typeof createHash>;
const HASH_UPDATE = captureMethod<Hash, [Uint8Array], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");

export interface NodePermissionOptions {
  readonly allowFsRead?: readonly string[];
  readonly allowChildProcess?: boolean;
}

export interface NodeWorkerRuntime {
  readonly executable: string;
  readonly version: string;
  readonly permissionFlag: "--permission" | "--experimental-permission";
  readonly identity: NodeWorkerIdentity;
}

/** Kernel-visible identity captured before a worker is admitted. */
export interface NodeWorkerIdentity {
  readonly device: number;
  readonly inode: number;
  readonly size: number;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly modifiedMs: number;
  readonly changedMs: number;
  readonly sha256: string;
}

type CachedNodeWorkerRuntime = Readonly<{
  executable: string;
  version: string;
  permissionFlag: "--permission" | "--experimental-permission";
  identity: NodeWorkerIdentity;
}>;

let cachedNodeWorkerRuntime: CachedNodeWorkerRuntime | null | undefined;

/** Resolve and attest the Node executable used for isolated Component workers. */
export function resolveNodeWorkerRuntime(): NodeWorkerRuntime | null {
  const runtime = resolveTrustedNodeWorkerRuntime();
  return runtime === null ? null : freezeNodeWorkerRuntime(runtime);
}

/** Resolve the private runtime record used by process-boundary verification and launch. */
export function resolveTrustedNodeWorkerRuntime(): NodeWorkerRuntime | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  if (cachedNodeWorkerRuntime !== undefined) {
    return cachedNodeWorkerRuntime === null
      ? null
      : detachNodeWorkerRuntime(cachedNodeWorkerRuntime);
  }
  let runtime: CachedNodeWorkerRuntime | null = null;
  for (const candidate of resolveNodeWorkerCandidates()) {
    runtime = attestNodeWorker(candidate);
    if (runtime !== null) break;
  }
  cachedNodeWorkerRuntime = runtime;
  return runtime === null ? null : detachNodeWorkerRuntime(runtime);
}

export function nodePermissionArguments(
  options: NodePermissionOptions = {},
): readonly string[] | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  const worker = resolveNodeWorkerRuntime();
  if (worker !== null) return nodePermissionArgumentsFor(worker, options);
  if (typeof process.versions.bun === "string") return null;
  const permissionFlag = hostNodePermissionFlag();
  return permissionFlag === null ? null : buildNodePermissionArguments(permissionFlag, options);
}

/** Build permission arguments from the privately attested runtime used for process launch. */
export function nodePermissionArgumentsForTrusted(
  options: NodePermissionOptions = {},
): readonly string[] | null {
  const worker = resolveTrustedNodeWorkerRuntime();
  return worker === null ? null : buildNodePermissionArguments(worker.permissionFlag, options);
}

export function nodePermissionArgumentsFor(
  worker: NodeWorkerRuntime,
  options: NodePermissionOptions = {},
): readonly string[] {
  return buildNodePermissionArguments(worker.permissionFlag, options);
}

/** Reject an executable that changed after the host attested it. */
export function verifyNodeWorkerIdentity(
  executable: string,
  expected: NodeWorkerIdentity,
): boolean {
  const current = readExecutableIdentity(executable);
  return current !== null && sameNodeWorkerIdentity(current, expected);
}

/** Verify the executable image backing a running worker process on Linux. */
export function verifyNodeWorkerProcessIdentity(
  pid: number,
  expected: NodeWorkerIdentity,
): boolean {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    const executable = realpathSync(`/proc/${String(pid)}/exe`);
    const current = readExecutableIdentity(executable);
    return current !== null && sameNodeWorkerIdentity(current, expected);
  } catch {
    return false;
  }
}

function buildNodePermissionArguments(
  permissionFlag: "--permission" | "--experimental-permission",
  options: NodePermissionOptions,
): readonly string[] {
  const argumentsList = [permissionFlag, "--allow-fs-read=/dev/fd/3"];
  for (const path of options.allowFsRead ?? []) {
    argumentsList.push(`--allow-fs-read=${path}`);
  }
  if (options.allowChildProcess === true) argumentsList.push("--allow-child-process");
  return argumentsList;
}

function resolveNodeWorkerCandidates(): readonly string[] {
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

function attestNodeWorker(executable: string): CachedNodeWorkerRuntime | null {
  const initialIdentity = readExecutableIdentity(executable);
  if (initialIdentity === null) return null;
  const expectedDigest = HOST_IS_BUN ? HOST_NODE_WORKER_DIGEST : undefined;
  if (HOST_IS_BUN && !isSha256Digest(expectedDigest)) return null;
  if (expectedDigest !== undefined && expectedDigest !== initialIdentity.sha256) return null;
  const versionResult = spawnNode(executable, ["--version"], initialIdentity);
  if (versionResult.status !== 0 || versionResult.stdout === undefined) return null;
  const version = versionResult.stdout.trim().replace(/^v/u, "");
  const major = parseNodeMajor(version);
  if (major === null || major < NODE_WORKER_MIN_MAJOR || major >= NODE_WORKER_MAX_MAJOR) {
    return null;
  }
  const helpResult = spawnNode(executable, ["--help"], initialIdentity);
  if (helpResult.status !== 0) return null;
  const help = `${helpResult.stdout ?? ""}\n${helpResult.stderr ?? ""}`;
  const permissionFlag = hasNodeFlag(help, "--permission")
    ? "--permission"
    : hasNodeFlag(help, "--experimental-permission")
      ? "--experimental-permission"
      : null;
  if (
    permissionFlag === null ||
    !hasNodeFlag(help, "--allow-fs-read") ||
    !hasNodeFlag(help, "--allow-child-process") ||
    !hasNodeFlag(help, "--experimental-vm-modules")
  ) {
    return null;
  }
  const attestation = spawnNode(
    executable,
    [
      permissionFlag,
      "--allow-fs-read=/dev/null",
      "--allow-child-process",
      "--experimental-vm-modules",
      "--no-warnings",
      "-e",
      NODE_WORKER_ATTESTATION_SOURCE,
    ],
    initialIdentity,
  );
  if (attestation.status !== 0 || attestation.stdout?.trim() !== "sytui-node-worker") {
    return null;
  }
  const finalIdentity = readExecutableIdentity(executable);
  if (finalIdentity === null || !sameNodeWorkerIdentity(initialIdentity, finalIdentity)) {
    return null;
  }
  return { executable, version, permissionFlag, identity: initialIdentity };
}

function isSha256Digest(value: string | undefined): value is string {
  return value !== undefined && /^[a-f0-9]{64}$/u.test(value);
}

function detachNodeWorkerRuntime(runtime: CachedNodeWorkerRuntime): NodeWorkerRuntime {
  return {
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
    identity: detachNodeWorkerIdentity(runtime.identity),
  };
}

function freezeNodeWorkerRuntime(runtime: NodeWorkerRuntime): NodeWorkerRuntime {
  return Object.freeze({
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
    identity: Object.freeze(detachNodeWorkerIdentity(runtime.identity)),
  });
}

function spawnNode(
  executable: string,
  argumentsList: readonly string[],
  expectedIdentity: NodeWorkerIdentity,
): { readonly status: number | null; readonly stdout?: string; readonly stderr?: string } {
  if (!verifyNodeWorkerIdentity(executable, expectedIdentity)) return { status: null };
  const result = spawnSync(executable, argumentsList, {
    cwd: "/",
    env: NODE_WORKER_ENV,
    timeout: NODE_WORKER_PROBE_TIMEOUT_MS,
    maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
    windowsHide: true,
  });
  if (!verifyNodeWorkerIdentity(executable, expectedIdentity)) return { status: null };
  return {
    status: result.status,
    stdout: decodeProcessOutput(result.stdout),
    stderr: decodeProcessOutput(result.stderr),
  };
}

function readExecutableIdentity(executable: string): NodeWorkerIdentity | null {
  let descriptor: number | null = null;
  let identity: NodeWorkerIdentity | null = null;
  try {
    const stats = statSync(executable);
    if (!stats.isFile() || !Number.isSafeInteger(stats.dev) || !Number.isSafeInteger(stats.ino)) {
      return null;
    }
    descriptor = openSync(executable, constants.O_RDONLY);
    const hash = createHash("sha256");
    const chunk = new Uint8Array(NODE_WORKER_HASH_CHUNK_BYTES);
    while (true) {
      const bytesRead = readSync(descriptor, chunk, 0, chunk.byteLength, null);
      if (bytesRead === 0) break;
      REFLECT_APPLY(HASH_UPDATE, hash, [chunk.subarray(0, bytesRead)]);
    }
    identity = {
      device: stats.dev,
      inode: stats.ino,
      size: stats.size,
      mode: stats.mode,
      uid: stats.uid,
      gid: stats.gid,
      modifiedMs: stats.mtimeMs,
      changedMs: stats.ctimeMs,
      sha256: REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]),
    };
  } catch {
    identity = null;
  }
  if (descriptor !== null) {
    try {
      closeSync(descriptor);
    } catch {
      return null;
    }
  }
  return identity;
}

function sameNodeWorkerIdentity(left: NodeWorkerIdentity, right: NodeWorkerIdentity): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.size === right.size &&
    left.mode === right.mode &&
    left.uid === right.uid &&
    left.gid === right.gid &&
    left.modifiedMs === right.modifiedMs &&
    left.changedMs === right.changedMs &&
    left.sha256 === right.sha256
  );
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value")) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}

function detachNodeWorkerIdentity(identity: NodeWorkerIdentity): NodeWorkerIdentity {
  return {
    device: identity.device,
    inode: identity.inode,
    size: identity.size,
    mode: identity.mode,
    uid: identity.uid,
    gid: identity.gid,
    modifiedMs: identity.modifiedMs,
    changedMs: identity.changedMs,
    sha256: identity.sha256,
  };
}

function parseNodeMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.exec(version);
  if (match?.[1] === undefined) return null;
  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

function hasNodeFlag(help: string, flag: string): boolean {
  return help
    .split(/\r?\n/u)
    .some((line) => new RegExp(`^\\s*${flag}(?:[=,\\s]|$)`, "u").test(line));
}

function hostNodePermissionFlag(): "--permission" | "--experimental-permission" | null {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}
