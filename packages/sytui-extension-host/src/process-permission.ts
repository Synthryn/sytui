import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  symlinkSync,
  type Stats,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createLinuxSealedExecutable } from "@sytui/host-node";
import {
  createPrivateRuntimeLease,
  initializePrivateRuntime,
  releasePrivateRuntimeLease,
  type PrivateRuntimeLease,
} from "./private-runtime.ts";
import { closePrivateRuntimeDescriptor } from "./private-runtime-cleanup.ts";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;

const NODE_WORKER_MIN_MAJOR = 22;
const NODE_WORKER_MAX_MAJOR = 25;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
// A private image has a fresh inode, so its first macOS launch can spend longer
// in kernel and code-signature validation when hosts materialize concurrently.
const NODE_WORKER_COLD_START_TIMEOUT_MS = 10_000;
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
const privateNodeWorkerExecutablePaths = new Map<string, string>();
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

/** Open the already-attested image and retain its descriptor for one launch. */
export function openNodeWorkerExecutable(
  executable: string,
  expected: NodeWorkerIdentity,
): number | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(attestedNodeWorkerExecutablePath(executable), constants.O_RDONLY);
    const initial = fstatSync(descriptor, { bigint: false });
    if (!sameNodeWorkerMetadata(initial, expected)) return null;
    const final = fstatSync(descriptor, { bigint: false });
    if (!sameNodeWorkerMetadata(initial, final) || !sameNodeWorkerMetadata(final, expected)) {
      return null;
    }
    const retained = descriptor;
    descriptor = null;
    return retained;
  } catch {
    return null;
  } finally {
    if (descriptor !== null) {
      try {
        closeSync(descriptor);
      } catch {
        // The descriptor is already unusable when closing it fails.
      }
    }
  }
}

function attestedNodeWorkerExecutablePath(executable: string): string {
  return privateNodeWorkerExecutablePaths.get(executable) ?? executable;
}

type CachedNodeWorkerRuntime = Readonly<{
  executable: string;
  version: string;
  permissionFlag: "--permission" | "--experimental-permission";
  identity: NodeWorkerIdentity;
}>;

let cachedNodeWorkerRuntime: CachedNodeWorkerRuntime | null | undefined;
interface PrivateNodeWorkerImage {
  readonly executable: string;
  readonly identity: NodeWorkerIdentity;
  readonly lease: PrivateRuntimeLease;
  readonly descriptor: number | null;
}

/** Resolve and attest the Node executable used for isolated Component workers. */
export function resolveNodeWorkerRuntime(): NodeWorkerRuntime | null {
  const runtime = resolveTrustedNodeWorkerRuntime();
  return runtime === null ? null : freezeNodeWorkerRuntime(runtime);
}

/** Resolve the private runtime record used by process-boundary verification and launch. */
export function resolveTrustedNodeWorkerRuntime(): NodeWorkerRuntime | null {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  initializePrivateRuntime();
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

/** Verify an already-attested executable without rereading its full image. */
export function verifyNodeWorkerMetadata(
  executable: string,
  expected: NodeWorkerIdentity,
): boolean {
  const descriptor = openNodeWorkerExecutable(executable, expected);
  if (descriptor === null) return false;
  try {
    return true;
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // Verification already failed if the descriptor cannot be closed.
    }
  }
}

/** Verify the executable image backing a running worker process on Linux. */
export function verifyNodeWorkerProcessIdentity(
  pid: number,
  expected: NodeWorkerIdentity,
): boolean {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  let descriptor: number | null = null;
  try {
    descriptor = openSync(`/proc/${String(pid)}/exe`, constants.O_RDONLY);
    const current = fstatSync(descriptor, { bigint: false });
    const final = fstatSync(descriptor, { bigint: false });
    return sameNodeWorkerMetadata(current, expected) && sameNodeWorkerMetadata(current, final);
  } catch {
    return false;
  } finally {
    if (descriptor !== null) {
      try {
        closeSync(descriptor);
      } catch {
        // Verification already failed if the descriptor cannot be closed.
      }
    }
  }
}

