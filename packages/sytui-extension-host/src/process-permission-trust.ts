import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  symlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { createLinuxSealedExecutable } from "@sytui/host-node";

import {
  createPrivateRuntimeLease,
  releasePrivateRuntimeLease,
  type PrivateRuntimeLease,
} from "./private-runtime.ts";
import { closePrivateRuntimeDescriptor } from "./private-runtime-cleanup.ts";
import {
  HOST_IS_BUN,
  HOST_NODE_WORKER_DIGEST,
  NODE_WORKER_ATTESTATION_SOURCE,
  NODE_WORKER_COLD_START_TIMEOUT_MS,
  NODE_WORKER_ENV,
  NODE_WORKER_HASH_CHUNK_BYTES,
  NODE_WORKER_MAX_MAJOR,
  NODE_WORKER_MIN_MAJOR,
  NODE_WORKER_PROBE_MAX_BUFFER,
  NODE_WORKER_PROBE_TIMEOUT_MS,
} from "./process-permission-environment.ts";
import type { NodeWorkerIdentity, NodeWorkerRuntime } from "./process-permission.ts";
import {
  hasNodeFlag,
  identityFromStats,
  isExecutableStats,
  isSha256Digest,
  parseLsofNumber,
  parseNodeMajor,
  sameNodeWorkerIdentity,
  sameNodeWorkerMetadata,
} from "./process-permission-validation.ts";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const OBJECT_HAS_OWN = Object.hasOwn;
const REFLECT_APPLY = Reflect.apply;

const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
if (HASH_PROTOTYPE === null) throw new Error("hash prototype is unavailable");
const privateNodeWorkerExecutablePaths = new Map<string, string>();
type Hash = ReturnType<typeof createHash>;
const HASH_UPDATE = captureMethod<Hash, [Uint8Array], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");

interface PrivateNodeWorkerImage {
  readonly executable: string;
  readonly identity: NodeWorkerIdentity;
  readonly lease: PrivateRuntimeLease;
  readonly descriptor: number | null;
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

export function attestNodeWorker(executable: string): NodeWorkerRuntime | null {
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
