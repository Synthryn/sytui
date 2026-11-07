import { privateRuntimeTestEnvironment } from "./support/private-runtime-environment.ts";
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
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";
import { configuredWorkerBudget } from "../../../scripts/vitest-worker-budget.mjs";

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
import {
  partitionForName,
  PRIVATE_RUNTIME_CURSOR_PARTITIONS,
} from "../src/private-runtime-scavenge-cursor.ts";
import {
  createPartitionedRuntimeDirectories,
  FREEZE_CLEANUP_CLOCK_SOURCE,
  runScavengerLaunchesUntilEmpty,
  writeScavengerCursorAtPartition,
} from "./support/private-runtime-scavenge.ts";
import {
  reclaimOversizedQuarantine,
  recoverFairScavengerPartitions,
  requireScavengerQuarantineName,
  runOversizedScavenger,
  resolvePreservedOwnerBackupStages,
  scavengerPayloadCount,
} from "./support/scavenger-probes.ts";
import {
  COLD_START_TEST_TIMEOUT_MS,
  describeChildResult,
  registerTestOwnedProbe,
  runConcurrentWorkerProbe,
  runConcurrentWorkerProbes,
  terminateProbe,
  type ChildResult,
} from "./support/process-probe.ts";
import {
  cleanupOversizedOrphan,
  cleanupTestOwnedResources,
  createTestOwnedProbeEnvironment,
  createTestOwnedRoot,
  readProbePath,
  privateRuntimeProbeSource,
  requirePrivateRuntimeOwnerPid,
  runWithTestOwnedDeadline,
} from "./support/process-boundary-fixtures.ts";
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

const initializationRetryPattern =
  process.platform === "darwin"
    ? /^\{"firstFailed":true,"token":"[a-f0-9]{64}"\}$/u
    : /^\{"firstFailed":true,"token":"[0-9]+"\}$/u;

const linuxAvailability = process.platform === "linux" ? processBoundaryAvailability() : null;
const linuxBoundaryAvailable =
  linuxAvailability?.ok === true && linuxAvailability.boundary.kind === "linux-isolated-process";
const darwinAvailability = process.platform === "darwin" ? processBoundaryAvailability() : null;
const darwinBoundaryAvailable =
  darwinAvailability?.ok === true && darwinAvailability.boundary.kind === "darwin-sandbox";
const supportedDarwinRuntime =
  process.platform === "darwin" &&
  (typeof process.versions.bun === "string" || supportsCanonicalNodeVersion(process.versions.node));
const supportedNodeWorkerRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  supportsCanonicalNodeVersion(process.versions.node);
const OVERSIZED_RUNTIME_ENTRY_COUNT = Math.floor((PRIVATE_RUNTIME_SCAVENGE_MAX_WORK * 3) / 4);
const processBoundaryAvailable =
  (linuxAvailability?.ok === true || darwinAvailability?.ok === true) &&
  process.platform !== "win32";
const processBoundaryTestEnabled = processBoundaryAvailable || supportedDarwinRuntime;
const darwinBoundaryTestEnabled = darwinBoundaryAvailable || supportedDarwinRuntime;
const DARWIN_PROFILE_NODE_FIXTURE = "/test/runtime/node";
const DARWIN_PROFILE_RUNTIME_LIBRARY_FIXTURE = "/usr/lib/libSystem.B.dylib";
const SCAVENGER_TEST_DEADLINE_MS = 60_000;
const SCAVENGER_VITEST_TIMEOUT_MS = 80_000;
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