/** Verify the text image of a running worker on Darwin without trusting argv. */
export function verifyDarwinNodeWorkerProcessIdentity(
  pid: number,
  expected: NodeWorkerIdentity,
): boolean {
  if (process.platform !== "darwin" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  const result = spawnSync(
    "/usr/sbin/lsof",
    ["-n", "-a", "-p", String(pid), "-d", "txt", "-FniD"],
    {
      cwd: "/",
      env: NODE_WORKER_ENV,
      timeout: NODE_WORKER_PROBE_TIMEOUT_MS,
      maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
      windowsHide: true,
    },
  );
  if (result.error !== undefined || result.status !== 0) return false;
  const output = decodeProcessOutput(result.stdout);
  if (output === undefined) return false;
  let device: number | null = null;
  let inode: number | null = null;
  for (const line of output.split(/\r?\n/u)) {
    if (line.startsWith("f")) {
      device = null;
      inode = null;
      continue;
    }
    if (line.startsWith("D")) {
      device = parseLsofNumber(line.slice(1));
      continue;
    }
    if (line.startsWith("i")) {
      inode = parseLsofNumber(line.slice(1));
      continue;
    }
    if (line.startsWith("n") && device === expected.device && inode === expected.inode) {
      return true;
    }
  }
  return false;
}

function parseLsofNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = /^0x[0-9a-f]+$/iu.test(trimmed)
    ? Number.parseInt(trimmed.slice(2), 16)
    : Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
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
  const expectedDigest = HOST_IS_BUN ? HOST_NODE_WORKER_DIGEST : undefined;
  if (HOST_IS_BUN && !isSha256Digest(expectedDigest)) return null;
  const privateImage = privateNodeWorkerImage(executable);
  if (privateImage === null) return null;
  let admitted = false;
  try {
    const privateIdentity = privateImage.identity;
    if (expectedDigest !== undefined && expectedDigest !== privateIdentity.sha256) return null;
    const versionResult = spawnNode(
      privateImage.executable,
      ["--version"],
      privateIdentity,
      NODE_WORKER_COLD_START_TIMEOUT_MS,
    );
    if (versionResult.status !== 0 || versionResult.stdout === undefined) return null;
    const version = versionResult.stdout.trim().replace(/^v/u, "");
    const major = parseNodeMajor(version);
    if (major === null || major < NODE_WORKER_MIN_MAJOR || major >= NODE_WORKER_MAX_MAJOR) {
      return null;
    }
    const helpResult = spawnNode(privateImage.executable, ["--help"], privateIdentity);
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
      privateImage.executable,
      [
        permissionFlag,
        "--allow-fs-read=/dev/null",
        "--allow-child-process",
        "--experimental-vm-modules",
        "--no-warnings",
        "-e",
        NODE_WORKER_ATTESTATION_SOURCE,
      ],
      privateIdentity,
    );
    if (attestation.status !== 0 || attestation.stdout?.trim() !== "sytui-node-worker") {
      return null;
    }
    if (!verifyNodeWorkerMetadata(privateImage.executable, privateIdentity)) {
      return null;
    }
    admitted = true;
    return {
      executable: privateImage.executable,
      version,
      permissionFlag,
      identity: privateIdentity,
    };
  } finally {
    if (!admitted) {
      privateNodeWorkerExecutablePaths.delete(privateImage.executable);
      if (privateImage.descriptor !== null) closePrivateRuntimeDescriptor(privateImage.descriptor);
      releasePrivateRuntimeLease(privateImage.lease);
    }
  }
}

function isSha256Digest(value: string | undefined): value is string {
  return value !== undefined && /^[a-f0-9]{64}$/u.test(value);
}

function privateNodeWorkerImage(executable: string): PrivateNodeWorkerImage | null {
  const lease = createPrivateRuntimeLease();
  if (lease === null) return null;
  return process.platform === "linux"
    ? privateLinuxNodeWorkerImage(executable, lease)
    : privateDarwinNodeWorkerImage(executable, lease);
}

