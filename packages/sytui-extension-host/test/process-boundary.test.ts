import { deepStrictEqual, notStrictEqual } from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  constants,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import {
  cleanupLinuxComponentRoot,
  createLinuxComponentRoot,
  createLinuxProcessCgroup,
  assignLinuxProcessCgroup,
  darwinProcessEnvironment,
  darwinSandboxProfile,
  linuxMountIsolationCommand,
  linuxRuntimePaths,
  nodePermissionArguments,
  processBoundaryAvailability,
  trustedProcessBoundaryAvailability,
  verifyLinuxProcessCgroupMembership,
  type LinuxProcessBoundary,
  type ProcessBoundary,
  type ProcessBoundaryAvailability,
} from "../src/process-boundary.ts";
import {
  nodePermissionArgumentsForTrusted,
  resolveTrustedNodeWorkerRuntime,
} from "../src/process-permission.ts";
import {
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeQuarantine,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES as SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  type PrivateRuntimeQuarantine,
} from "../src/private-runtime-cleanup.ts";
import { PRIVATE_RUNTIME_CURSOR_PARTITIONS } from "../src/private-runtime-scavenge-cursor.ts";
import {
  createPartitionedRuntimeDirectories,
  runScavengerLaunchesUntilEmpty,
} from "../test-support/private-runtime-scavenge.ts";
import { trustedDarwinProcessEnvironment } from "../src/darwin-process-boundary.ts";
import {
  type ConfigurationFdOwner,
  openConfigurationFile,
  ProcessLaunchError,
  spawnProcess,
} from "../src/process-launcher.ts";
import { observeProcessClose, ProcessComponentRunner } from "../src/process-runner.ts";
import {
  COMPONENT_WORLD_REVISION,
  type ComponentRunnerBudget,
  type ComponentRunnerStartRequest,
} from "../src/contracts.ts";

const linuxAvailability = process.platform === "linux" ? processBoundaryAvailability() : null;
const linuxBoundaryAvailable =
  linuxAvailability?.ok === true && linuxAvailability.boundary.kind === "linux-isolated-process";
const darwinAvailability = process.platform === "darwin" ? processBoundaryAvailability() : null;
const darwinBoundaryAvailable =
  darwinAvailability?.ok === true && darwinAvailability.boundary.kind === "darwin-sandbox";
const nodeMajorVersion = Number.parseInt(process.versions.node, 10);
const supportedDarwinRuntime =
  process.platform === "darwin" && nodeMajorVersion >= 22 && nodeMajorVersion < 25;
const supportedNodeWorkerRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  nodeMajorVersion >= 22 &&
  nodeMajorVersion < 25;
const OVERSIZED_RUNTIME_ENTRY_COUNT = Math.floor((PRIVATE_RUNTIME_SCAVENGE_MAX_WORK * 3) / 4);
const OVERSIZED_RUNTIME_SCAVENGER_ATTEMPTS = 32;
const processBoundaryAvailable =
  (linuxAvailability?.ok === true || darwinAvailability?.ok === true) &&
  process.platform !== "win32";
const processBoundaryTestEnabled = processBoundaryAvailable || supportedDarwinRuntime;
const darwinBoundaryTestEnabled = darwinBoundaryAvailable || supportedDarwinRuntime;
const DARWIN_PROFILE_NODE_FIXTURE = "/test/runtime/node";
const DARWIN_PROFILE_RUNTIME_LIBRARY_FIXTURE = "/usr/lib/libSystem.B.dylib";

function requireLinuxBoundary(
  availability: ProcessBoundaryAvailability | null,
): LinuxProcessBoundary {
  if (availability?.ok === true && availability.boundary.kind === "linux-isolated-process") {
    return availability.boundary;
  }
  throw new Error("verified Linux process boundary is unavailable");
}

function requireDarwinBoundary(
  availability: ProcessBoundaryAvailability | null,
): Extract<ProcessBoundary, { readonly kind: "darwin-sandbox" }> {
  if (availability?.ok === true && availability.boundary.kind === "darwin-sandbox") {
    return availability.boundary;
  }
  throw new Error("verified Darwin process boundary is unavailable");
}

function requireNodePermissionArguments(): readonly string[] {
  const argumentsList = nodePermissionArguments({
    allowFsRead: ["/etc/hosts"],
    allowChildProcess: true,
  });
  if (argumentsList === null) throw new Error("Node permission mode is unavailable");
  return argumentsList;
}

function requireChildPid(pid: number | undefined): number {
  if (pid === undefined) throw new Error("test process did not expose a pid");
  return pid;
}

function killIfRunning(child: ReturnType<typeof spawn>): void {
  if (child.exitCode === null) child.kill("SIGKILL");
}

function requireTestFileDescriptor(value: number | undefined): number {
  if (value === undefined) throw new Error("configuration write did not receive a descriptor");
  return value;
}

function closeWithInjectedFailure(state: { calls: number }, fd: number, failure: Error): void {
  state.calls += 1;
  if (state.calls === 1) {
    closeSync(fd);
    throw failure;
  }
  closeSync(fd);
}

function closeOptionalDescriptor(descriptor: number | null): void {
  if (descriptor !== null) closeSync(descriptor);
}

function requireDirectoryOwnership(
  path: string,
): NonNullable<ReturnType<typeof capturePrivateRuntimeDirectoryOwnership>> {
  const ownership = capturePrivateRuntimeDirectoryOwnership(path);
  if (ownership === null) throw new Error("quarantine directory ownership is missing");
  return ownership;
}

function closeBeforeInjectedFailure(
  state: { calls: number; failures: number },
  fd: number,
  failure: Error,
): void {
  state.calls += 1;
  if (state.calls <= state.failures) throw failure;
  closeSync(fd);
}

function requireProcessBoundary(): ProcessBoundary {
  if (process.platform === "linux") return requireLinuxBoundary(linuxAvailability);
  if (process.platform === "darwin") return requireDarwinBoundary(darwinAvailability);
  throw new Error("verified process boundary is unavailable");
}

function requireProcessLaunchError(cause: unknown): ProcessLaunchError {
  if (cause instanceof ProcessLaunchError) return cause;
  throw cause;
}

function captureProcessLaunchFailure(operation: () => unknown): ProcessLaunchError {
  try {
    operation();
  } catch (cause: unknown) {
    return requireProcessLaunchError(cause);
  }
  throw new Error("process launch unexpectedly succeeded");
}

function requireConfigurationFdOwner(owner: ConfigurationFdOwner | null): ConfigurationFdOwner {
  if (owner !== null) return owner;
  throw new Error("configuration descriptor owner was not retained");
}

interface ConcurrentWorkerSnapshot {
  readonly executable: string;
  readonly sourceInode: number;
  readonly sourceDevice: number;
  readonly privateInode: number;
  readonly privateDevice: number;
  readonly privateMode: number;
  readonly digest: string;
}

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface BoundedScavengingResult {
  readonly remaining: number;
}

interface OversizedScavengingSnapshot {
  readonly source: boolean;
  readonly quarantine: boolean;
  readonly payload: number | null;
  readonly later: boolean;
}

interface OversizedReclaimResult {
  readonly reclaimed: boolean;
  readonly laterRemovedWithPayloadRemaining: boolean;
}

interface ForcedCleanupSnapshot {
  readonly moved: boolean;
  readonly removed: boolean;
  readonly quarantine: boolean;
}

interface ScavengerSnapshot {
  readonly rootEntries: number;
  readonly runtimeEntries: number;
  readonly remainingEntries: number;
}

interface LazyScavengingSnapshot {
  readonly untouchedAfterImport: boolean;
  readonly signalListenersBefore: number;
  readonly signalListenersAfterImport: number;
  readonly processPidReadsAfterImport: number;
  readonly processPidReadsAfterFirstUse: number;
  readonly processPidReadsAfterRepeatedUse: number;
  readonly removedAfterFirstUse: boolean;
  readonly preservedAfterRepeatedUse: boolean;
}

function runConcurrentWorkerProbe(
  source: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", source],
      {
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...environment, NODE_OPTIONS: "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("concurrent worker probe timed out"));
    }, 30_000);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (cause) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(cause);
    });
    child.once("close", (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ status, stdout, stderr });
    });
  });
}

async function terminateProbe(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => child.once("close", () => resolve()));
}

async function terminateOptionalProbe(child: ReturnType<typeof spawn> | null): Promise<void> {
  if (child !== null) await terminateProbe(child);
}

function readProbePath(child: ReturnType<typeof spawn>, timeoutMessage: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`${timeoutMessage} timed out`))),
      30_000,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.once("data", (chunk: string) => finish(() => resolve(chunk.trim())));
    child.once("error", (cause) => finish(() => reject(cause)));
    child.once("close", () =>
      finish(() => reject(new Error(`${timeoutMessage} exited before publishing a path`))),
    );
  });
}

function requirePrivateRuntimeOwnerPid(directory: string): string {
  const match = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u.exec(basename(directory));
  if (match?.[1] === undefined) throw new Error("private runtime path was invalid");
  return match[1];
}

async function reclaimAcrossStartupScavengers(
  source: string,
  initialSnapshot: OversizedScavengingSnapshot,
  environment: NodeJS.ProcessEnv,
): Promise<OversizedReclaimResult> {
  let laterRemovedWithPayloadRemaining =
    initialSnapshot.payload !== null && initialSnapshot.payload > 0 && !initialSnapshot.later;
  let previousSnapshot = initialSnapshot;
  for (let attempt = 0; attempt < OVERSIZED_RUNTIME_SCAVENGER_ATTEMPTS; attempt += 1) {
    const snapshot = await runOversizedScavenger(source, environment);
    if (
      !previousSnapshot.later &&
      previousSnapshot.payload !== null &&
      previousSnapshot.payload > 0 &&
      snapshot.quarantine &&
      snapshot.payload !== null &&
      snapshot.payload >= previousSnapshot.payload
    ) {
      throw new Error("oversized orphan reclamation made no startup progress");
    }
    laterRemovedWithPayloadRemaining ||=
      snapshot.payload !== null && snapshot.payload > 0 && !snapshot.later;
    if (!snapshot.source && !snapshot.quarantine && snapshot.payload === null && !snapshot.later)
      return { reclaimed: true, laterRemovedWithPayloadRemaining };
    previousSnapshot = snapshot;
  }
  return { reclaimed: false, laterRemovedWithPayloadRemaining };
}