async function waitForForkedChild(pid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  const childrenPath = `/proc/${String(pid)}/task/${String(pid)}/children`;
  while (readFileSync(childrenPath, "utf8").trim() === "") {
    if (Date.now() > deadline) throw new Error("test process never forked its descendant");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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

interface BoundedScavengingResult {
  readonly remaining: number;
}

interface BoundedRuntimeScavengingResult extends BoundedScavengingResult {
  readonly visited: number;
}

interface ForcedCleanupSnapshot {
  readonly moved: boolean;
  readonly removed: boolean;
  readonly quarantine: boolean;
  readonly budgetWork: number;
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

async function terminateOptionalProbe(child: ReturnType<typeof spawn> | null): Promise<void> {
  if (child !== null) await terminateProbe(child);
}

async function runScavengerUntilRemoved(
  source: string,
  environment: NodeJS.ProcessEnv,
): Promise<ChildResult> {
  let last: ChildResult | null = null;
  for (let attempt = 0; attempt < PRIVATE_RUNTIME_CURSOR_PARTITIONS; attempt += 1) {
    const result = await runConcurrentWorkerProbe(source, environment);
    if (result.status !== 0)
      throw new Error(`scavenger probe failed: ${describeChildResult(result)}`);
    if (result.stderr !== "")
      throw new Error(`scavenger probe wrote stderr: ${describeChildResult(result)}`);
    last = result;
    if (result.stdout === JSON.stringify({ orphan: false, live: true, foreign: true }))
      return result;
  }
  throw new Error(`scavenger did not remove orphan: ${last?.stdout ?? "no result"}`);
}

function parseConcurrentWorkerSnapshot(result: ChildResult): ConcurrentWorkerSnapshot {
  if (result.status !== 0) {
    throw new Error(`concurrent worker probe failed: ${describeChildResult(result)}`);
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

function parseBoundedRuntimeScavengingResult(value: string): BoundedRuntimeScavengingResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (cause: unknown) {
    throw new Error("bounded runtime scavenging probe returned malformed JSON", { cause });
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("remaining" in parsed) ||
    typeof parsed.remaining !== "number" ||
    !Number.isSafeInteger(parsed.remaining) ||
    parsed.remaining < 0 ||
    !("visited" in parsed) ||
    typeof parsed.visited !== "number" ||
    !Number.isSafeInteger(parsed.visited) ||
    parsed.visited < 0
  ) {
    throw new Error("bounded runtime scavenging probe returned an invalid result");
  }
  return { remaining: parsed.remaining, visited: parsed.visited };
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
      typeof item.quarantine !== "boolean" ||
      !("budgetWork" in item) ||
      typeof item.budgetWork !== "number" ||
      !Number.isSafeInteger(item.budgetWork)
    ) {
      throw new Error("forced cleanup probe returned an invalid snapshot");
    }
    snapshots.push({
      moved: item.moved,
      removed: item.removed,
      quarantine: item.quarantine,
      budgetWork: item.budgetWork,
    });
  }
  return snapshots;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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

describe("production process boundary launchers", { timeout: COLD_START_TEST_TIMEOUT_MS }, () => {
  afterEach(cleanupTestOwnedResources);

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
      const runtimeRoot = createTestOwnedRoot("sytui-cold-start-");
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      // Cross-process flock release uses the real clock; retry only explicit busy admission.
      const admissionSource = [
        'import { setTimeout as waitForTransaction } from "node:timers/promises";',
        `const { initializePrivateRuntime } = await import(${JSON.stringify(new URL("../src/private-runtime.ts", import.meta.url).href)});`,
        "const deadline = Date.now() + 10_000;",
        "while (true) { try { initializePrivateRuntime(); break; } catch (cause) { if (!(cause instanceof Error) || !cause.message.startsWith('SYTUI_PRIVATE_RUNTIME_CLEANUP_BUSY:') || Date.now() >= deadline) throw cause; await waitForTransaction(10); } }",
        "",
      ].join("\n");
      const source = `import { statSync } from "node:fs";\nimport childProcess from "node:child_process";\nimport { syncBuiltinESMExports } from "node:module";\nconst originalSpawnSync = childProcess.spawnSync;\nlet versionProbeCount = 0; let versionProbeTimeout = 0;\nchildProcess.spawnSync = (executable, argumentsList, options) => { if (argumentsList?.length === 1 && argumentsList[0] === "--version") { versionProbeCount += 1; versionProbeTimeout = options?.timeout ?? 0; if (versionProbeTimeout <= 2_000) return { status: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }; } return originalSpawnSync(executable, argumentsList, options); };\nsyncBuiltinESMExports();\nconst { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});\nconst runtime = resolveTrustedNodeWorkerRuntime();\nif (versionProbeCount !== 1 || versionProbeTimeout <= 2_000) { process.stderr.write("cold-start failure injection did not observe the current version probe"); process.exitCode = 72; } else if (runtime === null) { process.stderr.write("trusted Node worker runtime was unavailable"); process.exitCode = 71; } else {\n  const source = statSync(process.execPath);\n  const privateImage = statSync(runtime.executable);\n  if (!privateImage.isFile() || (privateImage.mode & 0o222) !== 0 || privateImage.dev !== runtime.identity.device || privateImage.ino !== runtime.identity.inode || (privateImage.dev === source.dev && privateImage.ino === source.ino)) { process.stderr.write("private Node worker image failed its invariants"); process.exitCode = 71; }\n  else process.stdout.write(JSON.stringify({ executable: runtime.executable, sourceInode: source.ino, sourceDevice: source.dev, privateInode: privateImage.ino, privateDevice: privateImage.dev, privateMode: privateImage.mode, digest: runtime.identity.sha256 }));\n}`;
      let results: readonly ChildResult[];
      try {
        // Two hosts retain the concurrency contract within the CI worker budget.
        const hosts = Math.max(2, Math.min(4, configuredWorkerBudget()));
        results = await runConcurrentWorkerProbes(
          admissionSource + source,
          probeEnvironment,
          hosts,
        );
      } finally {
        try {
          spawnSync("/bin/chmod", ["-R", "u+rwX", runtimeRoot], { timeout: 5_000 });
        } finally {
          rmSync(runtimeRoot, { recursive: true, force: true });
        }
      }
      const snapshots = results.map(parseConcurrentWorkerSnapshot);
      for (const snapshot of snapshots) {
        expect(snapshot.executable).toMatch(
          /^\/proc\/self\/fd\/\d+$|\/sytui-node-worker-\d+-[A-Za-z0-9]+\/bin\/node$/u,
        );
      }
      expect(
        new Set(snapshots.map((snapshot) => `${snapshot.privateDevice}:${snapshot.privateInode}`))
          .size,
      ).toBe(snapshots.length);
      for (const snapshot of snapshots) {
        expect(snapshot.privateMode & 0o222).toBe(0);
        expect([snapshot.privateDevice, snapshot.privateInode]).not.toEqual([
          snapshot.sourceDevice,
          snapshot.sourceInode,
        ]);
        expect(snapshot.digest).toMatch(/^[a-f0-9]{64}$/u);
      }
    },
  );

  it.skipIf(!supportedNodeWorkerRuntime)(
    "eagerly removes a private image when runtime attestation fails",
    async () => {
      const { probeEnvironment } = createTestOwnedProbeEnvironment("sytui-attestation-runtime-");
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
        "const directories = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()).filter((name) => name.startsWith(prefix));",
        "rmSync(fixture, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ runtime: runtime === null, directories }));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source, probeEnvironment);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ runtime: true, directories: [] }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "removes a partially-created private runtime despite missing layout entries",
    async () => {
      const { probeEnvironment } = createTestOwnedProbeEnvironment("sytui-partial-runtime-");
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
      const result = await runConcurrentWorkerProbe(source, probeEnvironment);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ exists: false }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not remove a replacement reached through a runtime symlink",
    async () => {
      const { probeEnvironment } = createTestOwnedProbeEnvironment("sytui-runtime-symlink-");
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, lstatSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "const replacement = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()}/sytui-runtime-replacement-${String(process.pid)}-`);",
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
      const result = await runConcurrentWorkerProbe(source, probeEnvironment);
      expect(result.status, describeChildResult(result)).toBe(0);
      expect(result.stderr, describeChildResult(result)).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not rewrite a same-uid hardlinked scavenger cursor victim",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-cursor-hardlink-");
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
        "const originalClock = process.hrtime.bigint;",
        FREEZE_CLEANUP_CLOCK_SOURCE,
        'import { chmodSync, closeSync, constants, existsSync, fstatSync, linkSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const victim = join(root, 'cursor-victim');",
        "const cursor = join(root, '..', '.sytui', '.sytui-scavenge-cursor');",
        "writeFileSync(victim, 'cursor-victim-data');",
        "chmodSync(victim, 0o600);",
        "linkSync(victim, cursor);",
        "const victimDescriptor = openSync(victim, constants.O_RDONLY);",
        "const victimBefore = fstatSync(victimDescriptor);",
        "const cursorBefore = statSync(cursor);",
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "let result;",
        "try {",
        "initializePrivateRuntime();",
        "const temporary = readdirSync(join(root, '..', '.sytui')).some((name) => name.startsWith('.sytui-scavenge-cursor-'));",
        "const victimAfter = statSync(victim); const cursorAfter = statSync(cursor); result = { orphan: existsSync(orphan), victim: readFileSync(victim, 'utf8'), cursor: readFileSync(cursor, 'utf8'), victimIdentityUnchanged: victimAfter.dev === victimBefore.dev && victimAfter.ino === victimBefore.ino, cursorIdentityUnchanged: cursorAfter.dev === cursorBefore.dev && cursorAfter.ino === cursorBefore.ino, links: victimAfter.nlink, temporary };",
        "} finally {",
        "process.hrtime.bigint = originalClock;",
        "closeSync(victimDescriptor);",
        "rmSync(root, { recursive: true, force: true });",
        "}",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, describeChildResult(result)).toBe(0);
        expect(result.stderr, describeChildResult(result)).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            orphan: false,
            victim: "cursor-victim-data",
            cursor: "cursor-victim-data",
            victimIdentityUnchanged: true,
            cursorIdentityUnchanged: true,
            links: 2,
            temporary: false,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "defers a same-uid hardlinked scavenger cursor victim at the source receipt cutoff",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-cursor-hardlink-cutoff-");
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
        'import { chmodSync, closeSync, constants, existsSync, fstatSync, linkSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"; import { createRequire, syncBuiltinESMExports } from "node:module"; import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)}; const victim = join(root, 'cursor-victim'); const cursor = join(root, '..', '.sytui', '.sytui-scavenge-cursor');`,
        "writeFileSync(victim, 'cursor-victim-data'); chmodSync(victim, 0o600); linkSync(victim, cursor);",
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-')); const owner = join(orphan, '.sytui-owner');",
        "writeFileSync(owner, 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n'); chmodSync(owner, 0o600);",
        "const victimDescriptor = openSync(victim, constants.O_RDONLY); const victimBefore = fstatSync(victimDescriptor); const cursorBefore = statSync(cursor);",
        "const require = createRequire(import.meta.url); const fs = require('node:fs');",
        "const originalOpenSync = fs.openSync; const originalFsyncSync = fs.fsyncSync; const originalClock = process.hrtime.bigint;",
        "const sourceReceiptDescriptors = new Set(); let injectionCount = 0; let monotonicTime = 1n;",
        "let result;",
        "try {",
        "  process.hrtime.bigint = () => monotonicTime;",
        "  fs.openSync = function (filePath, ...args) { const descriptor = originalOpenSync.call(fs, filePath, ...args); if (typeof filePath === 'string' && filePath.includes('.sytui-source-receipt-init-')) sourceReceiptDescriptors.add(descriptor); return descriptor; };",
        "  fs.fsyncSync = function (descriptor) { const synced = originalFsyncSync.call(fs, descriptor); if (sourceReceiptDescriptors.delete(descriptor) && injectionCount === 0) { injectionCount += 1; monotonicTime += 3_600_000_000_000n; } return synced; };",
        "  syncBuiltinESMExports();",
        `  const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "  initializePrivateRuntime();",
        "  const victimAfter = statSync(victim); const cursorAfter = statSync(cursor);",
        "  result = { orphan: existsSync(orphan), victim: readFileSync(victim, 'utf8'), cursor: readFileSync(cursor, 'utf8'), victimIdentityUnchanged: victimAfter.dev === victimBefore.dev && victimAfter.ino === victimBefore.ino, cursorIdentityUnchanged: cursorAfter.dev === cursorBefore.dev && cursorAfter.ino === cursorBefore.ino, links: victimAfter.nlink, cursorLinks: cursorAfter.nlink, temporary: readdirSync(join(root, '..', '.sytui')).some((name) => name.startsWith('.sytui-scavenge-cursor-')), injectionCount };",
        "} finally {",
        "  process.hrtime.bigint = originalClock; fs.openSync = originalOpenSync; fs.fsyncSync = originalFsyncSync; syncBuiltinESMExports(); closeSync(victimDescriptor); rmSync(root, { recursive: true, force: true });",
        "}",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, describeChildResult(result)).toBe(0);
        expect(result.stderr, describeChildResult(result)).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            orphan: true,
            victim: "cursor-victim-data",
            cursor: "cursor-victim-data",
            victimIdentityUnchanged: true,
            cursorIdentityUnchanged: true,
            links: 2,
            cursorLinks: 2,
            temporary: false,
            injectionCount: 1,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "retains ownership across a bounded mid-removal failure and retries it",
    async () => {
      const { probeEnvironment } = createTestOwnedProbeEnvironment("sytui-mid-removal-");
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        FREEZE_CLEANUP_CLOCK_SOURCE,
        'import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease, releasePrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        `for (let index = 0; index < ${String(PRIVATE_RUNTIME_CLEANUP_MAX_WORK / 4)}; index += 1) { const directory = lease.directory + '/group-' + String(index); mkdirSync(directory); writeFileSync(directory + '/entry', 'x'); }`,
        "const prefix = `sytui-node-worker-quarantine-${String(process.pid)}-`;",
        "releasePrivateRuntimeLease(lease);",
        "const failed = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()).some((name) => name.startsWith(prefix));",
        "for (let attempt = 0; attempt < 32 && readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()).some((name) => name.startsWith(prefix)); attempt += 1) releasePrivateRuntimeLease(lease);",
        "const retried = readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()).some((name) => name.startsWith(prefix));",
        "const result = { failed, retried, source: existsSync(lease.directory) };",
        "for (const name of readdirSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd())) if (name.startsWith(prefix)) rmSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()}/${name}`, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      const result = await runConcurrentWorkerProbe(source, probeEnvironment);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ failed: true, retried: true, source: false }));
    },
  );

  it("does not close a descriptor reused after quarantine closure", () => {
    const directory = createTestOwnedRoot("sytui-quarantine-descriptor-");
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
      const runtimeRoot = createTestOwnedRoot("sytui-source-cleanup-");
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const cleanupJournalUrl = pathToFileURL(
        fileURLToPath(
          new URL("../../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      ).href;
      const source = [
        'import { existsSync, readFileSync } from "node:fs";',
        FREEZE_CLEANUP_CLOCK_SOURCE,
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const first = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(11, 60_000), null, ownerBytes);",
        "const sourceAfterFirst = existsSync(lease.directory);",
        "const firstQuarantine = first.quarantine;",
        "const second = firstQuarantine === null ? { removed: false, quarantine: null } : removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), firstQuarantine, ownerBytes);",
        "const result = { firstRemoved: first.removed, firstQuarantine: firstQuarantine !== null, firstMoved: firstQuarantine?.payloadMoved ?? false, sourceAfterFirst, secondRemoved: second.removed, secondQuarantine: second.quarantine !== null, secondMoved: second.quarantine?.payloadMoved ?? false, sourceAfterSecond: existsSync(lease.directory) };",
        "if (second.quarantine !== null) closePrivateRuntimeQuarantine(second.quarantine);",
        "if (!result.firstQuarantine || result.firstRemoved || result.firstMoved || !result.sourceAfterFirst || result.secondRemoved || !result.secondQuarantine || !result.secondMoved || result.sourceAfterSecond) process.exitCode = 72;",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, describeChildResult(result)).toBe(0);
        expect(result.stderr, describeChildResult(result)).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            firstRemoved: false,
            firstQuarantine: true,
            firstMoved: false,
            sourceAfterFirst: true,
            secondRemoved: false,
            secondQuarantine: true,
            secondMoved: true,
            sourceAfterSecond: false,
          }),
        );
        const resolution = await resolvePreservedOwnerBackupStages(
          runtimeRoot,
          privateRuntimeUrl,
          cleanupJournalUrl,
          probeEnvironment,
        );
        expect(resolution).toEqual({ resolved: 1, remaining: 0 });
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")("preserves a numeric foreign runtime entry", async () => {
    const runtimeRoot = createTestOwnedRoot("sytui-foreign-runtime-");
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
      'import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
      "const foreignPid = String(process.pid + 1);",
      "const foreign = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()}/sytui-node-worker-${foreignPid}-`);",
      "writeFileSync(`${foreign}/.sytui-owner`, `sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=foreign\\n`);",
      "chmodSync(`${foreign}/.sytui-owner`, 0o600);",
      `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
      "initializePrivateRuntime();",
      "const preserved = existsSync(foreign);",
      "rmSync(foreign, { recursive: true, force: true });",
      "process.stdout.write(JSON.stringify({ preserved }));",
    ].join("\n");
    try {
      const result = await runConcurrentWorkerProbe(source, probeEnvironment);
      expect(result.status, describeChildResult(result)).toBe(0);
      expect(result.stderr, describeChildResult(result)).toBe("");
      expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
    } finally {
      rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "preserves a live PID whose ownership token no longer matches",
    async () => {
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
        "const parent = mkdtempSync(`${process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? process.cwd()}/sytui-live-pid-token-`); const runtimeRoot = `${parent}/sytui-private-runtime-${String(process.getuid())}`; mkdirSync(runtimeRoot, 0o700); process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = runtimeRoot; process.env.TMPDIR = parent; process.env.HOME = parent;",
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
      const runtimeRoot = createTestOwnedRoot("sytui-bounded-scavenger-");
      const directories = createPartitionedRuntimeDirectories(
        runtimeRoot,
        SCAVENGE_MAX_ENTRIES + 1,
        0,
        31337,
      );
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const source = [
        'import { readdirSync } from "node:fs";',
        "const runtimeRoot = " + JSON.stringify(runtimeRoot) + ";",
        "const { scavengePrivateRuntimeDirectories } = await import(" +
          JSON.stringify(scavengeUrl) +
          ");",
        FREEZE_CLEANUP_CLOCK_SOURCE,
        "let visited = 0; const inspect = () => { visited += 1; };",
        "scavengePrivateRuntimeDirectories(inspect, inspect, runtimeRoot);",
        "const remaining = readdirSync(runtimeRoot).filter((name) => /^sytui-node-worker-31337-/u.test(name)).length;",
        "process.stdout.write(JSON.stringify({ remaining, visited }));",
      ].join("\n");
      try {
        expect(directories).toHaveLength(SCAVENGE_MAX_ENTRIES + 1);
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, describeChildResult(result)).toBe(0);
        expect(result.stderr, describeChildResult(result)).toBe("");
        const value = parseBoundedRuntimeScavengingResult(result.stdout);
        expect(value.remaining).toBeGreaterThan(0);
        expect(value.visited).toBeGreaterThan(0);
        expect(value.visited).toBeLessThan(directories.length);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
    SCAVENGER_VITEST_TIMEOUT_MS,
  );

  it.skipIf(process.platform === "win32")(
    "reaches an orphaned runtime beyond the legacy directory-entry cutoff",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-deep-scavenger-");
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
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
  );

  it.skipIf(process.platform === "win32")(
    "recovers a deleted, replaced, corrupted, and reordered anchor across bounded scans",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-anchor-recovery-");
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
        "process.stdout.write(JSON.stringify({ remaining, cursor: existsSync(`${root}/../.sytui/.sytui-scavenge-cursor`) }));",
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
        const cursor = readFileSync(
          join(runtimeRoot, "..", ".sytui", ".sytui-scavenge-cursor"),
          "utf8",
        );
        const anchorName =
          /^sytui-scavenge-cursor-v3\npartition=\d+\nname=([A-Za-z0-9._-]+)\n/u.exec(cursor)?.[1];
        expect(anchorName).toBeDefined();
        const anchor = join(runtimeRoot, String(anchorName));
        renameSync(anchor, join(runtimeRoot, "saved-anchor"));
        mkdirSync(anchor, 0o700);
        // The generation token is keyed by name; a genuinely new directory has no token.
        rmSync(join(runtimeRoot, `.sytui-generation-${String(anchorName)}`));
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

        writeFileSync(join(runtimeRoot, "..", ".sytui", ".sytui-scavenge-cursor"), "corrupted\n");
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
  );

  it.skipIf(!supportedNodeWorkerRuntime)(
    "keeps SIGTERM host-controlled and exposes explicit runtime cleanup",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-sigterm-runtime-");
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
        // The contract is explicit cleanup, not the 250ms wall-clock cleanup budget, which a
        // loaded parallel gate can legitimately exhaust before the lease is released.
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, describeChildResult(result)).toBe(0);
        expect(result.stderr, describeChildResult(result)).toBe("");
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
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "releases a host-owned runtime during natural process shutdown",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-before-exit-runtime-");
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
        // The wiring under test is natural-shutdown release, not the 250ms wall-clock
        // cleanup budget, which a loaded parallel gate can legitimately exhaust.
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
      const runtimeRoot = createTestOwnedRoot("sytui-before-exit-fair-runtime-");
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
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
        expect(result.status, describeChildResult(result)).toBe(0);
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
      const runtimeRoot = createTestOwnedRoot("sytui-lazy-scavenger-");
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
      const runtimeRoot = createTestOwnedRoot("sytui-darwin-hash-");
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const processIdentityUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-process.ts", import.meta.url)),
      ).href;
      const source = [
        'import { createHash } from "node:crypto";',
        'import { rmSync } from "node:fs";',
        'import childProcess from "node:child_process";',
        'import { syncBuiltinESMExports } from "node:module";',
        "childProcess.spawnSync = () => ({ status: 0, stdout: Buffer.from('Wed Oct 21 12:00:00 2026\\n'), stderr: Buffer.alloc(0) });",
        "syncBuiltinESMExports();",
        "const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');",
        "if (platformDescriptor === undefined) process.exit(71);",
        "Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'darwin' });",
        "const hashPrototype = Object.getPrototypeOf(createHash('sha256'));",
        "const updateDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, 'update');",
        "const digestDescriptor = Object.getOwnPropertyDescriptor(hashPrototype, 'digest');",
        `const { privateRuntimeProcessStartToken } = await import(${JSON.stringify(processIdentityUrl)});`,
        "if (updateDescriptor === undefined || digestDescriptor === undefined) process.exit(72);",
        "Object.defineProperty(hashPrototype, 'update', { ...updateDescriptor, value() { throw new Error('tampered hash update was called'); } });",
        "Object.defineProperty(hashPrototype, 'digest', { ...digestDescriptor, value() { throw new Error('tampered hash digest was called'); } });",
        "const token = privateRuntimeProcessStartToken(process.pid);",
        "Object.defineProperty(hashPrototype, 'update', updateDescriptor);",
        "Object.defineProperty(hashPrototype, 'digest', digestDescriptor);",
        "Object.defineProperty(process, 'platform', platformDescriptor);",
        "rmSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '', { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ token }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, result.stderr).toBe(0);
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
      const runtimeRoot = createTestOwnedRoot("sytui-init-retry-");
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
        "const pidDescriptor = Object.getOwnPropertyDescriptor(process, 'pid');",
        "if (pidDescriptor === undefined || typeof pidDescriptor.value !== 'number') process.exit(71);",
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
        "const token = /^sytui-node-worker-owner-v1\\npid=\\d+\\nstart=([A-Za-z0-9_-]+)\\n$/u.exec(owner)?.[1] ?? null;",
        "releasePrivateRuntimeLease(lease);",
        "rmSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '', { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ firstFailed, token }));",
      ].join("\n");
      try {
        const result = await runConcurrentWorkerProbe(source, probeEnvironment);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toMatch(initializationRetryPattern);
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reclaims an orphaned runtime without deleting a live or foreign path",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-orphan-scavenger-");
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const orphanSource = privateRuntimeProbeSource(privateRuntimeUrl);
      const orphan = registerTestOwnedProbe(
        spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", orphanSource], {
          cwd: fileURLToPath(new URL("../../..", import.meta.url)),
          env: { ...privateRuntimeTestEnvironment(probeEnvironment), NODE_OPTIONS: "" },
          stdio: ["ignore", "pipe", "pipe"],
        }),
      );
      let live: ReturnType<typeof spawn> | null = null;
      try {
        const orphanDirectory = await readProbePath(orphan, "orphan probe");
        // Startup takes an exclusive cleanup journal transaction in the shared root.
        live = registerTestOwnedProbe(
          spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", orphanSource], {
            cwd: fileURLToPath(new URL("../../..", import.meta.url)),
            env: { ...privateRuntimeTestEnvironment(probeEnvironment), NODE_OPTIONS: "" },
            stdio: ["ignore", "pipe", "pipe"],
          }),
        );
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
        await terminateOptionalProbe(live);
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reclaims an ownerless finalization quarantine only after its owner exits",
    async () => {
      const { runtimeRoot, probeEnvironment } = createTestOwnedProbeEnvironment(
        "sytui-ownerless-quarantine-",
      );
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const source = [
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
      const runtimeRoot = createTestOwnedRoot("sytui-oversized-scavenger-");
      const probeEnvironment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
        TMPDIR: runtimeRoot,
      };
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupJournalUrl = pathToFileURL(
        fileURLToPath(
          new URL("../../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      ).href;
      await runWithTestOwnedDeadline(
        async () => {
          const orphanSource = [
            FREEZE_CLEANUP_CLOCK_SOURCE,
            `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
            'import { writeFileSync } from "node:fs";',
            "const lease = createPrivateRuntimeLease();",
            "if (lease === null) process.exit(71);",
            `for (let index = 0; index < ${String(OVERSIZED_RUNTIME_ENTRY_COUNT)}; index += 1) writeFileSync(lease.directory + '/entry-' + String(index), 'x');`,
            "process.stdout.write(`${lease.directory}\\n`);",
            "setInterval(() => undefined, 1_000);",
          ].join("\n");
          const orphan = registerTestOwnedProbe(
            spawn(
              process.execPath,
              ["--import", "tsx", "--input-type=module", "-e", orphanSource],
              {
                cwd: fileURLToPath(new URL("../../..", import.meta.url)),
                env: { ...privateRuntimeTestEnvironment(probeEnvironment), NODE_OPTIONS: "" },
                stdio: ["ignore", "pipe", "pipe"],
              },
            ),
          );
          let orphanDirectory: string | null = null;
          let laterDirectory: string | null = null;
          let later: ReturnType<typeof spawn> | null = null;
          try {
            orphanDirectory = await readProbePath(orphan, "oversized orphan probe");
            const ownerPid = requirePrivateRuntimeOwnerPid(orphanDirectory);
            const quarantinePrefix = `sytui-node-worker-quarantine-${ownerPid}-`;
            orphan.kill("SIGKILL");
            await terminateProbe(orphan);
            writeScavengerCursorAtPartition(
              runtimeRoot,
              partitionForName(basename(orphanDirectory)),
            );

            const laterSource = [
              FREEZE_CLEANUP_CLOCK_SOURCE,
              `const { createPrivateRuntimeLease } = await import(${JSON.stringify(privateRuntimeUrl)});`,
              "const lease = createPrivateRuntimeLease();",
              "if (lease === null) process.exit(71);",
              "process.stdout.write(`${lease.directory}\\n`);",
              "setInterval(() => undefined, 1_000);",
            ].join("\n");
            later = registerTestOwnedProbe(
              spawn(
                process.execPath,
                ["--import", "tsx", "--input-type=module", "-e", laterSource],
                {
                  cwd: fileURLToPath(new URL("../../..", import.meta.url)),
                  env: { ...privateRuntimeTestEnvironment(probeEnvironment), NODE_OPTIONS: "" },
                  stdio: ["ignore", "pipe", "pipe"],
                },
              ),
            );
            laterDirectory = await readProbePath(later, "later orphan probe");
            later.kill("SIGKILL");
            await terminateProbe(later);
            writeScavengerCursorAtPartition(
              runtimeRoot,
              partitionForName(basename(laterDirectory)),
            );

            const firstSource = [
              'import { existsSync, readdirSync } from "node:fs";',
              'import { join } from "node:path";',
              FREEZE_CLEANUP_CLOCK_SOURCE,
              `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
              "initializePrivateRuntime();",
              `const runtimeRoot = ${JSON.stringify(runtimeRoot)};`,
              `const names = readdirSync(runtimeRoot); const quarantineName = names.find((name) => name.startsWith(${JSON.stringify(quarantinePrefix)}));`,
              "const payloadPath = quarantineName === undefined ? null : join(runtimeRoot, quarantineName, 'payload');",
              "const payload = payloadPath === null || !existsSync(payloadPath) ? null : readdirSync(payloadPath).length;",
              `process.stdout.write(JSON.stringify({ source: existsSync(${JSON.stringify(orphanDirectory)}), quarantine: quarantineName !== undefined, payload, later: existsSync(${JSON.stringify(laterDirectory)}) }));`,
            ].join("\n");
            const firstSnapshot = await runOversizedScavenger(firstSource, probeEnvironment);
            expect(firstSnapshot.source).toBe(false);
            expect(firstSnapshot.quarantine).toBe(true);
            expect(scavengerPayloadCount(firstSnapshot)).toBeGreaterThan(0);
            expect(firstSnapshot.later, JSON.stringify(firstSnapshot)).toBe(false);

            const quarantineName = requireScavengerQuarantineName(runtimeRoot, quarantinePrefix);
            const finalReclaim = await reclaimOversizedQuarantine(
              firstSnapshot,
              firstSource,
              probeEnvironment,
              runtimeRoot,
              quarantineName,
            );
            expect(finalReclaim.quarantine, JSON.stringify(finalReclaim)).toBe(true);
            expect(scavengerPayloadCount(finalReclaim)).toBe(0);
            expect(finalReclaim.later).toBe(false);
            const resolution = await resolvePreservedOwnerBackupStages(
              runtimeRoot,
              privateRuntimeUrl,
              cleanupJournalUrl,
              probeEnvironment,
            );
            expect(resolution).toEqual({ resolved: 2, remaining: 0 });
          } finally {
            await terminateProbe(orphan);
            await terminateOptionalProbe(later);
            cleanupOversizedOrphan(orphanDirectory, runtimeRoot, orphan.pid);
            cleanupOversizedOrphan(laterDirectory, runtimeRoot, later?.pid);
            rmSync(runtimeRoot, { recursive: true, force: true });
          }
        },
        "oversized scavenger probe",
        SCAVENGER_TEST_DEADLINE_MS,
      );
    },
    SCAVENGER_VITEST_TIMEOUT_MS,
  );

  it.skipIf(process.platform === "win32")(
    "fairly recovers post-move budget cutoffs across isolated host launches",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-fair-scavenger-");
      const tempRoot = createTestOwnedRoot("sytui-fair-scavenger-tsx-");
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
      const cleanupJournalUrl = pathToFileURL(
        fileURLToPath(
          new URL("../../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      ).href;
      await runWithTestOwnedDeadline(
        async () => {
          const source = [
            'import { readFileSync, writeFileSync } from "node:fs";',
            FREEZE_CLEANUP_CLOCK_SOURCE,
            "const { createPrivateRuntimeLease } = await import(" +
              JSON.stringify(privateRuntimeUrl) +
              ");",
            "const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(" +
              JSON.stringify(cleanupUrl) +
              ");",
            "const leases = [createPrivateRuntimeLease(), createPrivateRuntimeLease(), createPrivateRuntimeLease()];",
            "if (leases.some((lease) => lease === null)) process.exit(71);",
            "const snapshots = [];",
            "for (const lease of leases) {",
            "  if (lease === null) process.exit(71);",
            "  for (let index = 0; index < " +
              String(Math.floor(PRIVATE_RUNTIME_CLEANUP_MAX_WORK / 16)) +
              '; index += 1) writeFileSync(lease.directory + "/entry-" + String(index), "x");',
            '  const ownerBytes = readFileSync(lease.directory + "/.sytui-owner");',
            "  const budget = createCleanupBudget(20, 60_000);",
            "  const result = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, budget, null, ownerBytes);",
            "  if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);",
            "  snapshots.push({ moved: result.quarantine?.payloadMoved ?? false, removed: result.removed, quarantine: result.quarantine !== null, budgetWork: budget.work });",
            "}",
            "process.stdout.write(JSON.stringify(snapshots) + '\\n');",
            "setInterval(() => undefined, 1_000);",
          ].join("\n");
          const host = registerTestOwnedProbe(
            spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], {
              cwd: fileURLToPath(new URL("../../..", import.meta.url)),
              env: { ...privateRuntimeTestEnvironment(probeEnvironment), NODE_OPTIONS: "" },
              stdio: ["ignore", "pipe", "pipe"],
            }),
          );
          try {
            const forced = parseForcedCleanupSnapshots(
              await readProbePath(host, "forced cleanup probe"),
            );
            expect(forced).toHaveLength(3);
            expect(forced).toEqual([
              { moved: true, removed: false, quarantine: true, budgetWork: 20 },
              { moved: true, removed: false, quarantine: true, budgetWork: 20 },
              { moved: true, removed: false, quarantine: true, budgetWork: 20 },
            ]);
            await terminateProbe(host);

            const initialNames = readdirSync(runtimeRoot);
            const quarantines = initialNames.filter((name) =>
              name.startsWith("sytui-node-worker-quarantine-"),
            );
            expect(quarantines).toHaveLength(3);
            const scannerSource = [
              'import { readdirSync } from "node:fs";',
              "const root = " + JSON.stringify(runtimeRoot) + ";",
              FREEZE_CLEANUP_CLOCK_SOURCE,
              "const { initializePrivateRuntime } = await import(" +
                JSON.stringify(privateRuntimeUrl) +
                ");",
              "initializePrivateRuntime();",
              "const names = readdirSync(root);",
              'const runtimeEntries = names.filter((name) => name.startsWith("sytui-node-worker-")).length;',
              'const remainingEntries = names.filter((name) => name.startsWith("sytui-node-worker-quarantine-")).length;',
              "process.stdout.write(JSON.stringify({ rootEntries: names.length, runtimeEntries, remainingEntries }));",
            ].join("\n");
            const remaining = await recoverFairScavengerPartitions(
              runtimeRoot,
              quarantines,
              initialNames.length,
              scannerSource,
              probeEnvironment,
            );
            expect(remaining).toBe(3);
            expect(
              quarantines.map((name) => existsSync(join(runtimeRoot, name, "payload"))),
            ).toEqual([false, false, false]);
            const resolution = await resolvePreservedOwnerBackupStages(
              runtimeRoot,
              privateRuntimeUrl,
              cleanupJournalUrl,
              probeEnvironment,
            );
            expect(resolution).toEqual({ resolved: 3, remaining: 0 });
            expect(
              readdirSync(runtimeRoot).filter((name) => name.startsWith("sytui-node-worker-")),
            ).toEqual([]);
          } finally {
            await terminateProbe(host);
            rmSync(runtimeRoot, { recursive: true, force: true });
            rmSync(tempRoot, { recursive: true, force: true });
          }
        },
        "fair scavenger probe",
        SCAVENGER_TEST_DEADLINE_MS,
      );
    },
    SCAVENGER_VITEST_TIMEOUT_MS,
  );

  it.skipIf(process.platform === "win32")(
    "reconstructs and removes a symlink left in quarantine by an interrupted restart",
    async () => {
      const runtimeRoot = createTestOwnedRoot("sytui-quarantine-scavenger-");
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
        FREEZE_CLEANUP_CLOCK_SOURCE,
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
    expect(command).toContain("umount --lazy /.oldroot");
    expect(command).toContain("trap cleanup 0");
    expect(command).toContain('/usr/bin/umount -R "$root"');
    expect(command).not.toContain("/etc /home /root /run /tmp /var /mnt /media /srv");
  });

  it("fails closed with a specific mount step and preserves its exit status", () => {
    const root = mkdtempSync(`${tmpdir()}/sytui-mount-step-`);
    try {
      const command = linuxMountIsolationCommand("printf uncontained", [], root).replace(
        "/usr/bin/mount --make-rprivate /",
        "/bin/sh -c 'exit 32'",
      );
      const result = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(32);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("sytui-mount-step:mount --make-rprivate\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
            `exec /bin/sh -c 'test "$$" -eq 1 && test ! -e /etc/hosts && test ! -e /sys/fs/cgroup && test ! -e /.oldroot || exit 71; ` +
              `while IFS= read -r mount; do case "$mount" in *" /.oldroot"*) exit 72;; esac; done < /proc/self/mountinfo; printf contained'`,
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
      // The shell forks its descendant only after admission, so the descendant inherits the
      // cgroup deterministically instead of racing the migration of its already-running parent.
      const child = registerTestOwnedProbe(
        spawn("/bin/sh", ["-c", "read -r _; sleep 30 & wait"], {
          stdio: ["pipe", "ignore", "ignore"],
        }),
      );
      try {
        const pid = requireChildPid(child.pid);
        assignLinuxProcessCgroup(cgroup.path, pid);
        child.stdin?.end("go\n");
        await waitForForkedChild(pid);
        verifyLinuxProcessCgroupMembership(cgroup.path, pid, true);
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