function privateLinuxNodeWorkerImage(
  executable: string,
  lease: PrivateRuntimeLease,
): PrivateNodeWorkerImage | null {
  let retained = false;
  let sourceDescriptor: number | null = null;
  let sealedDescriptor: number | null = null;
  try {
    sourceDescriptor = openSync(executable, constants.O_RDONLY);
    const sourceStats = fstatSync(sourceDescriptor, { bigint: false });
    if (!isExecutableStats(sourceStats)) throw new Error("Node worker image is not a file");
    const bytes = readExecutableBytes(sourceDescriptor, sourceStats.size);
    const finalSourceStats = fstatSync(sourceDescriptor, { bigint: false });
    if (!sameNodeWorkerMetadata(sourceStats, finalSourceStats)) {
      throw new Error("Node worker image changed while it was copied");
    }
    const sealed = createLinuxSealedExecutable(bytes);
    if (sealed === null) throw new Error("sealed Linux Node worker helper is unavailable");
    sealedDescriptor = sealed.fd;
    const privateStats = fstatSync(sealedDescriptor, { bigint: false });
    if (
      !isExecutableStats(privateStats) ||
      privateStats.size !== sourceStats.size ||
      (privateStats.mode & 0o222) !== 0 ||
      (privateStats.dev === sourceStats.dev && privateStats.ino === sourceStats.ino) ||
      sealed.size !== sourceStats.size
    ) {
      throw new Error("sealed Linux Node worker image metadata is invalid");
    }
    const identity = identityFromStats(privateStats, sealed.sha256);
    if (!sameNodeWorkerMetadata(identity, privateStats)) {
      throw new Error("sealed Linux Node worker image failed final verification");
    }
    const publicExecutable = `/proc/self/fd/${String(sealedDescriptor)}`;
    privateNodeWorkerExecutablePaths.set(publicExecutable, publicExecutable);
    const descriptor = sealedDescriptor;
    sealedDescriptor = null;
    retained = true;
    return { executable: publicExecutable, identity, lease, descriptor };
  } catch {
    return null;
  } finally {
    if (sourceDescriptor !== null) closePrivateRuntimeDescriptor(sourceDescriptor);
    if (sealedDescriptor !== null) closePrivateRuntimeDescriptor(sealedDescriptor);
    if (!retained) releasePrivateRuntimeLease(lease);
  }
}

function privateDarwinNodeWorkerImage(
  executable: string,
  lease: PrivateRuntimeLease,
): PrivateNodeWorkerImage | null {
  let retained = false;
  let sourceDescriptor: number | null = null;
  let privateDescriptor: number | null = null;
  try {
    const { directory } = lease;
    const directoryPath = directory;
    const privateExecutable = join(directoryPath, "bin", basename(executable));
    mkdirSync(join(directoryPath, "bin"));
    symlinkSync(join(dirname(executable), "..", "lib"), join(directoryPath, "lib"), "dir");
    sourceDescriptor = openSync(executable, constants.O_RDONLY);
    const sourceStats = fstatSync(sourceDescriptor, { bigint: false });
    if (!isExecutableStats(sourceStats)) throw new Error("Node worker image is not a file");
    privateDescriptor = openSync(
      privateExecutable,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL,
      0o600,
    );
    const sourceHash = copyExecutableBytes(sourceDescriptor, privateDescriptor, sourceStats.size);
    const finalSourceStats = fstatSync(sourceDescriptor, { bigint: false });
    if (!sameNodeWorkerMetadata(sourceStats, finalSourceStats)) {
      throw new Error("Node worker image changed while it was copied");
    }
    const privateStats = fstatSync(privateDescriptor, { bigint: false });
    if (
      !isExecutableStats(privateStats) ||
      privateStats.size !== sourceStats.size ||
      (privateStats.dev === sourceStats.dev && privateStats.ino === sourceStats.ino)
    ) {
      throw new Error("private Node worker image metadata is invalid");
    }
    if (hashExecutableDescriptor(privateDescriptor, privateStats.size) !== sourceHash) {
      throw new Error("private Node worker image bytes changed while it was copied");
    }
    fchmodSync(privateDescriptor, privateExecutableMode(sourceStats.mode));
    const finalPrivateStats = fstatSync(privateDescriptor, { bigint: false });
    if (
      !isExecutableStats(finalPrivateStats) ||
      finalPrivateStats.size !== sourceStats.size ||
      (finalPrivateStats.mode & 0o222) !== 0
    ) {
      throw new Error("private Node worker image is writable");
    }
    chmodPrivateDirectory(directoryPath);
    const lockedIdentity = identityFromStats(finalPrivateStats, sourceHash);
    if (!sameNodeWorkerMetadata(lockedIdentity, finalPrivateStats)) {
      throw new Error("private Node worker image failed final verification");
    }
    retained = true;
    const publicExecutable = join(directory, "bin", basename(executable));
    privateNodeWorkerExecutablePaths.set(publicExecutable, privateExecutable);
    return { executable: publicExecutable, identity: lockedIdentity, lease, descriptor: null };
  } catch {
    return null;
  } finally {
    if (sourceDescriptor !== null) {
      try {
        closeSync(sourceDescriptor);
      } catch {
        // The source descriptor is private to this materialization attempt.
      }
    }
    if (privateDescriptor !== null) {
      try {
        closeSync(privateDescriptor);
      } catch {
        // The private descriptor is private to this materialization attempt.
      }
    }
    if (!retained) releasePrivateRuntimeLease(lease);
  }
}