async function runOversizedScavenger(
  source: string,
  environment: NodeJS.ProcessEnv,
): Promise<OversizedScavengingSnapshot> {
  const result = await runConcurrentWorkerProbe(source, environment);
  if (result.status !== 0) throw new Error(`startup scavenger failed: ${result.stderr}`);
  if (result.stderr !== "") throw new Error(`startup scavenger wrote stderr: ${result.stderr}`);
  return parseOversizedScavengingSnapshot(result.stdout);
}

async function runScavengerUntilRemoved(
  source: string,
  environment: NodeJS.ProcessEnv,
): Promise<ChildResult> {
  let last: ChildResult | null = null;
  for (let attempt = 0; attempt < PRIVATE_RUNTIME_CURSOR_PARTITIONS; attempt += 1) {
    const result = await runConcurrentWorkerProbe(source, environment);
    if (result.status !== 0) throw new Error(`scavenger probe failed: ${result.stderr}`);
    if (result.stderr !== "") throw new Error(`scavenger probe wrote stderr: ${result.stderr}`);
    last = result;
    if (result.stdout === JSON.stringify({ orphan: false, live: true, foreign: true }))
      return result;
  }
  throw new Error(`scavenger did not remove orphan: ${last?.stdout ?? "no result"}`);
}

function parseOversizedScavengingSnapshot(value: string): OversizedScavengingSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("oversized scavenging probe returned malformed JSON", { cause });
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("oversized scavenging probe returned an invalid result");
  }
  if (!("source" in parsed) || typeof parsed.source !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid source state");
  }
  if (!("quarantine" in parsed) || typeof parsed.quarantine !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid quarantine state");
  }
  if (
    !("payload" in parsed) ||
    (parsed.payload !== null &&
      (typeof parsed.payload !== "number" || !Number.isSafeInteger(parsed.payload)))
  ) {
    throw new Error("oversized scavenging probe returned an invalid payload state");
  }
  if (!("later" in parsed) || typeof parsed.later !== "boolean") {
    throw new Error("oversized scavenging probe returned an invalid later state");
  }
  return {
    source: parsed.source,
    quarantine: parsed.quarantine,
    payload: parsed.payload,
    later: parsed.later,
  };
}

function cleanupOversizedOrphan(directory: string | null, runtimeRoot: string): void {
  if (directory === null) return;
  rmSync(directory, { recursive: true, force: true });
  const ownerPid = requirePrivateRuntimeOwnerPid(directory);
  for (const name of readdirSync(runtimeRoot)) {
    if (name.startsWith(`sytui-node-worker-quarantine-${ownerPid}-`))
      rmSync(join(runtimeRoot, name), { recursive: true, force: true });
  }
}