function readExecutableBytes(descriptor: number, size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let position = 0;
  while (position < size) {
    const bytesRead = readSync(descriptor, bytes, position, size - position, position);
    if (bytesRead <= 0) throw new Error("Node worker image ended while it was read");
    position += bytesRead;
  }
  return bytes;
}

function copyExecutableBytes(
  sourceDescriptor: number,
  privateDescriptor: number,
  size: number,
): string {
  const hash = HASH_FACTORY("sha256");
  const chunk = new Uint8Array(NODE_WORKER_HASH_CHUNK_BYTES);
  let position = 0;
  while (position < size) {
    const bytesRead = readSync(
      sourceDescriptor,
      chunk,
      0,
      Math.min(chunk.byteLength, size - position),
      position,
    );
    if (bytesRead <= 0) throw new Error("Node worker image ended while it was copied");
    writeExecutableBytes(privateDescriptor, chunk, bytesRead);
    REFLECT_APPLY(HASH_UPDATE, hash, [chunk.subarray(0, bytesRead)]);
    position += bytesRead;
  }
  if (position !== size) throw new Error("Node worker image size changed while it was copied");
  return REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]);
}

function writeExecutableBytes(descriptor: number, bytes: Uint8Array, length: number): void {
  let offset = 0;
  while (offset < length) {
    const written = writeSync(descriptor, bytes, offset, length - offset);
    if (!Number.isSafeInteger(written) || written <= 0) {
      throw new Error("Node worker image write made no progress");
    }
    offset += written;
  }
}

function hashExecutableDescriptor(descriptor: number, size: number): string {
  const hash = HASH_FACTORY("sha256");
  const chunk = new Uint8Array(NODE_WORKER_HASH_CHUNK_BYTES);
  let position = 0;
  while (position < size) {
    const bytesRead = readSync(
      descriptor,
      chunk,
      0,
      Math.min(chunk.byteLength, size - position),
      position,
    );
    if (bytesRead <= 0) throw new Error("private Node worker image ended while it was verified");
    REFLECT_APPLY(HASH_UPDATE, hash, [chunk.subarray(0, bytesRead)]);
    position += bytesRead;
  }
  if (position !== size)
    throw new Error("private Node worker image size changed while it was verified");
  return REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]);
}

function privateExecutableMode(sourceMode: number): number {
  const mode = sourceMode & 0o7777;
  const nonWritableMode = mode & ~0o222;
  return nonWritableMode === 0 ? 0o500 : nonWritableMode;
}

function chmodPrivateDirectory(directory: string): void {
  // The directory remains readable but cannot be replaced by the extension
  // worker after the host has attested its private image.
  const descriptors: number[] = [];
  try {
    if (process.platform === "darwin") {
      descriptors.push(
        openSync(join(directory, "bin"), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0)),
      );
    }
    descriptors.push(openSync(directory, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0)));
    for (const descriptor of descriptors) fchmodSync(descriptor, 0o500);
  } finally {
    for (const descriptor of descriptors) {
      try {
        closeSync(descriptor);
      } catch {
        // The private directory descriptor is unusable when closing fails.
      }
    }
  }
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
  timeout = NODE_WORKER_PROBE_TIMEOUT_MS,
): { readonly status: number | null; readonly stdout?: string; readonly stderr?: string } {
  const descriptor = openNodeWorkerExecutable(executable, expectedIdentity);
  if (descriptor === null) return { status: null };
  try {
    const launchExecutable =
      process.platform === "linux" ? `/proc/self/fd/${String(descriptor)}` : executable;
    const result = spawnSync(launchExecutable, argumentsList, {
      cwd: "/",
      env: NODE_WORKER_ENV,
      timeout,
      maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
      windowsHide: true,
    });
    return {
      status: result.status,
      stdout: decodeProcessOutput(result.stdout),
      stderr: decodeProcessOutput(result.stderr),
    };
  } catch {
    return { status: null };
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // The descriptor is private to this probe and cannot be reused.
    }
  }
}

function readExecutableIdentity(executable: string): NodeWorkerIdentity | null {
  let descriptor: number | null = null;
  let identity: NodeWorkerIdentity | null = null;
  try {
    descriptor = openSync(attestedNodeWorkerExecutablePath(executable), constants.O_RDONLY);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isExecutableStats(stats)) return null;
    const hash = createHash("sha256");
    const chunk = new Uint8Array(NODE_WORKER_HASH_CHUNK_BYTES);
    while (true) {
      const bytesRead = readSync(descriptor, chunk, 0, chunk.byteLength, null);
      if (bytesRead === 0) break;
      REFLECT_APPLY(HASH_UPDATE, hash, [chunk.subarray(0, bytesRead)]);
    }
    const finalStats = fstatSync(descriptor, { bigint: false });
    if (!sameNodeWorkerMetadata(stats, finalStats)) return null;
    identity = identityFromStats(stats, REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]));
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
  return sameNodeWorkerMetadata(left, right) && left.sha256 === right.sha256;
}

function isExecutableStats(stats: Stats): boolean {
  return (
    stats.isFile() &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino) &&
    Number.isSafeInteger(stats.size) &&
    Number.isSafeInteger(stats.mode) &&
    Number.isSafeInteger(stats.uid) &&
    Number.isSafeInteger(stats.gid) &&
    Number.isFinite(stats.mtimeMs) &&
    Number.isFinite(stats.ctimeMs)
  );
}

function identityFromStats(stats: Stats, sha256: string): NodeWorkerIdentity {
  return {
    device: stats.dev,
    inode: stats.ino,
    size: stats.size,
    mode: stats.mode,
    uid: stats.uid,
    gid: stats.gid,
    modifiedMs: stats.mtimeMs,
    changedMs: stats.ctimeMs,
    sha256,
  };
}

function sameNodeWorkerMetadata(
  left: NodeWorkerIdentity | Stats,
  right: NodeWorkerIdentity | Stats,
): boolean {
  const leftMetadata = nodeWorkerMetadata(left);
  const rightMetadata = nodeWorkerMetadata(right);
  return (
    leftMetadata.device === rightMetadata.device &&
    leftMetadata.inode === rightMetadata.inode &&
    leftMetadata.size === rightMetadata.size &&
    leftMetadata.mode === rightMetadata.mode &&
    leftMetadata.uid === rightMetadata.uid &&
    leftMetadata.gid === rightMetadata.gid &&
    leftMetadata.modifiedMs === rightMetadata.modifiedMs &&
    leftMetadata.changedMs === rightMetadata.changedMs
  );
}

function nodeWorkerMetadata(value: NodeWorkerIdentity | Stats): Omit<NodeWorkerIdentity, "sha256"> {
  if ("device" in value) {
    return {
      device: value.device,
      inode: value.inode,
      size: value.size,
      mode: value.mode,
      uid: value.uid,
      gid: value.gid,
      modifiedMs: value.modifiedMs,
      changedMs: value.changedMs,
    };
  }
  return {
    device: value.dev,
    inode: value.ino,
    size: value.size,
    mode: value.mode,
    uid: value.uid,
    gid: value.gid,
    modifiedMs: value.mtimeMs,
    changedMs: value.ctimeMs,
  };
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