function parseConcurrentWorkerSnapshot(result: ChildResult): ConcurrentWorkerSnapshot {
  if (result.status !== 0) {
    throw new Error(`concurrent worker probe failed: ${result.stderr}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch (cause: unknown) {
    throw new Error("concurrent worker probe returned malformed JSON", { cause });
  }
  if (!isConcurrentWorkerSnapshot(value)) {
    throw new Error("concurrent worker probe returned an invalid snapshot");
  }
  return value;
}

function isConcurrentWorkerSnapshot(value: unknown): value is ConcurrentWorkerSnapshot {
  if (typeof value !== "object" || value === null) return false;
  if (!("executable" in value) || typeof value.executable !== "string") return false;
  if (!("sourceInode" in value) || !Number.isSafeInteger(value.sourceInode)) return false;
  if (!("sourceDevice" in value) || !Number.isSafeInteger(value.sourceDevice)) return false;
  if (!("privateInode" in value) || !Number.isSafeInteger(value.privateInode)) return false;
  if (!("privateDevice" in value) || !Number.isSafeInteger(value.privateDevice)) return false;
  if (!("privateMode" in value) || !Number.isSafeInteger(value.privateMode)) return false;
  return "digest" in value && typeof value.digest === "string";
}

function parseBoundedScavengingResult(value: string): BoundedScavengingResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("bounded scavenging probe returned malformed JSON", { cause });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("remaining" in parsed) ||
    typeof parsed.remaining !== "number" ||
    !Number.isSafeInteger(parsed.remaining) ||
    parsed.remaining < 0
  ) {
    throw new Error("bounded scavenging probe returned an invalid result");
  }
  return { remaining: parsed.remaining };
}

function parseForcedCleanupSnapshots(value: string): readonly ForcedCleanupSnapshot[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("forced cleanup probe returned malformed JSON", { cause });
  }
  if (!isUnknownArray(parsed)) throw new Error("forced cleanup probe returned an invalid result");
  const snapshots: ForcedCleanupSnapshot[] = [];
  for (const item of parsed) {
    if (
      !isRecordValue(item) ||
      !("moved" in item) ||
      typeof item.moved !== "boolean" ||
      !("removed" in item) ||
      typeof item.removed !== "boolean" ||
      !("quarantine" in item) ||
      typeof item.quarantine !== "boolean"
    ) {
      throw new Error("forced cleanup probe returned an invalid snapshot");
    }
    snapshots.push({ moved: item.moved, removed: item.removed, quarantine: item.quarantine });
  }
  return snapshots;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseScavengerSnapshot(value: string): ScavengerSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("fair scavenger probe returned malformed JSON", { cause });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("rootEntries" in parsed) ||
    typeof parsed.rootEntries !== "number" ||
    !Number.isSafeInteger(parsed.rootEntries) ||
    parsed.rootEntries < 0 ||
    !("runtimeEntries" in parsed) ||
    typeof parsed.runtimeEntries !== "number" ||
    !Number.isSafeInteger(parsed.runtimeEntries) ||
    parsed.runtimeEntries < 0 ||
    !("remainingEntries" in parsed) ||
    typeof parsed.remainingEntries !== "number" ||
    !Number.isSafeInteger(parsed.remainingEntries) ||
    parsed.remainingEntries < 0
  ) {
    throw new Error("fair scavenger probe returned an invalid snapshot");
  }
  return {
    rootEntries: parsed.rootEntries,
    runtimeEntries: parsed.runtimeEntries,
    remainingEntries: parsed.remainingEntries,
  };
}

async function runFairScavengerLaunches(
  source: string,
  environment: NodeJS.ProcessEnv,
  initialEntries: number,
  maximumAttempts: number,
): Promise<readonly ScavengerSnapshot[]> {
  const snapshots: ScavengerSnapshot[] = [];
  let rootEntries = initialEntries;
  let remainingEntries = initialEntries;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    const result = await runConcurrentWorkerProbe(source, environment);
    if (result.status !== 0) throw new Error(`fair scavenger probe failed: ${result.stderr}`);
    if (result.stderr !== "")
      throw new Error(`fair scavenger probe wrote stderr: ${result.stderr}`);
    const snapshot = parseScavengerSnapshot(result.stdout);
    snapshots.push(snapshot);
    rootEntries = snapshot.rootEntries;
    remainingEntries = snapshot.remainingEntries;
    if (remainingEntries === 0 && rootEntries === 0) break;
  }
  return snapshots;
}

function parseLazyScavengingSnapshot(value: string): LazyScavengingSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("lazy scavenger probe returned malformed JSON", { cause });
  }
  if (!isLazyScavengingSnapshot(parsed))
    throw new Error("lazy scavenger probe returned an invalid result");
  return parsed;
}

function isLazyScavengingSnapshot(value: unknown): value is LazyScavengingSnapshot {
  if (typeof value !== "object" || value === null) return false;
  return (
    "untouchedAfterImport" in value &&
    typeof value.untouchedAfterImport === "boolean" &&
    "signalListenersBefore" in value &&
    typeof value.signalListenersBefore === "number" &&
    Number.isSafeInteger(value.signalListenersBefore) &&
    "signalListenersAfterImport" in value &&
    typeof value.signalListenersAfterImport === "number" &&
    Number.isSafeInteger(value.signalListenersAfterImport) &&
    "processPidReadsAfterImport" in value &&
    typeof value.processPidReadsAfterImport === "number" &&
    Number.isSafeInteger(value.processPidReadsAfterImport) &&
    "processPidReadsAfterFirstUse" in value &&
    typeof value.processPidReadsAfterFirstUse === "number" &&
    Number.isSafeInteger(value.processPidReadsAfterFirstUse) &&
    "processPidReadsAfterRepeatedUse" in value &&
    typeof value.processPidReadsAfterRepeatedUse === "number" &&
    Number.isSafeInteger(value.processPidReadsAfterRepeatedUse) &&
    "removedAfterFirstUse" in value &&
    typeof value.removedAfterFirstUse === "boolean" &&
    "preservedAfterRepeatedUse" in value &&
    typeof value.preservedAfterRepeatedUse === "boolean"
  );
}

function setDetachedField(target: object, property: PropertyKey, value: unknown): void {
  if (!Reflect.set(target, property, value)) {
    throw new Error(`trusted process record field ${String(property)} was not mutable`);
  }
}

function assertTrustedRecordsDetached(): void {
  const boundary = trustedProcessBoundaryAvailability();
  const boundarySnapshot = boundary.ok
    ? { ok: true as const, boundary: { ...boundary.boundary } }
    : { ok: false as const, reason: boundary.reason };
  const runtime = resolveTrustedNodeWorkerRuntime();
  const runtimeSnapshot = runtime === null ? null : { ...runtime };
  const permissionArguments = nodePermissionArgumentsForTrusted({
    allowFsRead: ["/etc/hosts"],
    allowChildProcess: true,
  });
  const permissionSnapshot = permissionArguments === null ? null : [...permissionArguments];
  const environment = trustedDarwinProcessEnvironment();
  const environmentSnapshot = { ...environment };

  if (boundary.ok) {
    setDetachedField(boundary.boundary, "nodeExecutable", "/tmp/forged-node");
  } else {
    setDetachedField(boundary, "reason", "forged cached boundary");
  }
  if (runtime !== null) {
    setDetachedField(runtime, "permissionFlag", "--forged-permission");
  }
  if (permissionArguments !== null) {
    setDetachedField(permissionArguments, 0, "--forged-permission");
  }
  setDetachedField(environment, "PATH", "/tmp");

  const freshBoundary = trustedProcessBoundaryAvailability();
  const freshRuntime = resolveTrustedNodeWorkerRuntime();
  const freshPermissionArguments = nodePermissionArgumentsForTrusted({
    allowFsRead: ["/etc/hosts"],
    allowChildProcess: true,
  });
  const freshEnvironment = trustedDarwinProcessEnvironment();
  notStrictEqual(freshBoundary, boundary);
  deepStrictEqual(
    freshBoundary.ok ? { ok: true, boundary: { ...freshBoundary.boundary } } : freshBoundary,
    boundarySnapshot,
  );
  if (runtime !== null) notStrictEqual(freshRuntime, runtime);
  deepStrictEqual(freshRuntime, runtimeSnapshot);
  if (permissionArguments !== null) notStrictEqual(freshPermissionArguments, permissionArguments);
  deepStrictEqual(freshPermissionArguments, permissionSnapshot);
  notStrictEqual(freshEnvironment, environment);
  deepStrictEqual(freshEnvironment, environmentSnapshot);
}

describe("production process boundary launchers", () => {
  it.skipIf(process.platform === "win32")(
    "writes configuration bytes through one private positional descriptor",
    () => {
      const writes: Array<{
        readonly offset: number;
        readonly length: number;
        readonly position: number;
      }> = [];
      const fd = openConfigurationFile("contained", {
        writeConfiguration(descriptor, buffer, offset, length, position) {
          writes.push({ offset, length, position });
          return writeSync(descriptor, buffer, offset, length, position);
        },
      });
      try {
        expect(fstatSync(fd).mode & 0o777).toBe(0o600);
        expect(writes).toEqual([{ offset: 0, length: 9, position: 0 }]);
        const bytes = Buffer.alloc(9);
        expect(readSync(fd, bytes, 0, bytes.byteLength, null)).toBe(9);
        expect(bytes.toString("utf8")).toBe("contained");
      } finally {
        closeSync(fd);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "cleans a configuration descriptor after an injected write failure",
    () => {
      const writeFailure = new Error("injected configuration write failure");
      let capturedFd: number | undefined;
      let closeCalls = 0;
      expect(() =>
        openConfigurationFile("contained", {
          writeConfiguration(fd, _buffer, _offset, _length, _position) {
            capturedFd = fd;
            throw writeFailure;
          },
          closeConfiguration(fd) {
            closeCalls += 1;
            closeSync(fd);
          },
        }),
      ).toThrow(writeFailure);
      expect(closeCalls).toBe(1);
      const descriptor = requireTestFileDescriptor(capturedFd);
      expect(() => fstatSync(descriptor)).toThrow("bad file descriptor");
    },
  );

  it.skipIf(!linuxBoundaryAvailable)(
    "aggregates close and admission-channel teardown failures after spawning",
    () => {
      const boundary = requireLinuxBoundary(linuxAvailability);
      const closeFailure = new Error("injected configuration close failure");
      const destroyFailure = new Error("injected admission destroy failure");
      const closeState = { calls: 0 };
      let destroyCalls = 0;
      expect(() =>
        spawnProcess(
          boundary,
          { maxOldGenerationMb: 48, maxYoungGenerationMb: 5, stackKilobytes: 1024 },
          1 * 1_048_576,
          64 * 1_048_576,
          "{}",
          {
            useExtraConfigurationFd: true,
            closeConfiguration(fd) {
              closeWithInjectedFailure(closeState, fd, closeFailure);
            },
            destroyAdmission() {
              destroyCalls += 1;
              throw destroyFailure;
            },
          },
        ),
      ).toThrow(AggregateError);
      expect(closeState.calls).toBeGreaterThanOrEqual(1);
      expect(destroyCalls).toBe(1);
    },
  );

  it.skipIf(!processBoundaryTestEnabled)(
    "retains and retries a configuration descriptor after a close-before-close failure",
    async () => {
      const boundary = requireProcessBoundary();
      const closeFailure = new Error("injected configuration close-before-close failure");
      const closeState = { calls: 0, failures: 2 };
      let capturedFd: number | undefined;
      const launchFailure = captureProcessLaunchFailure(() =>
        spawnProcess(
          boundary,
          { maxOldGenerationMb: 48, maxYoungGenerationMb: 5, stackKilobytes: 1024 },
          1 * 1_048_576,
          64 * 1_048_576,
          "{}",
          {
            useExtraConfigurationFd: true,
            closeConfiguration(fd) {
              capturedFd = fd;
              closeBeforeInjectedFailure(closeState, fd, closeFailure);
            },
          },
        ),
      );
      expect(closeState.calls).toBe(2);
      const owner = requireConfigurationFdOwner(launchFailure.spawned.configurationFdOwner);
      const descriptor = requireTestFileDescriptor(capturedFd);
      expect(() => fstatSync(descriptor)).not.toThrow();
      await expect(launchFailure.cleanup).rejects.toThrow(
        "Component process startup cleanup failed",
      );
      owner.close();
      expect(closeState.calls).toBe(3);
      expect(() => fstatSync(descriptor)).toThrow("bad file descriptor");
      owner.close();
      expect(closeState.calls).toBe(3);
    },
  );

  it.skipIf(process.platform === "win32")(
    "opens probe operations explicitly while keeping production permissions narrow",
    () => {
      const production = nodePermissionArguments();
      expect(production).not.toBeNull();

      expect(production).toEqual(expect.arrayContaining(["--allow-fs-read=/dev/fd/3"]));
      expect(production).not.toContain("--allow-net");
      expect(production).not.toContain("--allow-child-process");

      const probe = nodePermissionArguments({
        allowFsRead: ["/etc/hosts"],
        allowChildProcess: true,
      });
      expect(probe).not.toBeNull();
      expect(probe).toEqual(
        expect.arrayContaining(["--allow-fs-read=/etc/hosts", "--allow-child-process"]),
      );
    },
  );

  it("detaches trusted process records before crossing module boundaries", () => {
    expect(assertTrustedRecordsDetached()).toBeUndefined();
  });

  it.skipIf(!supportedNodeWorkerRuntime)(
    "materializes independent non-writable worker images for concurrent hosts under cold-start pressure",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-cold-start-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = `import { statSync } from "node:fs";\nimport childProcess from "node:child_process";\nimport { syncBuiltinESMExports } from "node:module";\nconst originalSpawnSync = childProcess.spawnSync;\nchildProcess.spawnSync = (executable, argumentsList, options) => argumentsList?.length === 1 && argumentsList[0] === "--version" && options?.timeout <= 2_000 ? { status: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } : originalSpawnSync(executable, argumentsList, options);\nsyncBuiltinESMExports();\nconst { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});\nconst runtime = resolveTrustedNodeWorkerRuntime();\nif (runtime === null) { process.exitCode = 71; } else {\n  const source = statSync(process.execPath);\n  const privateImage = statSync(runtime.executable);\n  if (\n    !privateImage.isFile() ||\n    (privateImage.mode & 0o222) !== 0 ||\n    privateImage.dev !== runtime.identity.device ||\n    privateImage.ino !== runtime.identity.inode ||\n    (privateImage.dev === source.dev && privateImage.ino === source.ino)\n  ) process.exitCode = 71;\n  else process.stdout.write(JSON.stringify({\n    executable: runtime.executable,\n    sourceInode: source.ino,\n    sourceDevice: source.dev,\n    privateInode: privateImage.ino,\n    privateDevice: privateImage.dev,\n    privateMode: privateImage.mode,\n    digest: runtime.identity.sha256,\n  }));\n}`;
      let results: readonly ChildResult[];
      try {
        results = await Promise.all(
          Array.from({ length: 4 }, () => runConcurrentWorkerProbe(source, probeEnvironment)),
        );
      } finally {
        spawnSync("/bin/chmod", ["-R", "u+rwX", runtimeRoot]);
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
      const snapshots = results.map(parseConcurrentWorkerSnapshot);
      for (const snapshot of snapshots) {
        expect(snapshot.executable).toMatch(
          /^\/proc\/self\/fd\/\d+$|\/sytui-node-worker-\d+-[A-Za-z0-9]+\/bin\/node$/u,
        );
      }
      expect(
        new Set(
          snapshots.map(
            (snapshot) => `${snapshot.privateDevice}:${snapshot.privateInode}:${snapshot.digest}`,
          ),
        ).size,
      ).toBe(snapshots.length);
      for (const snapshot of snapshots) {
        expect(snapshot.privateMode & 0o222).toBe(0);
        expect(snapshot.privateInode).not.toBe(snapshot.sourceInode);
        expect(snapshot.digest).toMatch(/^[a-f0-9]{64}$/u);
      }
    },
  );

  it.skipIf(!supportedNodeWorkerRuntime)(
    "eagerly removes a private image when runtime attestation fails",
    async () => {
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        `const fixture = mkdtempSync(${JSON.stringify(`${tmpdir()}/sytui-attestation-test-`)});`,
        "const executable = `${fixture}/node`;",
        'writeFileSync(executable, "#!/bin/sh\\nexit 1\\n");',
        "chmodSync(executable, 0o755);",
        'Object.defineProperty(process, "execPath", { value: executable });',
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const runtime = resolveTrustedNodeWorkerRuntime();",
        "const prefix = `sytui-node-worker-${String(process.pid)}-`;",
        "const directories = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp').filter((name) => name.startsWith(prefix));",
        "rmSync(fixture, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ runtime: runtime === null, directories }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ runtime: true, directories: [] }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "removes a partially-created private runtime despite missing layout entries",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";',
        `const { createPrivateRuntimeLease, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "mkdirSync(`${lease.directory}/bin`);",
        "rmSync(`${lease.directory}/bin`, { recursive: true, force: true });",
        "chmodSync(lease.directory, 0o500);",
        "releasePrivateRuntimeLease(lease);",
        "process.stdout.write(JSON.stringify({ exists: existsSync(lease.directory) }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ exists: false }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not remove a replacement reached through a runtime symlink",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, lstatSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "const replacement = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp'}/sytui-runtime-replacement-${String(process.pid)}-`);",
        "writeFileSync(`${replacement}/marker`, 'foreign');",
        "const original = lease.directory;",
        "const retained = `${original}-retained`;",
        "renameSync(original, retained);",
        "symlinkSync(replacement, original);",
        "releasePrivateRuntimeLease(lease);",
        "const preserved = lstatSync(original).isSymbolicLink() && existsSync(`${replacement}/marker`);",
        "rmSync(original, { force: true });",
        "rmSync(retained, { recursive: true, force: true });",
        "rmSync(replacement, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ preserved }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not rewrite a same-uid hardlinked scavenger cursor victim",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-cursor-hardlink-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const victim = join(root, 'cursor-victim');",
        "const cursor = join(root, '.sytui-scavenge-cursor');",
        "writeFileSync(victim, 'cursor-victim-data');",
        "chmodSync(victim, 0o600);",
        "linkSync(victim, cursor);",
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "const temporary = readdirSync(root).some((name) => name.startsWith('.sytui-scavenge-cursor-'));",
        "const result = { orphan: existsSync(orphan), victim: readFileSync(victim, 'utf8'), cursor: readFileSync(cursor, 'utf8'), links: statSync(victim).nlink, temporary };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            orphan: false,
            victim: "cursor-victim-data",
            cursor: "cursor-victim-data",
            links: 2,
            temporary: false,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "attests a fresh private macOS temporary root without shared residue",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "sytui-production-home-"));
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-production-scavenge-"));
      const productionTmpRoot = mkdtempSync(join(tmpdir(), "sytui-production-tmp-"));
      const sharedUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
      ).href;
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const productionSource = [
        'import { existsSync, lstatSync, readdirSync } from "node:fs";',
        'import { dirname } from "node:path";',
        `const { PRIVATE_RUNTIME_ROOT, isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const beforeRoot = existsSync(PRIVATE_RUNTIME_ROOT);",
        "let scavengeCalls = 0;",
        "const noOpScavenge = () => { scavengeCalls += 1; };",
        "initializePrivateRuntime(noOpScavenge);",
        "const target = lstatSync(PRIVATE_RUNTIME_ROOT);",
        "const configuredParent = lstatSync(process.env.TMPDIR ?? '');",
        "const runtimeParent = lstatSync(dirname(PRIVATE_RUNTIME_ROOT));",
        "const freshParentEntries = readdirSync(process.env.TMPDIR ?? '');",
        "const rootName = PRIVATE_RUNTIME_ROOT.slice(PRIVATE_RUNTIME_ROOT.lastIndexOf('/') + 1);",
        "process.stdout.write(JSON.stringify({ root: PRIVATE_RUNTIME_ROOT, attested: isPrivateRuntimeRootAttested(), beforeRoot, freshParent: configuredParent.dev === runtimeParent.dev && configuredParent.ino === runtimeParent.ino, freshParentClean: freshParentEntries.length === 1 && freshParentEntries[0] === rootName, notSharedRoot: !/^\\/private\\/tmp\\/sytui-private-runtime-\\d+$/u.test(PRIVATE_RUNTIME_ROOT), targetRoot: target.uid === process.getuid(), targetDirectory: target.isDirectory(), targetMode: (target.mode & 0o7777) === 0o700, scavengeCalls }));",
      ].join("\n");
      const isolatedSource = [
        'import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=orphan\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const attested = isPrivateRuntimeRootAttested();",
        "const before = existsSync(orphan);",
        "initializePrivateRuntime();",
        "process.stdout.write(JSON.stringify({ attested, before, removed: !existsSync(orphan) }));",
      ].join("\n");
      try {
        const production = await runConcurrentWorkerProbe(productionSource, {
          ...process.env,
          NODE_ENV: "production",
          TMPDIR: productionTmpRoot,
          HOME: home,
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: "",
        });
        expect(production.status).toBe(0);
        expect(production.stderr).toBe("");
        expect(production.stdout).toMatch(
          /^\{"root":"\/private\/tmp\/sytui-production-tmp-[A-Za-z0-9]+\/sytui-private-runtime-\d+","attested":true,"beforeRoot":false,"freshParent":true,"freshParentClean":true,"notSharedRoot":true,"targetRoot":true,"targetDirectory":true,"targetMode":true,"scavengeCalls":1\}$/u,
        );
        const isolated = await runConcurrentWorkerProbe(isolatedSource, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
          NODE_OPTIONS: "",
        });
        expect(isolated.status).toBe(0);
        expect(isolated.stderr).toBe("");
        expect(isolated.stdout).toBe(
          JSON.stringify({ attested: true, before: true, removed: true }),
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(productionTmpRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "retains ownership across a bounded mid-removal failure and retries it",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "for (let index = 0; index < 3000; index += 1) writeFileSync(`${lease.directory}/entry-${String(index)}`, 'x');",
        "const prefix = `sytui-node-worker-quarantine-${String(process.pid)}-`;",
        "releasePrivateRuntimeLease(lease);",
        "const failed = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp').some((name) => name.startsWith(prefix));",
        "for (let attempt = 0; attempt < 8 && readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp').some((name) => name.startsWith(prefix)); attempt += 1) releasePrivateRuntimeLease(lease);",
        "const retried = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp').some((name) => name.startsWith(prefix));",
        "const result = { failed, retried, source: existsSync(lease.directory) };",
        "for (const name of readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp')) if (name.startsWith(prefix)) rmSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp'}/${name}`, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ failed: true, retried: false, source: false }));
    },
  );

  it("does not close a descriptor reused after quarantine closure", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-quarantine-descriptor-"));
    const ownerPath = join(directory, ".sytui-owner");
    writeFileSync(ownerPath, "owner");
    let replacement: number | null = null;
    try {
      const directoryDescriptor = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
      const lockDescriptor = openSync(ownerPath, constants.O_RDONLY);
      const directoryOwnership = requireDirectoryOwnership(directory);
      const lockStats = fstatSync(lockDescriptor, { bigint: false });
      const quarantine: PrivateRuntimeQuarantine = {
        parent: directory,
        parentOwnership: {
          ...directoryOwnership,
          lockDevice: lockStats.dev,
          lockInode: lockStats.ino,
        },
        parentDirectoryDescriptor: directoryDescriptor,
        parentLockDescriptor: lockDescriptor,
        parentOwnerBytes: new Uint8Array(),
        payload: join(directory, "payload"),
        payloadDescriptor: null,
        trash: join(directory, ".sytui-trash"),
        trashState: { kind: "present", ownership: directoryOwnership },
        ownerBackup: join(directory, ".sytui-owner-backup"),
        trashEntries: new Map(),
        requireOwner: true,
        nextTrashEntry: 0,
        payloadMoved: false,
        payloadRemoved: false,
      };

      closePrivateRuntimeQuarantine(quarantine);
      const replacementDescriptor = openSync(ownerPath, constants.O_RDONLY);
      replacement = replacementDescriptor;
      expect([lockDescriptor, directoryDescriptor]).toContain(replacementDescriptor);
      closePrivateRuntimeQuarantine(quarantine);
      expect(() => fstatSync(replacementDescriptor)).not.toThrow();
    } finally {
      closeOptionalDescriptor(replacement);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "continues source cleanup after a pre-rename budget cutoff",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";',
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const first = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(11, 60_000), null, ownerBytes);",
        "const sourceAfterFirst = existsSync(lease.directory);",
        "const firstQuarantine = first.quarantine;",
        "const second = firstQuarantine === null ? { removed: false, quarantine: null } : removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), firstQuarantine, ownerBytes);",
        "const result = { firstRemoved: first.removed, firstQuarantine: firstQuarantine !== null, firstMoved: firstQuarantine?.payloadMoved ?? false, sourceAfterFirst, secondRemoved: second.removed, secondQuarantine: second.quarantine !== null, sourceAfterSecond: existsSync(lease.directory) };",
        "if (second.quarantine !== null) closePrivateRuntimeQuarantine(second.quarantine);",
        "for (const name of readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp')) if (name.startsWith(`sytui-node-worker-quarantine-${String(process.pid)}-`)) rmSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp'}/${name}`, { recursive: true, force: true });",
        "rmSync(lease.directory, { recursive: true, force: true });",
        "if (!result.firstQuarantine || result.firstRemoved || result.firstMoved || !result.sourceAfterFirst || !result.secondRemoved || result.secondQuarantine || result.sourceAfterSecond) process.exitCode = 72;",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          firstRemoved: false,
          firstQuarantine: true,
          firstMoved: false,
          sourceAfterFirst: true,
          secondRemoved: true,
          secondQuarantine: false,
          sourceAfterSecond: false,
        }),
      );
    },
  );

  it.skipIf(process.platform === "win32")("preserves a numeric foreign runtime entry", async () => {
    const privateRuntimeUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
    ).href;
    const source = [
      'import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
      "const foreignPid = String(process.pid + 1);",
      "const foreign = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp'}/sytui-node-worker-${foreignPid}-`);",
      "writeFileSync(`${foreign}/.sytui-owner`, `sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=foreign\\n`);",
      "chmodSync(`${foreign}/.sytui-owner`, 0o600);",
      `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
      "initializePrivateRuntime();",
      "const preserved = existsSync(foreign);",
      "rmSync(foreign, { recursive: true, force: true });",
      "process.stdout.write(JSON.stringify({ preserved }));",
    ].join("\n");
    const result = await runConcurrentWorkerProbe(source);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
  });

  it.skipIf(process.platform === "win32")(
    "preserves a live PID whose ownership token no longer matches",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
        "const runtimeRoot = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '/tmp'}/sytui-live-pid-token-`); process.env.NODE_ENV = 'test'; process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = runtimeRoot; process.env.TMPDIR = runtimeRoot;",
        "const directory = mkdtempSync(`${runtimeRoot}/sytui-node-worker-${String(process.pid)}-`);",
        "writeFileSync(`${directory}/.sytui-owner`, `sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=reused-pid-token\\n`);",
        "chmodSync(`${directory}/.sytui-owner`, 0o600);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "const preserved = existsSync(directory);",
        "rmSync(directory, { recursive: true, force: true }); rmSync(runtimeRoot, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ preserved }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "bounds global runtime scavenging to a finite directory scan",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-bounded-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, mkdtempSync, rmSync } from "node:fs";',
        'import { join } from "node:path";',
        `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
        "const directories = Array.from({ length: 5000 }, () => mkdtempSync(join(runtimeRoot, 'sytui-node-worker-31337-')));",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "const remaining = directories.filter((directory) => existsSync(directory)).length;",
        "for (const directory of directories) rmSync(directory, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ remaining }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        const value = parseBoundedScavengingResult(result.stdout);
        expect(value.remaining).toBeGreaterThan(0);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reaches an orphaned runtime beyond the legacy directory-entry cutoff",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-deep-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
        "for (let index = 0; index < 5_000; index += 1) writeFileSync(join(runtimeRoot, 'noise-' + String(index)), 'x');",
        "const orphan = mkdtempSync(join(runtimeRoot, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "process.stdout.write(JSON.stringify({ orphan: existsSync(orphan), live: true, foreign: true }));",
      ].join("\n");
      try {
        const result = await runScavengerUntilRemoved(source, probeEnvironment);
        expect(result.stdout).toBe(JSON.stringify({ orphan: false, live: true, foreign: true }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(process.platform === "win32")(
    "recovers a deleted, replaced, corrupted, and reordered anchor across bounded scans",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-anchor-recovery-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
        SYTUI_SCAVENGE_REMOVE: "0",
      };
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, readdirSync, rmSync } from "node:fs";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const { scavengePrivateRuntimeDirectories } = await import(${JSON.stringify(scavengeUrl)});`,
        "const remove = process.env.SYTUI_SCAVENGE_REMOVE === '1';",
        "scavengePrivateRuntimeDirectories((directory) => { if (remove) rmSync(directory, { recursive: true, force: true }); }, (directory) => { if (remove) rmSync(directory, { recursive: true, force: true }); });",
        "const remaining = readdirSync(root).filter((name) => /^sytui-node-worker-\\d+-[A-Za-z0-9]+$/u.test(name)).length;",
        "process.stdout.write(JSON.stringify({ remaining, cursor: existsSync(`${root}/.sytui-scavenge-cursor`) }));",
      ].join("\n");
      try {
        const directories = createPartitionedRuntimeDirectories(
          runtimeRoot,
          1,
          SCAVENGE_MAX_ENTRIES,
        );
        const initial = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(initial.status).toBe(0);
        expect(initial.stderr).toBe("");
        const initialState = parseBoundedScavengingResult(initial.stdout);
        expect(initialState.remaining).toBe(directories.length);
        const cursor = readFileSync(join(runtimeRoot, ".sytui-scavenge-cursor"), "utf8");
        const anchorName =
          /^sytui-scavenge-cursor-v3\npartition=\d+\nname=([A-Za-z0-9._-]+)\n/u.exec(cursor)?.[1];
        expect(anchorName).toBeDefined();
        const anchor = join(runtimeRoot, String(anchorName));
        rmSync(anchor, { recursive: true, force: true });
        mkdirSync(anchor, 0o700);
        createPartitionedRuntimeDirectories(runtimeRoot, 1, 0, 2);

        const replaced = await runConcurrentWorkerProbe(source, {
          ...probeEnvironment,
          SYTUI_SCAVENGE_REMOVE: "1",
        });
        expect(replaced.status).toBe(0);
        expect(replaced.stderr).toBe("");
        expect(parseBoundedScavengingResult(replaced.stdout).remaining).toBe(
          directories.length + 1,
        );

        writeFileSync(join(runtimeRoot, ".sytui-scavenge-cursor"), "corrupted\n");
        const launch = async (): Promise<number> => {
          const result = await runConcurrentWorkerProbe(source, {
            ...probeEnvironment,
            SYTUI_SCAVENGE_REMOVE: "1",
          });
          expect(result.status).toBe(0);
          expect(result.stderr).toBe("");
          return parseBoundedScavengingResult(result.stdout).remaining;
        };
        const firstRecovery = await launch();
        let remaining = firstRecovery;
        expect(remaining).toBeLessThan(directories.length + 1);
        remaining = await runScavengerLaunchesUntilEmpty(
          remaining,
          PRIVATE_RUNTIME_CURSOR_PARTITIONS - 1,
          launch,
        );
        expect(remaining).toBe(0);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(!supportedNodeWorkerRuntime)(
    "keeps SIGTERM host-controlled and exposes explicit runtime cleanup",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync } from "node:fs";',
        "let applicationSignalCalls = 0; const applicationSignalListener = () => { applicationSignalCalls += 1; }; process.on('SIGTERM', applicationSignalListener);",
        'const signalListenersBefore = process.listenerCount("SIGTERM");',
        `const { cleanupPrivateRuntime, createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const signalListenersAfterImport = process.listenerCount('SIGTERM');",
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "const signalListenersAfterUse = process.listenerCount('SIGTERM');",
        "const emitted = process.emit('SIGTERM');",
        "const remainsAfterSignal = existsSync(lease.directory);",
        "cleanupPrivateRuntime();",
        "const removedAfterCleanup = !existsSync(lease.directory);",
        "cleanupPrivateRuntime();",
        "const remainsAfterRepeatedCleanup = existsSync(lease.directory);",
        "process.removeListener('SIGTERM', applicationSignalListener);",
        "process.stdout.write(JSON.stringify({ signalListenersBefore, signalListenersAfterImport, signalListenersAfterUse, applicationSignalCalls, emitted, remainsAfterSignal, removedAfterCleanup, remainsAfterRepeatedCleanup }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          signalListenersBefore: 1,
          signalListenersAfterImport: 1,
          signalListenersAfterUse: 1,
          applicationSignalCalls: 1,
          emitted: true,
          remainsAfterSignal: true,
          removedAfterCleanup: true,
          remainsAfterRepeatedCleanup: false,
        }),
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "releases a host-owned runtime during natural process shutdown",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-before-exit-runtime-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync } from "node:fs";',
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "process.once('beforeExit', () => process.stdout.write(JSON.stringify({ beforeExitRemoved: !existsSync(lease.directory) }))); process.once('exit', () => process.stdout.write(JSON.stringify({ exitRemoved: !existsSync(lease.directory) })));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe('{"beforeExitRemoved":false}{"exitRemoved":true}');
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "rotates shutdown cleanup when an earlier runtime exceeds its budget",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-before-exit-fair-runtime-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, readdirSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const first = createPrivateRuntimeLease();",
        "const second = createPrivateRuntimeLease();",
        "if (first === null || second === null) process.exit(71);",
        `for (let index = 0; index < ${String(PRIVATE_RUNTIME_CLEANUP_MAX_WORK * 2)}; index += 1) writeFileSync(first.directory + '/entry-' + String(index), 'x');`,
        "process.once('exit', () => {",
        "  const names = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '');",
        "  const quarantines = names.filter((name) => name.startsWith('sytui-node-worker-quarantine-')).length;",
        "  process.stdout.write(JSON.stringify({ first: existsSync(first.directory), second: existsSync(second.directory), quarantines }));",
        "});",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ first: false, second: true, quarantines: 1 }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "defers private runtime scavenging and runs it once across concurrent initialization",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-lazy-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { createRequire } from "node:module";',
        "const require = createRequire(import.meta.url);",
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
        "const makeOrphan = () => { const directory = fs.mkdtempSync(path.join(runtimeRoot, 'sytui-node-worker-2000000000-')); fs.writeFileSync(path.join(directory, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=orphan\\n'); fs.chmodSync(path.join(directory, '.sytui-owner'), 0o600); return directory; };",
        "const first = makeOrphan();",
        "const processPid = process.pid; let processPidReads = 0; Object.defineProperty(process, 'pid', { configurable: true, get: () => { processPidReads += 1; return processPid; } });",
        "const signalListenersBefore = process.listenerCount('SIGTERM');",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const untouchedAfterImport = fs.existsSync(first);",
        "const signalListenersAfterImport = process.listenerCount('SIGTERM');",
        "const processPidReadsAfterImport = processPidReads;",
        "await Promise.all(Array.from({ length: 16 }, async () => initializePrivateRuntime()));",
        "const removedAfterFirstUse = !fs.existsSync(first);",
        "const processPidReadsAfterFirstUse = processPidReads;",
        "const second = makeOrphan();",
        "await Promise.all(Array.from({ length: 16 }, async () => initializePrivateRuntime()));",
        "const preservedAfterRepeatedUse = fs.existsSync(second);",
        "const processPidReadsAfterRepeatedUse = processPidReads;",
        "fs.rmSync(first, { recursive: true, force: true });",
        "fs.rmSync(second, { recursive: true, force: true });",
        "Object.defineProperty(process, 'pid', { configurable: true, value: processPid, writable: false });",
        "process.stdout.write(JSON.stringify({ untouchedAfterImport, signalListenersBefore, signalListenersAfterImport, processPidReadsAfterImport, processPidReadsAfterFirstUse, processPidReadsAfterRepeatedUse, removedAfterFirstUse, preservedAfterRepeatedUse }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        const snapshot = parseLazyScavengingSnapshot(result.stdout);
        expect(snapshot).toMatchObject({
          untouchedAfterImport: true,
          signalListenersBefore: 0,
          signalListenersAfterImport: 0,
          processPidReadsAfterImport: 0,
          removedAfterFirstUse: true,
          preservedAfterRepeatedUse: true,
        });
        expect(snapshot.processPidReadsAfterFirstUse).toBeGreaterThan(0);
        expect(snapshot.processPidReadsAfterRepeatedUse).toBe(
          snapshot.processPidReadsAfterFirstUse,
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "retains Darwin start-token hashing after post-import hash primordial poisoning",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-darwin-hash-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { createHash } from "node:crypto";',
        'import { readFileSync, rmSync } from "node:fs";',
        "const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');",
        "if (platformDescriptor === undefined) process.exit(71);",
        "Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'darwin' });",
        "const hashPrototype = Object.getPrototypeOf(createHash('sha256'));",
        "const updateDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, 'update');",
        "const digestDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, 'digest');",
        `const { createPrivateRuntimeLease, initializePrivateRuntime, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "if (updateDescriptor === undefined || digestDescriptor === undefined) process.exit(72);",
        "Object.defineProperty(hashPrototype, 'update', { ...updateDescriptor, value() { throw new Error('tampered hash update was called'); } });",
        "Object.defineProperty(hashPrototype, 'digest', { ...digestDescriptor, value() { throw new Error('tampered hash digest was called'); } });",
        "initializePrivateRuntime();",
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(73);",
        "const owner = readFileSync(`${lease.directory}/.sytui-owner`, 'utf8');",
        "const token = /^sytui-node-worker-owner-v1\\npid=\\d+\\nstart=([a-f0-9]{64})\\n$/u.exec(owner)?.[1] ?? null;",
        "releasePrivateRuntimeLease(lease);",
        "Object.defineProperty(hashPrototype, 'update', updateDescriptor);",
        "Object.defineProperty(hashPrototype, 'digest', digestDescriptor);",
        "Object.defineProperty(process, 'platform', platformDescriptor);",
        "rmSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '', { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ token }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toMatch(/^\{"token":"[a-f0-9]{64}"\}$/u);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "resets failed private runtime initialization before a safe retry",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-init-retry-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { readFileSync, rmSync } from "node:fs";',
        "const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');",
        "const pidDescriptor = Object.getOwnPropertyDescriptor(process, 'pid');",
        "if (platformDescriptor === undefined || pidDescriptor === undefined || typeof pidDescriptor.value !== 'number') process.exit(71);",
        "Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'darwin' });",
        `const { createPrivateRuntimeLease, initializePrivateRuntime, releasePrivateRuntimeLease } = await import(${JSON.stringify(`${privateRuntimeUrl}?retry=1`)});`,
        "let pidReads = 0;",
        "Object.defineProperty(process, 'pid', { configurable: true, enumerable: pidDescriptor.enumerable, get() { pidReads += 1; if (pidReads === 1) throw new Error('injected process identity failure'); return pidDescriptor.value; } });",
        "let firstFailed = false;",
        "try { initializePrivateRuntime(); } catch { firstFailed = true; }",
        "Object.defineProperty(process, 'pid', pidDescriptor);",
        "initializePrivateRuntime();",
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(72);",
        "const owner = readFileSync(`${lease.directory}/.sytui-owner`, 'utf8');",
        "const token = /^sytui-node-worker-owner-v1\\npid=\\d+\\nstart=([a-f0-9]{64})\\n$/u.exec(owner)?.[1] ?? null;",
        "releasePrivateRuntimeLease(lease);",
        "Object.defineProperty(process, 'platform', platformDescriptor);",
        "rmSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '', { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ firstFailed, token }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toMatch(/^\{"firstFailed":true,"token":"[a-f0-9]{64}"\}$/u);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reclaims an orphaned runtime without deleting a live or foreign path",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-orphan-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const orphanSource = [
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "process.stdout.write(`${lease.directory}\\n`);",
        "setInterval(() => undefined, 1_000);",
      ].join("\n");
      const orphan = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", orphanSource],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...probeEnvironment, NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const live = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", orphanSource],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...probeEnvironment, NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      try {
        const orphanDirectory = await readProbePath(orphan, "orphan probe");
        const liveDirectory = await readProbePath(live, "live probe");
        expect(existsSync(orphanDirectory)).toBe(true);
        expect(existsSync(liveDirectory)).toBe(true);
        orphan.kill("SIGKILL");
        await terminateProbe(orphan);

        const foreignDirectory = mkdtempSync(join(runtimeRoot, "sytui-node-worker-foreign-"));
        try {
          const scavengerSource = [
            'import { existsSync } from "node:fs";',
            `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
            "initializePrivateRuntime();",
            `process.stdout.write(JSON.stringify({ orphan: existsSync(${JSON.stringify(orphanDirectory)}), live: existsSync(${JSON.stringify(liveDirectory)}), foreign: existsSync(${JSON.stringify(foreignDirectory)}) }));`,
          ].join("\n");
          const result = await runScavengerUntilRemoved(scavengerSource, probeEnvironment);
          expect(result.stdout).toBe(JSON.stringify({ orphan: false, live: true, foreign: true }));
        } finally {
          rmSync(foreignDirectory, { recursive: true, force: true });
        }
      } finally {
        await terminateProbe(orphan);
        await terminateProbe(live);
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(process.platform === "win32")(
    "reclaims an ownerless finalization quarantine only after its owner exits",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-quarantine-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerless = mkdtempSync(join(root, 'sytui-node-worker-quarantine-2000000000-dead-'));",
        "const nonEmpty = mkdtempSync(join(root, 'sytui-node-worker-quarantine-2000000000-dead-'));",
        "writeFileSync(join(nonEmpty, 'unexpected'), 'preserve');",
        "const reused = mkdtempSync(join(root, `sytui-node-worker-quarantine-${String(process.pid)}-reused-`));",
        "const reusedNonEmpty = mkdtempSync(join(root, `sytui-node-worker-quarantine-${String(process.pid)}-reused-`));",
        "writeFileSync(join(reusedNonEmpty, 'unexpected'), 'preserve');",
        "const legacy = join(root, `sytui-node-worker-quarantine-${String(process.pid)}-legacy`);",
        "mkdirSync(legacy);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "const result = { ownerless: existsSync(ownerless), nonEmpty: existsSync(nonEmpty), reused: existsSync(reused), reusedNonEmpty: existsSync(reusedNonEmpty), legacy: existsSync(legacy) };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            ownerless: false,
            nonEmpty: true,
            reused: false,
            reusedNonEmpty: true,
            legacy: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reclaims an oversized orphaned runtime across startup scavengers",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-oversized-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const orphanSource = [
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        'import { writeFileSync } from "node:fs";',
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        `for (let index = 0; index < ${String(OVERSIZED_RUNTIME_ENTRY_COUNT)}; index += 1) writeFileSync(lease.directory + '/entry-' + String(index), 'x');`,
        "process.stdout.write(lease.directory);",
        "setInterval(() => undefined, 1_000);",
      ].join("\n");
      const orphan = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", orphanSource],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...probeEnvironment, NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let orphanDirectory: string | null = null;
      let laterDirectory: string | null = null;
      let later: ReturnType<typeof spawn> | null = null;
      try {
        orphanDirectory = await new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("oversized orphan probe timed out")),
            30_000,
          );
          orphan.stdout?.setEncoding("utf8");
          orphan.stdout?.once("data", (chunk: string) => {
            clearTimeout(timeout);
            resolve(chunk.trim());
          });
          orphan.once("error", (cause) => {
            clearTimeout(timeout);
            reject(cause);
          });
        });
        const ownerPid = requirePrivateRuntimeOwnerPid(orphanDirectory);
        const quarantinePrefix = `sytui-node-worker-quarantine-${ownerPid}-`;
        orphan.kill("SIGKILL");
        await terminateProbe(orphan);

        const laterSource = [
          `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
          "const lease = createPrivateRuntimeLease();",
          "if (lease === null) process.exit(71);",
          "process.stdout.write(lease.directory);",
          "setInterval(() => undefined, 1_000);",
        ].join("\n");
        later = spawn(
          process.execPath,
          ["--import", "tsx", "--input-type=module", "-e", laterSource],
          {
            cwd: fileURLToPath(new URL("../../..", import.meta.url)),
            env: { ...probeEnvironment, NODE_OPTIONS: "" },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        laterDirectory = await new Promise<string>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("later orphan probe timed out")),
            30_000,
          );
          later?.stdout?.setEncoding("utf8");
          later?.stdout?.once("data", (chunk: string) => {
            clearTimeout(timeout);
            resolve(chunk.trim());
          });
          later?.once("error", (cause) => {
            clearTimeout(timeout);
            reject(cause);
          });
        });
        later.kill("SIGKILL");
        await terminateProbe(later);

        const firstSource = [
          'import { existsSync, readdirSync } from "node:fs";',
          'import { join } from "node:path";',
          `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
          "initializePrivateRuntime();",
          `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
          `const names = readdirSync(runtimeRoot); const quarantineName = names.find((name) => name.startsWith(${JSON.stringify(quarantinePrefix)}));`,
          "const payloadPath = quarantineName === undefined ? null : join(runtimeRoot, quarantineName, 'payload');",
          "const payload = payloadPath === null || !existsSync(payloadPath) ? null : readdirSync(payloadPath).length;",
          `process.stdout.write(JSON.stringify({ source: existsSync(${JSON.stringify(orphanDirectory)}), quarantine: quarantineName !== undefined, payload, later: existsSync(${JSON.stringify(laterDirectory)}) }));`,
        ].join("\n");
        const firstSnapshot = await runOversizedScavenger(firstSource, probeEnvironment);

        const reclaim = await reclaimAcrossStartupScavengers(
          firstSource,
          firstSnapshot,
          probeEnvironment,
        );
        expect(reclaim.reclaimed).toBe(true);
        expect(reclaim.laterRemovedWithPayloadRemaining).toBe(true);
        expect((await runOversizedScavenger(firstSource, probeEnvironment)).later).toBe(false);
      } finally {
        await terminateProbe(orphan);
        await terminateOptionalProbe(later);
        cleanupOversizedOrphan(orphanDirectory, runtimeRoot);
        cleanupOversizedOrphan(laterDirectory, runtimeRoot);
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(process.platform === "win32")(
    "fairly recovers post-move budget cutoffs across isolated host launches",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-fair-scavenger-"));
      const tempRoot = mkdtempSync(join(tmpdir(), "sytui-fair-scavenger-tsx-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: tempRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import { readFileSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        "const leases = [createPrivateRuntimeLease(), createPrivateRuntimeLease(), createPrivateRuntimeLease()];",
        "if (leases.some((lease) => lease === null)) process.exit(71);",
        "const snapshots = [];",
        "for (const lease of leases) {",
        "  if (lease === null) process.exit(71);",
        `  for (let index = 0; index < ${String(PRIVATE_RUNTIME_SCAVENGE_MAX_WORK)}; index += 1) writeFileSync(lease.directory + '/entry-' + String(index), 'x');`,
        "  const ownerBytes = readFileSync(lease.directory + '/.sytui-owner');",
        "  const result = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(20, 60_000), null, ownerBytes);",
        "  if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);",
        "  snapshots.push({ moved: result.quarantine?.payloadMoved ?? false, removed: result.removed, quarantine: result.quarantine !== null });",
        "}",
        "process.stdout.write(JSON.stringify(snapshots));",
        "setInterval(() => undefined, 1_000);",
      ].join("\n");
      const host = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", source],
        {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...probeEnvironment, NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      try {
        const forced = parseForcedCleanupSnapshots(
          await readProbePath(host, "forced cleanup probe"),
        );
        expect(forced).toHaveLength(3);
        expect(forced).toEqual([
          { moved: true, removed: false, quarantine: true },
          { moved: true, removed: false, quarantine: true },
          { moved: true, removed: false, quarantine: true },
        ]);
        await terminateProbe(host);

        const initialEntries = readdirSync(runtimeRoot).filter((name) =>
          name.startsWith("sytui-node-worker-quarantine-"),
        ).length;
        expect(initialEntries).toBe(3);
        let maximumEntries = initialEntries;
        let remaining = initialEntries;
        const scannerSource = [
          'import { readdirSync } from "node:fs";',
          `const root = ${JSON.stringify(runtimeRoot)};`,
          `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
          "initializePrivateRuntime();",
          "const names = readdirSync(root);",
          "const runtimeEntries = names.filter((name) => name.startsWith('sytui-node-worker-')).length;",
          "const remainingEntries = names.filter((name) => name.startsWith('sytui-node-worker-quarantine-')).length;",
          "process.stdout.write(JSON.stringify({ rootEntries: names.length, runtimeEntries, remainingEntries }));",
        ].join("\n");
        const maximumAttempts = Math.max(48, initialEntries * 16);
        const snapshots = await runFairScavengerLaunches(
          scannerSource,
          probeEnvironment,
          initialEntries,
          maximumAttempts,
        );
        for (const snapshot of snapshots) {
          expect(snapshot.rootEntries).toBeLessThanOrEqual(initialEntries + 1);
          maximumEntries = Math.max(maximumEntries, snapshot.runtimeEntries);
          expect(snapshot.remainingEntries).toBeLessThanOrEqual(remaining);
          remaining = snapshot.remainingEntries;
        }
        expect(remaining).toBe(0);
        expect(maximumEntries).toBeLessThanOrEqual(initialEntries);
        expect(snapshots.at(-1)?.rootEntries).toBe(0);
        expect(readdirSync(runtimeRoot)).toEqual([]);
      } finally {
        await terminateProbe(host);
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(tempRoot, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(process.platform === "win32")(
    "reconstructs and removes a symlink left in quarantine by an interrupted restart",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-quarantine-scavenger-"));
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        "const ownerPid = 2_000_000_000;",
        `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
        "const quarantine = mkdtempSync(join(runtimeRoot, `sytui-node-worker-quarantine-${String(ownerPid)}-`));",
        "const target = mkdtempSync(join(runtimeRoot, `sytui-runtime-symlink-target-${String(process.pid)}-`));",
        "writeFileSync(`${target}/marker`, 'preserved');",
        "writeFileSync(`${quarantine}/.sytui-owner`, `sytui-node-worker-owner-v1\\npid=${String(ownerPid)}\\nstart=interrupted\\n`);",
        "chmodSync(`${quarantine}/.sytui-owner`, 0o600);",
        "mkdirSync(`${quarantine}/.sytui-trash`, 0o700);",
        "const trashStats = lstatSync(`${quarantine}/.sytui-trash`);",
        "writeFileSync(`${quarantine}/.sytui-trash-receipt`, `sytui-node-worker-trash-v1\\nstate=present\\ndirectory-dev=${String(trashStats.dev)}\\ndirectory-ino=${String(trashStats.ino)}\\n`);",
        "chmodSync(`${quarantine}/.sytui-trash-receipt`, 0o600);",
        "symlinkSync(target, `${quarantine}/.sytui-trash/entry-0`);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "initializePrivateRuntime();",
        "const recovered = !existsSync(quarantine);",
        "const targetPreserved = existsSync(`${target}/marker`);",
        "rmSync(quarantine, { recursive: true, force: true });",
        "rmSync(target, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ recovered, targetPreserved }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ recovered: true, targetPreserved: true }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it("builds a syntactically valid restricted Linux mount view", () => {
    const command = linuxMountIsolationCommand("printf contained");
    const syntax = spawnSync("/bin/sh", ["-n", "-c", command], {
      encoding: "utf8",
    });

    expect(syntax.error).toBeUndefined();
    expect(syntax.status).toBe(0);
    expect(command).toContain("mount --make-rprivate /");
    expect(command).toContain("-t tmpfs");
    expect(command).toContain("mount --bind");
    expect(command).toContain("mount -o remount,bind,ro");
    expect(command).toContain("mount -t proc");
    expect(command).toContain("/dev/fd");
    expect(command).toContain("pivot_root");
    expect(command).toContain("umount /.oldroot");
    expect(command).toContain("trap cleanup 0");
    expect(command).toContain('/usr/bin/umount -R "$root"');
    expect(command).not.toContain("/etc /home /root /run /tmp /var /mnt /media /srv");
  });

  it("never advertises broad Darwin sandbox grants", () => {
    const profile = darwinSandboxProfile(DARWIN_PROFILE_NODE_FIXTURE, [
      DARWIN_PROFILE_RUNTIME_LIBRARY_FIXTURE,
    ]);
    expect(profile).not.toMatch(/\(allow file-read\*\)/u);
    expect(profile).toContain("(allow file-read* (literal");
    expect(profile).not.toContain("(allow mach-lookup)");
    const fileReadRuleEnd = profile.indexOf("(allow file-read-metadata");
    expect(fileReadRuleEnd).toBeGreaterThan(0);
    expect(profile.slice(0, fileReadRuleEnd)).not.toContain("(regex");
    expect(profile).not.toContain("(subpath");
    expect(profile.slice(fileReadRuleEnd)).toContain("(regex");
    expect(profile).toContain('(literal "/bin/sh")');
    expect(profile).toMatch(/\(allow file-read\* .*\(literal "\/"\)/u);
  });

  it("omits runtime metadata regex rules when no Darwin libraries are discovered", () => {
    const profile = darwinSandboxProfile(DARWIN_PROFILE_NODE_FIXTURE, []);

    expect(profile).not.toContain("(regex");
  });

  it("allows the Apple shell dispatcher target without unrelated executables", () => {
    const profile = darwinSandboxProfile(DARWIN_PROFILE_NODE_FIXTURE, []);
    const processExecRuleStart = profile.indexOf("(allow process-exec ");
    expect(processExecRuleStart).toBeGreaterThanOrEqual(0);
    const processExecRule = profile.slice(processExecRuleStart);
    expect(processExecRule).toContain('(literal "/bin/sh")');
    expect(processExecRule).toContain('(literal "/bin/bash")');
    expect(processExecRule).not.toContain('(literal "/bin/zsh")');
    expect(processExecRule).not.toContain('(literal "/usr/bin/env")');
  });

  it("pins Darwin probes and runners to a readable null OpenSSL configuration", () => {
    expect(darwinProcessEnvironment()).toEqual({
      NODE_NO_WARNINGS: "1",
      OPENSSL_CONF: "/dev/null",
      PATH: "/usr/bin:/bin",
    });
  });

  it.skipIf(!darwinBoundaryTestEnabled)(
    "actually launches the production shell from a supported Darwin boundary",
    () => {
      const boundary = requireDarwinBoundary(darwinAvailability);
      const result = spawnSync(
        boundary.executable,
        ["-p", boundary.profile, "/bin/sh", "-c", "printf contained"],
        {
          cwd: "/",
          encoding: "utf8",
          timeout: 5_000,
          maxBuffer: 1_024,
          env: darwinProcessEnvironment(),
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("contained");
    },
  );

  it.skipIf(!darwinBoundaryTestEnabled)(
    "keeps filesystem authority denied after the Darwin shell launches",
    () => {
      const boundary = requireDarwinBoundary(darwinAvailability);
      const permissionArguments = requireNodePermissionArguments();
      const source = [
        "const fs = require('node:fs');",
        "try { fs.readFileSync('/etc/hosts', 'utf8'); process.exitCode = 71; }",
        "catch (error) {",
        "  if (!['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(error.code)) process.exitCode = 71;",
        "  else process.stdout.write('contained');",
        "}",
      ].join(" ");
      const result = spawnSync(
        boundary.executable,
        [
          "-p",
          boundary.profile,
          "/bin/sh",
          "-c",
          'ulimit -s "$1" || exit 125; shift; exec "$@"',
          "sytui-authority-probe",
          "1024",
          boundary.nodeExecutable,
          ...permissionArguments,
          "-e",
          source,
        ],
        {
          cwd: "/",
          encoding: "utf8",
          timeout: 5_000,
          maxBuffer: 1_024,
          env: darwinProcessEnvironment(),
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("contained");
    },
  );

  it.skipIf(!processBoundaryTestEnabled)(
    "runs and terminates an artifact through the production process runner",
    async () => {
      const artifact = Buffer.from(
        [
          "export default function createComponentRunner() {",
          "  return {",
          '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
          '    turn: async () => ({ kind: "trap", trapCode: "unused" }),',
          "    stop: async () => undefined,",
          "    forceDispose: () => undefined,",
          "  };",
          "}",
        ].join("\n"),
      ).toString("base64");
      const budget: ComponentRunnerBudget = {
        memoryBytes: 64 * 1_048_576,
        stackBytes: 1 * 1_048_576,
        executionMicros: 1_000,
        hostCallMicros: 500,
        messageBytes: 4_096,
        sceneNodes: 8,
        sceneDepth: 8,
        pendingTasks: 2,
        eventsPerSecond: 8,
        outputBytes: 100_000,
      };
      const startRequest: ComponentRunnerStartRequest = {
        worldRevision: COMPONENT_WORLD_REVISION,
        packageId: "example.component",
        installationId: "install.test",
        instanceId: "instance.test",
        generation: "1",
        imports: [],
        capabilities: [],
        capabilityScopes: [],
        budget,
      };
      const runner = new ProcessComponentRunner(artifact, {
        allowedImports: [],
        memoryBytes: budget.memoryBytes,
        stackBytes: budget.stackBytes,
        messageBytes: budget.messageBytes,
        outputBytes: budget.outputBytes,
      });
      await expect(runner.start(startRequest)).resolves.toEqual({
        kind: "ready",
        memoryBytes: 1,
        imports: [],
      });
      const closeRequest = {
        instanceId: "instance.test",
        generation: "1",
        reason: "close",
      } as const;
      await expect(runner.forceDispose(closeRequest)).resolves.toBeUndefined();
      await expect(runner.stop(closeRequest)).resolves.toBeUndefined();
    },
  );

  it.skipIf(!processBoundaryTestEnabled)(
    "reclaims a forced process before starting its replacement",
    async () => {
      const hangingArtifact = Buffer.from(
        [
          "export default function createComponentRunner() {",
          "  return {",
          "    start: () => new Promise(() => undefined),",
          '    turn: async () => ({ kind: "trap", trapCode: "unused" }),',
          "    stop: async () => undefined,",
          "    forceDispose: () => undefined,",
          "  };",
          "}",
        ].join("\n"),
      ).toString("base64");
      const replacementArtifact = Buffer.from(
        [
          "export default function createComponentRunner() {",
          "  return {",
          '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
          '    turn: async () => ({ kind: "trap", trapCode: "unused" }),',
          "    stop: async () => undefined,",
          "    forceDispose: () => undefined,",
          "  };",
          "}",
        ].join("\n"),
      ).toString("base64");
      const budget: ComponentRunnerBudget = {
        memoryBytes: 64 * 1_048_576,
        stackBytes: 1 * 1_048_576,
        executionMicros: 1_000,
        hostCallMicros: 500,
        messageBytes: 4_096,
        sceneNodes: 8,
        sceneDepth: 8,
        pendingTasks: 2,
        eventsPerSecond: 8,
        outputBytes: 100_000,
      };
      const startRequest: ComponentRunnerStartRequest = {
        worldRevision: COMPONENT_WORLD_REVISION,
        packageId: "example.component",
        installationId: "install.test",
        instanceId: "instance.test",
        generation: "1",
        imports: [],
        capabilities: [],
        capabilityScopes: [],
        budget,
      };
      const options = {
        allowedImports: [],
        memoryBytes: budget.memoryBytes,
        stackBytes: budget.stackBytes,
        messageBytes: budget.messageBytes,
        outputBytes: budget.outputBytes,
      };
      for (let attempt = 0; attempt < 64; attempt += 1) {
        const forced = new ProcessComponentRunner(hangingArtifact, options);
        const pendingStart = forced.start(startRequest);
        void pendingStart.catch(() => undefined);
        await forced.forceDispose({
          instanceId: "instance.test",
          generation: "1",
          reason: "failure",
        });
        await pendingStart.catch(() => undefined);

        const replacement = new ProcessComponentRunner(replacementArtifact, options);
        try {
          await expect(replacement.start(startRequest)).resolves.toMatchObject({
            kind: "ready",
            memoryBytes: 1,
            imports: [],
          });
        } finally {
          await replacement.forceDispose({
            instanceId: "instance.test",
            generation: "1",
            reason: "close",
          });
        }
      }
    },
    30_000,
  );

  it("bounds close observation when a child never emits close", async () => {
    await expect(observeProcessClose(new Promise<void>(() => undefined), 10)).resolves.toBe(false);
  });

  it("accepts a close observed before the deadline", async () => {
    await expect(observeProcessClose(Promise.resolve(), 100)).resolves.toBe(true);
  });

  it.skipIf(!linuxBoundaryAvailable)(
    "executes the isolated root view when the verified boundary is available",
    () => {
      const boundary = requireLinuxBoundary(linuxAvailability);
      const result = spawnSync(
        boundary.executable,
        [
          "--user",
          "--map-root-user",
          "--mount",
          "--pid",
          "--fork",
          "--net",
          "--ipc",
          "--cgroup",
          "--kill-child",
          "--",
          "/bin/sh",
          "-c",
          linuxMountIsolationCommand(
            "test ! -e /etc/hosts && test ! -e /sys/fs/cgroup && printf contained",
            linuxRuntimePaths(boundary.nodeExecutable),
          ),
        ],
        { encoding: "utf8", timeout: 5_000, maxBuffer: 1_024 },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("contained");
    },
  );

  it.skipIf(!linuxBoundaryAvailable)(
    "rejects writes through read-only runtime binds and removes the outer mountpoint",
    () => {
      const boundary = requireLinuxBoundary(linuxAvailability);
      const fixtureDirectory = mkdtempSync(`${tmpdir()}/sytui-process-boundary-test-`);
      const fixturePath = `${fixtureDirectory}/runtime`;
      writeFileSync(fixturePath, "seed", "utf8");
      const rootPath = createLinuxComponentRoot();
      try {
        const command = linuxMountIsolationCommand(
          `if printf mutated >> '${fixturePath}'; then exit 71; fi; printf contained`,
          [...linuxRuntimePaths(boundary.nodeExecutable), fixturePath],
          rootPath,
        );
        const result = spawnSync(
          boundary.executable,
          [
            "--user",
            "--map-root-user",
            "--mount",
            "--pid",
            "--fork",
            "--net",
            "--ipc",
            "--cgroup",
            "--kill-child",
            "--",
            "/bin/sh",
            "-c",
            command,
          ],
          { cwd: "/", encoding: "utf8", timeout: 5_000, maxBuffer: 1_024 },
        );
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stdout).toBe("contained");
        expect(readFileSync(fixturePath, "utf8")).toBe("seed");
      } finally {
        cleanupLinuxComponentRoot(rootPath);
        rmSync(fixtureDirectory, { recursive: true, force: true });
      }
      expect(existsSync(rootPath)).toBe(false);
    },
  );

  it.skipIf(!linuxBoundaryAvailable)(
    "accounts descendants and kills the entire cgroup before releasing it",
    async () => {
      const boundary = requireLinuxBoundary(linuxAvailability);
      const cgroup = createLinuxProcessCgroup(boundary, 64 * 1_048_576);
      const child = spawn("/bin/sh", ["-c", "sleep 30"], { stdio: "ignore" });
      try {
        const pid = requireChildPid(child.pid);
        assignLinuxProcessCgroup(cgroup.path, pid);
        verifyLinuxProcessCgroupMembership(cgroup.path, pid);
        const closed = new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code));
        });
        cgroup.release();
        expect(await closed).toBeNull();
        cgroup.release();
      } finally {
        killIfRunning(child);
        cgroup.release();
      }
    },
  );
});
