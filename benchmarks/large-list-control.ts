import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createNativeSession,
  type NativeFrameSnapshot,
  type NativeSessionHandle,
} from "@sytui/host-node";
import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
  type SlicePropertyValue,
} from "@sytui/jsx";
import { createBenchmarkEnvironment, type BenchmarkEnvironmentOptions } from "@sytui/testing";
import {
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type BenchmarkEnvironment,
  type JsonValue,
} from "@sytui/spec";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE_REVISION,
  largeListControlOperations,
  largeListFrameHash,
  largeListNativeFrameHash,
  largeListTextHash,
  runLargeListControlAdapter,
  validateLargeListFixture,
  type LargeListControlFrame,
  type LargeListControlFrameData,
  type LargeListControlOperation,
  type LargeListControlRow,
  type LargeListFixture,
  type LargeListNativeFrameCell,
  type LargeListNativeFrameWitness,
  type LargeListViewport,
} from "./large-list-fixture.ts";

export const LARGE_LIST_CONTROL_PROTOCOL_REVISION = "0.1" as const;
export const LARGE_LIST_CONTROL_EXECUTABLE_NAME = "sytui-native-large-list-control" as const;

export type LargeListControlPhase = "streaming" | "moves" | "pointer-jump" | "resize-storm";

export interface LargeListControlPhaseEvidence {
  readonly operationCount: number;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly maxMicros: number;
}

export interface LargeListControlBounds {
  readonly logicalRows: number;
  readonly maxMaterializedRows: number;
  readonly maxRenderedRows: number;
  readonly maxKeyReadsPerOperation: number;
  readonly maxItemReadsPerOperation: number;
  readonly keyReads: number;
  readonly itemReads: number;
}

export interface LargeListControlMemoryEvidence {
  readonly available: boolean;
  readonly source: "process-rss-includes-js-and-native";
  readonly peakBytes: number | null;
  readonly samplesBytes: readonly (number | null)[];
}

export interface LargeListControlExecutableBinding {
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly cwd: string;
}

export interface LargeListControlRunReport {
  readonly adapterName: string;
  readonly protocolRevision: typeof LARGE_LIST_CONTROL_PROTOCOL_REVISION;
  readonly requestId: string;
  readonly executableBinding: LargeListControlExecutableBinding;
  readonly fixture: LargeListFixture;
  readonly operations: number;
  readonly samples: number;
  readonly warmup: number;
  readonly environment: BenchmarkEnvironment;
  readonly phases: Readonly<Record<LargeListControlPhase, LargeListControlPhaseEvidence>>;
  readonly bounds: LargeListControlBounds;
  readonly memory: LargeListControlMemoryEvidence;
  readonly frames: readonly LargeListControlFrame[];
}

export interface LargeListControlProcessOptions {
  /** Absolute or cwd-relative executable used for the external control. */
  readonly controlExecutable?: string;
  /** Arguments for the executable. Defaults to the built-in Node control. */
  readonly controlArguments?: readonly string[];
  /** Working directory for the hermetic control process. */
  readonly controlCwd?: string;
  /** Bounded deadline for one complete external control run. */
  readonly controlTimeoutMs?: number;
}

export interface LargeListControlProcessRunOptions extends LargeListControlProcessOptions {
  readonly fixture: LargeListFixture;
  readonly operations: readonly LargeListControlOperation[];
  readonly samples: number;
  readonly warmup: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly sampleResources: boolean;
}

export interface LargeListControlProcessResult {
  readonly binding: LargeListControlExecutableBinding;
  readonly requestId: string;
  readonly report: LargeListControlRunReport;
}

interface LargeListControlProcessRequest {
  readonly kind: "large-list-control";
  readonly protocolRevision: typeof LARGE_LIST_CONTROL_PROTOCOL_REVISION;
  readonly requestId: string;
  readonly fixture: LargeListFixture;
  readonly operations: readonly LargeListControlOperation[];
  readonly fixtureDigest: string;
  readonly operationsDigest: string;
  readonly samples: number;
  readonly warmup: number;
  readonly sampleResources: boolean;
  readonly executableBinding: LargeListControlExecutableBinding;
  readonly environment?: BenchmarkEnvironmentOptions;
}

interface UnknownRecord {
  readonly [key: string]: unknown;
}

interface ControlState {
  readonly streamRevision: number;
  readonly activeIndex: number;
  readonly viewport: LargeListViewport;
}

interface MutableControlBounds {
  maxMaterializedRows: number;
  maxRenderedRows: number;
  maxKeyReadsPerOperation: number;
  maxItemReadsPerOperation: number;
  keyReads: number;
  itemReads: number;
}

interface MutableReadCounters {
  keyReads: number;
  itemReads: number;
}

interface ControlSampleRun {
  readonly timings: Readonly<Record<LargeListControlPhase, readonly number[]>>;
  readonly frames: readonly LargeListControlFrame[];
}

const CONTROL_TIMEOUT_MS = 120_000;
const MAX_CONTROL_TIMEOUT_MS = 300_000;
const MAX_CONTROL_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_CONTROL_ERROR_BYTES = 1_048_576;
const MAX_CONTROL_SAMPLES = 20;
const MAX_CONTROL_WARMUP = 10;
const MAX_CONTROL_PHASE_SAMPLES = 10_000;
const MAX_CONTROL_BOUNDS = 1_000_000;
const MAX_CONTROL_MEMORY_BYTES = Number.MAX_SAFE_INTEGER;
const POINTER_JUMP_OPERATION = "pointer-jump";
const PHASES: readonly LargeListControlPhase[] = Object.freeze([
  "streaming",
  "moves",
  "pointer-jump",
  "resize-storm",
]);
const require = createRequire(import.meta.url);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function readProperty(record: UnknownRecord, key: string, label: string): unknown {
  try {
    return record[key];
  } catch {
    throw new Error(`${label}.${key} could not be read`);
  }
}

function readString(record: UnknownRecord, key: string, label: string): string {
  const value = readProperty(record, key, label);
  if (typeof value !== "string") throw new Error(`${label}.${key} must be a string`);
  return value;
}

function readInteger(record: UnknownRecord, key: string, label: string): number {
  const value = readProperty(record, key, label);
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label}.${key} must be a safe integer`);
  }
  return value;
}

function readBoolean(record: UnknownRecord, key: string, label: string): boolean {
  const value = readProperty(record, key, label);
  if (typeof value !== "boolean") throw new Error(`${label}.${key} must be a boolean`);
  return value;
}

function readArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function boundedPositive(value: number, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${label} must be an integer from 1 through ${String(maximum)}`);
  }
  return value;
}

function boundedNonNegative(value: number, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new Error(`${label} must be a non-negative integer no greater than ${String(maximum)}`);
  }
  return value;
}

function phaseFor(operation: LargeListControlOperation): LargeListControlPhase {
  switch (operation.kind) {
    case "stream":
      return "streaming";
    case "move":
      return "moves";
    case "pointer-jump":
      return "pointer-jump";
    case "resize":
      return "resize-storm";
  }
}

function operationName(operation: LargeListControlOperation, index: number): string {
  switch (operation.kind) {
    case "stream":
      return `stream-${String(operation.revision)}`;
    case "move":
      return `move-${String(index)}`;
    case "pointer-jump":
      return `${POINTER_JUMP_OPERATION}-${String(operation.index)}`;
    case "resize":
      return `resize-${String(index)}-${String(operation.viewport.columns)}x${String(operation.viewport.rows)}`;
  }
}

function emptyTimings(): Record<LargeListControlPhase, number[]> {
  return {
    moves: [],
    "pointer-jump": [],
    "resize-storm": [],
    streaming: [],
  };
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const ordered = [...values].toSorted((left, right) => left - right);
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function phaseEvidence(values: readonly number[]): LargeListControlPhaseEvidence {
  return Object.freeze({
    maxMicros: percentile(values, 1),
    operationCount: values.length,
    p50Micros: percentile(values, 0.5),
    p95Micros: percentile(values, 0.95),
    samplesMicros: Object.freeze([...values]),
  });
}

function fixturePayload(fixture: LargeListFixture): JsonValue {
  return {
    controlInterfaceRevision: fixture.controlInterfaceRevision,
    fixtureRevision: fixture.fixtureRevision,
    initialViewport: {
      columns: fixture.initialViewport.columns,
      rows: fixture.initialViewport.rows,
    },
    logicalRows: fixture.logicalRows,
    overscan: fixture.overscan,
    pointerJump: fixture.pointerJump,
    resizeStorm: fixture.resizeStorm.map((viewport) => ({
      columns: viewport.columns,
      rows: viewport.rows,
    })),
    rowHeight: fixture.rowHeight,
    selectionMoves: fixture.selectionMoves,
    streamUpdates: fixture.streamUpdates,
  };
}

function operationPayload(operation: LargeListControlOperation): JsonValue {
  switch (operation.kind) {
    case "stream":
      return { kind: operation.kind, revision: operation.revision };
    case "move":
      return { delta: operation.delta, kind: operation.kind };
    case "pointer-jump":
      return { index: operation.index, kind: operation.kind };
    case "resize":
      return {
        kind: operation.kind,
        viewport: { columns: operation.viewport.columns, rows: operation.viewport.rows },
      };
  }
}

function fixtureDigest(fixture: LargeListFixture): string {
  return sha256Text(serializeCanonicalJson(fixturePayload(fixture)));
}

function snapshotFixture(fixture: LargeListFixture): LargeListFixture {
  validateLargeListFixture(fixture);
  return Object.freeze({
    controlInterfaceRevision: fixture.controlInterfaceRevision,
    fixtureRevision: fixture.fixtureRevision,
    initialViewport: Object.freeze({ ...fixture.initialViewport }),
    logicalRows: fixture.logicalRows,
    overscan: fixture.overscan,
    pointerJump: fixture.pointerJump,
    resizeStorm: Object.freeze(
      fixture.resizeStorm.map((viewport) => Object.freeze({ ...viewport })),
    ),
    rowHeight: fixture.rowHeight,
    selectionMoves: fixture.selectionMoves,
    streamUpdates: fixture.streamUpdates,
  });
}

function operationsDigest(operations: readonly LargeListControlOperation[]): string {
  return sha256Text(serializeCanonicalJson(operations.map(operationPayload)));
}

function bindingPayload(binding: LargeListControlExecutableBinding): JsonValue {
  return {
    arguments: [...binding.arguments],
    cwd: binding.cwd,
    executable: binding.executable,
  };
}

function environmentOptionsPayload(options: BenchmarkEnvironmentOptions | undefined): JsonValue {
  if (options === undefined) return null;
  return {
    ...(options.architecture === undefined ? {} : { architecture: options.architecture }),
    ...(options.artifactHash === undefined ? {} : { artifactHash: options.artifactHash }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.compiler === undefined ? {} : { compiler: options.compiler }),
    ...(options.cpu === undefined ? {} : { cpu: options.cpu }),
    ...(options.environmentId === undefined ? {} : { environmentId: options.environmentId }),
    ...(options.memoryBytes === undefined ? {} : { memoryBytes: options.memoryBytes }),
    ...(options.os === undefined ? {} : { os: options.os }),
    ...(options.powerPolicy === undefined ? {} : { powerPolicy: options.powerPolicy }),
    ...(options.routeHash === undefined ? {} : { routeHash: options.routeHash }),
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
  };
}

function requestId(
  fixture: LargeListFixture,
  operations: readonly LargeListControlOperation[],
  binding: LargeListControlExecutableBinding,
  samples: number,
  warmup: number,
  sampleResources: boolean,
  environment: BenchmarkEnvironmentOptions | undefined,
): string {
  return sha256Text(
    serializeCanonicalJson({
      binding: bindingPayload(binding),
      fixtureDigest: fixtureDigest(fixture),
      operationsDigest: operationsDigest(operations),
      protocolRevision: LARGE_LIST_CONTROL_PROTOCOL_REVISION,
      sampleResources,
      samples,
      environment: environmentOptionsPayload(environment),
      warmup,
    }),
  );
}

function boundedControlTimeout(value: number | undefined): number {
  const timeout = value ?? CONTROL_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > MAX_CONTROL_TIMEOUT_MS) {
    throw new Error(
      `large-list control timeout must be an integer from 1000 through ${String(MAX_CONTROL_TIMEOUT_MS)}`,
    );
  }
  return timeout;
}

function resolveExecutable(path: string, cwd: string): string {
  const candidate = isAbsolute(path) ? path : join(cwd, path);
  let resolved: string;
  try {
    resolved = realpathSync(candidate);
  } catch (cause: unknown) {
    const detail = cause instanceof Error && cause.message.length > 0 ? cause.message : "missing";
    throw new Error(`large-list control executable is unavailable: ${detail}`, { cause });
  }
  let metadata;
  try {
    metadata = statSync(resolved);
  } catch (cause: unknown) {
    const detail =
      cause instanceof Error && cause.message.length > 0 ? cause.message : "unreadable";
    throw new Error(`large-list control executable cannot be inspected: ${detail}`, { cause });
  }
  if (!metadata.isFile()) throw new Error("large-list control executable must be a regular file");
  return resolved;
}

function defaultControlArguments(): readonly string[] {
  let loader: string;
  try {
    loader = require.resolve("tsx");
  } catch {
    throw new Error("large-list control requires the supported Node 22 TypeScript loader");
  }
  const script = fileURLToPath(new URL("./large-list-control.ts", import.meta.url));
  return Object.freeze(["--import", loader, script, "--sytui-large-list-control"]);
}

export function resolveLargeListControlBinding(
  options: LargeListControlProcessOptions = {},
): LargeListControlExecutableBinding {
  const cwd = realpathSync(options.controlCwd ?? process.cwd());
  const executable = resolveExecutable(options.controlExecutable ?? process.execPath, cwd);
  const argumentsList = options.controlArguments ?? defaultControlArguments();
  if (
    argumentsList.length === 0 ||
    argumentsList.some((argument) => typeof argument !== "string" || argument.length > 32_768) ||
    argumentsList.length > 128
  ) {
    throw new Error("large-list control executable arguments are malformed or unbounded");
  }
  return Object.freeze({
    arguments: Object.freeze([...argumentsList]),
    cwd,
    executable,
  });
}

function childError(cause: unknown): Error {
  if (cause instanceof Error && cause.message.length > 0) return cause;
  return new Error("large-list control process failed");
}

function appendOutput(
  current: string,
  chunk: Buffer | string,
  maximum: number,
  label: string,
): string {
  const next = `${current}${chunk.toString()}`;
  if (Buffer.byteLength(next, "utf8") > maximum) {
    throw new Error(`large-list control ${label} exceeded its bounded output limit`);
  }
  return next;
}

async function invokeControlProcess(
  request: LargeListControlProcessRequest,
  binding: LargeListControlExecutableBinding,
  timeoutMs: number,
): Promise<unknown> {
  const child: ChildProcessWithoutNullStreams = spawn(binding.executable, binding.arguments, {
    cwd: binding.cwd,
    env: {
      PATH: process.env.PATH ?? "",
      NODE_OPTIONS: "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise<unknown>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(new Error("large-list control process exceeded its bounded deadline"));
    }, timeoutMs);
    const fail = (cause: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(childError(cause));
    };
    child.stdout.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      try {
        stdout = appendOutput(stdout, chunk, MAX_CONTROL_OUTPUT_BYTES, "stdout");
      } catch (cause: unknown) {
        fail(cause);
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      try {
        stderr = appendOutput(stderr, chunk, MAX_CONTROL_ERROR_BYTES, "stderr");
      } catch (cause: unknown) {
        fail(cause);
      }
    });
    child.once("error", (cause: Error) => fail(cause));
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const detail = stderr.trim().slice(0, 512);
        reject(
          new Error(
            `large-list control process exited with ${signal ?? `status ${String(code)}`}${detail.length === 0 ? "" : `: ${detail}`}`,
          ),
        );
        return;
      }
      const lines = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length !== 1) {
        reject(new Error("large-list control process did not return exactly one JSON result"));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(lines[0] ?? "");
      } catch {
        reject(new Error("large-list control process returned malformed JSON"));
        return;
      }
      resolve(parsed);
    });
    child.stdin.once("error", (cause: Error) => fail(cause));
    try {
      child.stdin.end(`${JSON.stringify(request)}\n`);
    } catch (cause: unknown) {
      fail(cause);
    }
  });
}

function validateBinding(value: unknown, expected: LargeListControlExecutableBinding): void {
  if (!isRecord(value)) throw new Error("large-list control result is missing executable binding");
  const executable = readString(value, "executable", "large-list control executable binding");
  const cwd = readString(value, "cwd", "large-list control executable binding");
  const argumentsList = readArray(
    readProperty(value, "arguments", "large-list control executable binding"),
    "large-list control executable binding.arguments",
  );
  if (
    executable !== expected.executable ||
    cwd !== expected.cwd ||
    argumentsList.length !== expected.arguments.length ||
    argumentsList.some((argument, index) => argument !== expected.arguments[index])
  ) {
    throw new Error("large-list control result executable binding does not match its invocation");
  }
}

function validatePhaseEvidence(value: unknown, label: string): LargeListControlPhaseEvidence {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  const samples = readArray(readProperty(value, "samplesMicros", label), `${label}.samplesMicros`);
  if (samples.length > MAX_CONTROL_PHASE_SAMPLES) {
    throw new Error(`${label}.samplesMicros is unbounded`);
  }
  const samplesMicros = samples.map((sample, index) => {
    if (typeof sample !== "number" || !Number.isSafeInteger(sample) || sample < 0) {
      throw new Error(`${label}.samplesMicros[${String(index)}] is invalid`);
    }
    return sample;
  });
  const operationCount = boundedNonNegative(
    readInteger(value, "operationCount", label),
    `${label}.operationCount`,
    MAX_CONTROL_PHASE_SAMPLES,
  );
  const p50Micros = boundedNonNegative(
    readInteger(value, "p50Micros", label),
    `${label}.p50Micros`,
    Number.MAX_SAFE_INTEGER,
  );
  const p95Micros = boundedNonNegative(
    readInteger(value, "p95Micros", label),
    `${label}.p95Micros`,
    Number.MAX_SAFE_INTEGER,
  );
  const maxMicros = boundedNonNegative(
    readInteger(value, "maxMicros", label),
    `${label}.maxMicros`,
    Number.MAX_SAFE_INTEGER,
  );
  if (
    operationCount !== samplesMicros.length ||
    p50Micros !== percentile(samplesMicros, 0.5) ||
    p95Micros !== percentile(samplesMicros, 0.95) ||
    maxMicros !== percentile(samplesMicros, 1)
  ) {
    throw new Error(`${label} statistics do not match its raw samples`);
  }
  return Object.freeze({
    maxMicros,
    operationCount,
    p50Micros,
    p95Micros,
    samplesMicros: Object.freeze(samplesMicros),
  });
}

function validatePhases(
  value: unknown,
): Readonly<Record<LargeListControlPhase, LargeListControlPhaseEvidence>> {
  if (!isRecord(value)) throw new Error("large-list control result phases must be an object");
  return Object.freeze(
    Object.fromEntries(
      PHASES.map((phase) => [
        phase,
        validatePhaseEvidence(
          readProperty(value, phase, "large-list control result phases"),
          `phases.${phase}`,
        ),
      ]),
    ) as Record<LargeListControlPhase, LargeListControlPhaseEvidence>,
  );
}

function validateBounds(value: unknown, fixture: LargeListFixture): LargeListControlBounds {
  if (!isRecord(value)) throw new Error("large-list control result bounds must be an object");
  const bounds = {
    itemReads: boundedNonNegative(
      readInteger(value, "itemReads", "control bounds"),
      "itemReads",
      MAX_CONTROL_BOUNDS,
    ),
    keyReads: boundedNonNegative(
      readInteger(value, "keyReads", "control bounds"),
      "keyReads",
      MAX_CONTROL_BOUNDS,
    ),
    logicalRows: boundedPositive(
      readInteger(value, "logicalRows", "control bounds"),
      "logicalRows",
      MAX_CONTROL_BOUNDS,
    ),
    maxItemReadsPerOperation: boundedNonNegative(
      readInteger(value, "maxItemReadsPerOperation", "control bounds"),
      "maxItemReadsPerOperation",
      MAX_CONTROL_BOUNDS,
    ),
    maxKeyReadsPerOperation: boundedNonNegative(
      readInteger(value, "maxKeyReadsPerOperation", "control bounds"),
      "maxKeyReadsPerOperation",
      MAX_CONTROL_BOUNDS,
    ),
    maxMaterializedRows: boundedNonNegative(
      readInteger(value, "maxMaterializedRows", "control bounds"),
      "maxMaterializedRows",
      MAX_CONTROL_BOUNDS,
    ),
    maxRenderedRows: boundedNonNegative(
      readInteger(value, "maxRenderedRows", "control bounds"),
      "maxRenderedRows",
      MAX_CONTROL_BOUNDS,
    ),
  };
  if (bounds.logicalRows !== fixture.logicalRows) {
    throw new Error("large-list control bounds logical row count does not match the fixture");
  }
  if (
    bounds.maxMaterializedRows > 65_536 ||
    bounds.maxRenderedRows > 65_536 ||
    bounds.maxKeyReadsPerOperation > 65_536 ||
    bounds.maxItemReadsPerOperation > 65_536
  ) {
    throw new Error("large-list control bounds exceed the materialization limit");
  }
  return Object.freeze(bounds);
}

function validateMemory(value: unknown): LargeListControlMemoryEvidence {
  if (!isRecord(value)) throw new Error("large-list control result memory must be an object");
  const available = readBoolean(value, "available", "control memory");
  if (readString(value, "source", "control memory") !== "process-rss-includes-js-and-native") {
    throw new Error("large-list control memory source is unsupported");
  }
  const peakValue = readProperty(value, "peakBytes", "control memory");
  const peakBytes =
    peakValue === null
      ? null
      : boundedNonNegative(
          typeof peakValue === "number" && Number.isSafeInteger(peakValue) ? peakValue : Number.NaN,
          "control memory peakBytes",
          MAX_CONTROL_MEMORY_BYTES,
        );
  const samples = readArray(
    readProperty(value, "samplesBytes", "control memory"),
    "control memory samplesBytes",
  );
  if (samples.length > MAX_CONTROL_SAMPLES) {
    throw new Error("control memory samplesBytes is unbounded");
  }
  const samplesBytes = samples.map((sample, index) => {
    if (sample === null) return null;
    if (typeof sample !== "number" || !Number.isSafeInteger(sample) || sample < 0) {
      throw new Error(`control memory samplesBytes[${String(index)}] is invalid`);
    }
    return sample;
  });
  if (
    (available && peakBytes === null) ||
    (!available && (peakBytes !== null || samplesBytes.some((sample) => sample !== null)))
  ) {
    throw new Error("large-list control memory availability does not match its samples");
  }
  return Object.freeze({
    available,
    peakBytes,
    samplesBytes: Object.freeze(samplesBytes),
    source: "process-rss-includes-js-and-native",
  });
}

function validateEnvironment(value: unknown): BenchmarkEnvironment {
  const validated = validateContractValue("BenchmarkEnvironment", value);
  if (!validated.ok) {
    throw new Error(`large-list control environment is invalid: ${validated.error.code}`);
  }
  if (!isRecord(validated.value)) {
    throw new Error("large-list control environment is not an object");
  }
  return Object.freeze({
    architecture: readString(validated.value, "architecture", "control environment"),
    artifactHash: readString(validated.value, "artifactHash", "control environment"),
    clock: readString(validated.value, "clock", "control environment"),
    compiler: readString(validated.value, "compiler", "control environment"),
    cpu: readString(validated.value, "cpu", "control environment"),
    environmentId: readString(validated.value, "environmentId", "control environment"),
    memoryBytes: readInteger(validated.value, "memoryBytes", "control environment"),
    os: readString(validated.value, "os", "control environment"),
    powerPolicy: readString(validated.value, "powerPolicy", "control environment"),
    routeHash: readString(validated.value, "routeHash", "control environment"),
    runtime: readString(validated.value, "runtime", "control environment"),
  });
}

type ParsedControlResponse = Omit<LargeListControlRunReport, "frames"> & {
  readonly rawFrames: unknown;
};

function validateProcessResponse(
  value: unknown,
  request: LargeListControlProcessRequest,
  binding: LargeListControlExecutableBinding,
): ParsedControlResponse {
  if (!isRecord(value)) throw new Error("large-list control process returned a non-object result");
  if (readString(value, "kind", "large-list control result") !== "large-list-control-result") {
    throw new Error("large-list control process returned an unsupported result kind");
  }
  if (
    readString(value, "protocolRevision", "large-list control result") !==
    LARGE_LIST_CONTROL_PROTOCOL_REVISION
  ) {
    throw new Error("large-list control result protocol revision is stale or unsupported");
  }
  if (readString(value, "requestId", "large-list control result") !== request.requestId) {
    throw new Error("large-list control result request identity does not match its invocation");
  }
  if (readString(value, "fixtureDigest", "large-list control result") !== request.fixtureDigest) {
    throw new Error("large-list control result fixture digest is stale or mismatched");
  }
  if (
    readString(value, "operationsDigest", "large-list control result") !== request.operationsDigest
  ) {
    throw new Error("large-list control result operation digest is stale or mismatched");
  }
  validateBinding(readProperty(value, "executableBinding", "large-list control result"), binding);
  const adapterName = readString(value, "adapterName", "large-list control result");
  if (adapterName.trim().length === 0 || adapterName.length > 128) {
    throw new Error("large-list control result adapter name is invalid");
  }
  const fixtureValue = readProperty(value, "fixture", "large-list control result");
  if (!isRecord(fixtureValue)) throw new Error("large-list control result fixture is missing");
  const fixture = fixtureValue as LargeListFixture;
  validateLargeListFixture(fixture);
  if (fixtureDigest(fixture) !== request.fixtureDigest) {
    throw new Error("large-list control result fixture does not match its invocation");
  }
  const operations = boundedPositive(
    readInteger(value, "operations", "large-list control result"),
    "control operations",
    10_000,
  );
  const samples = boundedPositive(
    readInteger(value, "samples", "large-list control result"),
    "control samples",
    MAX_CONTROL_SAMPLES,
  );
  const warmup = boundedNonNegative(
    readInteger(value, "warmup", "large-list control result"),
    "control warmup",
    MAX_CONTROL_WARMUP,
  );
  if (
    operations !== request.operations.length ||
    samples !== request.samples ||
    warmup !== request.warmup
  ) {
    throw new Error("large-list control result run parameters do not match its invocation");
  }
  const phases = validatePhases(readProperty(value, "phases", "large-list control result"));
  const bounds = validateBounds(
    readProperty(value, "bounds", "large-list control result"),
    fixture,
  );
  const memory = validateMemory(readProperty(value, "memory", "large-list control result"));
  const rawFrames = readProperty(value, "frames", "large-list control result");
  return Object.freeze({
    adapterName,
    bounds,
    executableBinding: binding,
    environment: validateEnvironment(
      readProperty(value, "environment", "large-list control result"),
    ),
    fixture,
    frames: Object.freeze([]),
    memory,
    operations,
    phases,
    protocolRevision: LARGE_LIST_CONTROL_PROTOCOL_REVISION,
    requestId: request.requestId,
    rawFrames,
    samples,
    warmup,
  });
}

export async function runLargeListControlProcess(
  options: LargeListControlProcessRunOptions,
): Promise<LargeListControlProcessResult> {
  const fixture = snapshotFixture(options.fixture);
  const expectedOperations = largeListControlOperations(fixture);
  const operations = Object.freeze([...options.operations]);
  if (operations.length !== expectedOperations.length) {
    throw new Error("large-list control invocation operations do not match the fixture");
  }
  for (let index = 0; index < operations.length; index += 1) {
    const expected = expectedOperations[index];
    const actual = operations[index];
    if (
      expected === undefined ||
      actual === undefined ||
      serializeCanonicalJson(operationPayload(expected)) !==
        serializeCanonicalJson(operationPayload(actual))
    ) {
      throw new Error("large-list control invocation operations are stale or mismatched");
    }
  }
  const samples = boundedPositive(
    options.samples,
    "large-list control samples",
    MAX_CONTROL_SAMPLES,
  );
  const warmup = boundedNonNegative(
    options.warmup,
    "large-list control warmup",
    MAX_CONTROL_WARMUP,
  );
  const binding = resolveLargeListControlBinding(options);
  const request: LargeListControlProcessRequest = Object.freeze({
    kind: "large-list-control",
    protocolRevision: LARGE_LIST_CONTROL_PROTOCOL_REVISION,
    requestId: requestId(
      fixture,
      operations,
      binding,
      samples,
      warmup,
      options.sampleResources,
      options.environment,
    ),
    fixture,
    operations,
    fixtureDigest: fixtureDigest(fixture),
    operationsDigest: operationsDigest(operations),
    samples,
    warmup,
    sampleResources: options.sampleResources,
    executableBinding: binding,
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  const response = await invokeControlProcess(
    request,
    binding,
    boundedControlTimeout(options.controlTimeoutMs),
  );
  const parsed = validateProcessResponse(response, request, binding);
  const { rawFrames, ...report } = parsed;
  const frames = await validateFramesThroughAdapter(rawFrames, parsed.fixture);
  const validatedReport = Object.freeze({ ...report, frames });
  validateControlMeasurements(validatedReport, parsed.fixture, request.sampleResources);
  return Object.freeze({
    binding,
    report: validatedReport,
    requestId: request.requestId,
  });
}

async function validateFramesThroughAdapter(
  frames: unknown,
  fixture: LargeListFixture,
): Promise<readonly LargeListControlFrame[]> {
  const adapter = {
    boundary: "native-frame" as const,
    controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
    fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
    name: "external-process-validation",
    run: (): unknown => frames,
  };
  return runLargeListControlAdapter(adapter, fixture);
}

function expectedMaximumMaterializedRows(fixture: LargeListFixture): number {
  return (
    Math.max(
      fixture.initialViewport.rows,
      ...fixture.resizeStorm.map((viewport) => viewport.rows),
    ) /
      fixture.rowHeight +
    fixture.overscan * 2
  );
}

function validateControlMeasurements(
  report: LargeListControlRunReport,
  fixture: LargeListFixture,
  sampleResources: boolean,
): void {
  const expectedCounts: Readonly<Record<LargeListControlPhase, number>> = {
    moves: fixture.selectionMoves,
    "pointer-jump": 1,
    "resize-storm": fixture.resizeStorm.length,
    streaming: fixture.streamUpdates,
  };
  for (const phase of PHASES) {
    if (report.phases[phase].operationCount !== expectedCounts[phase]) {
      throw new Error(`large-list control phase ${phase} does not cover the fixture operations`);
    }
  }
  if (
    report.memory.samplesBytes.length !== report.samples ||
    report.memory.available !== report.memory.samplesBytes.some((sample) => sample !== null) ||
    report.memory.available !== sampleResources
  ) {
    throw new Error("large-list control memory samples do not cover measured samples");
  }
  const minimumRows = Math.ceil(expectedMaximumMaterializedRows(fixture));
  if (
    report.bounds.maxMaterializedRows < minimumRows ||
    report.bounds.maxRenderedRows < minimumRows ||
    report.bounds.maxKeyReadsPerOperation < minimumRows ||
    report.bounds.maxItemReadsPerOperation < minimumRows ||
    report.bounds.keyReads < report.bounds.maxKeyReadsPerOperation ||
    report.bounds.itemReads < report.bounds.maxItemReadsPerOperation
  ) {
    throw new Error("large-list control measurements do not prove bounded row and read work");
  }
}

function nativeHandle(node: number): SliceHandle {
  return { generation: 1n, node: BigInt(node), session: 1n };
}

function nativeText(value: string): SlicePropertyValue {
  return { kind: "text", value };
}

function nativeStyle(handle: SliceHandle, name: string, value: SlicePropertyValue): SliceMutation {
  return { handle, kind: "set-style", name, value };
}

function nativeBatch(operations: readonly SliceMutation[], transaction: number): Uint8Array {
  return encodeSliceMutationBatch({
    operations: Object.freeze([
      ...operations,
      { kind: "commit", transaction: BigInt(transaction) },
    ]),
    revision: SLICE_PROTOCOL_REVISION,
  });
}

function nativeFrameWitness(frame: NativeFrameSnapshot): LargeListNativeFrameWitness {
  return Object.freeze({
    cells: Object.freeze(
      frame.cells.map((cell): LargeListNativeFrameCell => {
        switch (cell.kind) {
          case "empty":
            return Object.freeze({ headOffset: null, kind: "empty", spanId: null });
          case "head":
            if (cell.spanId === null) throw new Error("external native frame head has no span ID");
            return Object.freeze({ headOffset: null, kind: "head", spanId: cell.spanId });
          case "continuation":
            if (cell.spanId === null || cell.headOffset === null) {
              throw new Error("external native frame continuation is incomplete");
            }
            return Object.freeze({
              headOffset: cell.headOffset,
              kind: "continuation",
              spanId: cell.spanId,
            });
        }
      }),
    ),
    columns: frame.columns,
    cursor: frame.cursor === null ? null : Object.freeze({ ...frame.cursor }),
    frameId: frame.frameHash,
    rows: frame.rows,
    spans: Object.freeze(
      frame.spans.map((span) =>
        Object.freeze({
          column: span.column,
          id: span.id,
          row: span.row,
          sourceEnd: span.sourceEnd,
          sourceNode: span.sourceNode,
          sourceStart: span.sourceStart,
          styleId: span.styleId,
          text: span.text,
          width: span.width,
        }),
      ),
    ),
  });
}

function visibleRows(
  state: ControlState,
  fixture: LargeListFixture,
): readonly LargeListControlRow[] {
  const visibleCount = Math.max(1, Math.ceil(state.viewport.rows / fixture.rowHeight));
  const visibleEnd = Math.min(fixture.logicalRows, state.activeIndex + visibleCount);
  const start = Math.max(0, state.activeIndex - fixture.overscan);
  const end = Math.min(fixture.logicalRows, visibleEnd + fixture.overscan);
  const rows: LargeListControlRow[] = [];
  for (let index = start; index < end; index += 1) {
    rows.push({
      index,
      key: `row-${String(index)}`,
      text: `row ${String(index)} update ${String(state.streamRevision)}`,
    });
  }
  return Object.freeze(rows);
}

function visibleBounds(
  state: ControlState,
  fixture: LargeListFixture,
): Readonly<{ start: number; end: number }> {
  const visibleCount = Math.max(1, Math.ceil(state.viewport.rows / fixture.rowHeight));
  return Object.freeze({
    end: Math.min(fixture.logicalRows, state.activeIndex + visibleCount),
    start: Math.min(state.activeIndex, fixture.logicalRows),
  });
}

function textFor(
  state: ControlState,
  fixture: LargeListFixture,
  rows: readonly LargeListControlRow[],
): string {
  const bounds = visibleBounds(state, fixture);
  return [
    `jump to row ${String(fixture.pointerJump)}`,
    `active row ${String(state.activeIndex)}`,
    ...rows
      .filter((row) => row.index >= bounds.start && row.index < bounds.end)
      .map((row) => `${row.index === state.activeIndex ? ">" : " "} ${row.text}`),
  ].join("\n");
}

function semanticPayload(
  state: ControlState,
  fixture: LargeListFixture,
  rows: readonly LargeListControlRow[],
): JsonValue {
  const bounds = visibleBounds(state, fixture);
  return {
    activeIndex: state.activeIndex,
    listValue: `${String(bounds.start + 1)}-${String(bounds.end)} of ${String(fixture.logicalRows)}`,
    rows: rows.map((row) => ({ index: row.index, key: row.key, text: row.text })),
    statusValue: String(state.activeIndex),
    streamRevision: state.streamRevision,
    viewport: { columns: state.viewport.columns, rows: state.viewport.rows },
  };
}

function frameFromNative(
  state: ControlState,
  fixture: LargeListFixture,
  operation: string,
  rows: readonly LargeListControlRow[],
  nativeFrame: NativeFrameSnapshot,
): LargeListControlFrame {
  const bounds = visibleBounds(state, fixture);
  const native = nativeFrameWitness(nativeFrame);
  const text = textFor(state, fixture, rows);
  const frameData: LargeListControlFrameData = Object.freeze({
    activeIndex: state.activeIndex,
    materializedRows: rows.length,
    nativeFrame: native,
    operation,
    rows,
    streamRevision: state.streamRevision,
    text,
    viewport: state.viewport,
    visibleEnd: bounds.end,
    visibleStart: bounds.start,
  });
  return Object.freeze({
    ...frameData,
    frameHash: largeListFrameHash(frameData),
    nativeFrameHash: largeListNativeFrameHash(native),
    semanticHash: sha256Text(serializeCanonicalJson(semanticPayload(state, fixture, rows))),
    textHash: largeListTextHash(text),
  });
}

class ExternalNativeControlSession {
  readonly #fixture: LargeListFixture;
  readonly #session: NativeSessionHandle;
  readonly #maxRows: number;
  #transaction = 1;
  #initialized = false;

  constructor(fixture: LargeListFixture) {
    this.#fixture = fixture;
    this.#session = createNativeSession({ headless: true });
    const maximum = [fixture.initialViewport, ...fixture.resizeStorm].reduce(
      (maximumRows, viewport) => {
        const visibleCount = Math.max(1, Math.ceil(viewport.rows / fixture.rowHeight));
        return Math.max(
          maximumRows,
          Math.min(fixture.logicalRows, visibleCount + fixture.overscan * 2),
        );
      },
      0,
    );
    this.#maxRows = maximum;
  }

  async commit(
    state: ControlState,
    rows: readonly LargeListControlRow[],
  ): Promise<NativeFrameSnapshot> {
    const root = nativeHandle(1);
    const operations: SliceMutation[] = [];
    if (!this.#initialized) {
      operations.push(
        { handle: root, kind: "create-root" },
        {
          handle: nativeHandle(2),
          kind: "create-text",
          parent: root,
          text: `jump to row ${String(this.#fixture.pointerJump)}`,
        },
        {
          handle: nativeHandle(3),
          kind: "create-text",
          parent: root,
          text: `active row ${String(state.activeIndex)}`,
        },
      );
      for (let index = 0; index < this.#maxRows; index += 1) {
        const row = rows[index];
        operations.push({
          handle: nativeHandle(index + 4),
          kind: "create-text",
          parent: root,
          text:
            row === undefined ? " " : `${row.index === state.activeIndex ? ">" : " "} ${row.text}`,
        });
      }
      this.#initialized = true;
    } else {
      operations.push(
        {
          handle: nativeHandle(2),
          kind: "set-text",
          text: `jump to row ${String(this.#fixture.pointerJump)}`,
        },
        {
          handle: nativeHandle(3),
          kind: "set-text",
          text: `active row ${String(state.activeIndex)}`,
        },
      );
      for (let index = 0; index < this.#maxRows; index += 1) {
        const row = rows[index];
        operations.push({
          handle: nativeHandle(index + 4),
          kind: "set-text",
          text:
            row === undefined ? " " : `${row.index === state.activeIndex ? ">" : " "} ${row.text}`,
        });
      }
    }
    operations.push(
      nativeStyle(root, "direction", nativeText("column")),
      nativeStyle(root, "overflow", nativeText("clip")),
      nativeStyle(root, "width", nativeText(`cells:${String(state.viewport.columns)}`)),
      nativeStyle(root, "height", nativeText(`cells:${String(state.viewport.rows)}`)),
    );
    const transaction = this.#transaction;
    this.#transaction += 1;
    const context = Object.freeze({
      columns: state.viewport.columns,
      frame: String(transaction),
      rootEpoch: String(transaction),
      rows: state.viewport.rows,
      sceneRevision: String(transaction),
      sessionGeneration: "1",
    });
    const commitWithContext = this.#session.commitWithContext;
    if (commitWithContext === undefined)
      throw new Error("external native control lacks commit context");
    const acknowledgement = commitWithContext.call(
      this.#session,
      nativeBatch(operations, transaction),
      context,
    );
    if (!acknowledgement.accepted)
      throw new Error("external native control commit was not accepted");
    if (this.#session.waitForCommit !== undefined) {
      if (!this.#session.waitForCommit(acknowledgement.transaction)) {
        throw new Error("external native control commit did not complete");
      }
    } else {
      for (let turn = 0; turn < 100_000; turn += 1) {
        if ((this.#session.pendingReadyEvents?.() ?? this.#session.pendingEvents()) > 0) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (turn === 99_999) throw new Error("external native control commit did not become ready");
      }
    }
    const event = this.#session
      .drainEvents(128)
      .find((candidate) => candidate.transaction === acknowledgement.transaction);
    const nativeFrame = event?.applied?.nativeFrame;
    if (nativeFrame === undefined)
      throw new Error("external native control did not publish a native frame");
    while (this.#session.pendingOutput() > 0) {
      const amount = Math.min(this.#session.pendingOutput(), 4_194_304);
      if (amount <= 0 || this.#session.drainOutput(amount).byteLength === 0) {
        throw new Error("external native control output did not drain");
      }
    }
    return nativeFrame;
  }

  dispose(): void {
    this.#session.dispose();
  }
}

function updateState(
  state: ControlState,
  operation: LargeListControlOperation,
  fixture: LargeListFixture,
): ControlState {
  switch (operation.kind) {
    case "stream":
      return Object.freeze({ ...state, streamRevision: operation.revision });
    case "move":
      return Object.freeze({
        ...state,
        activeIndex: Math.min(fixture.logicalRows - 1, state.activeIndex + operation.delta),
      });
    case "pointer-jump":
      return Object.freeze({ ...state, activeIndex: operation.index });
    case "resize":
      return Object.freeze({ ...state, viewport: operation.viewport });
  }
}

async function runControlScenario(
  session: ExternalNativeControlSession,
  fixture: LargeListFixture,
  operations: readonly LargeListControlOperation[],
  counters: MutableReadCounters,
  bounds: MutableControlBounds,
  captureFrames: boolean,
): Promise<ControlSampleRun> {
  const timings = emptyTimings();
  const frames: LargeListControlFrame[] = [];
  let state: ControlState = Object.freeze({
    activeIndex: 0,
    streamRevision: 0,
    viewport: fixture.initialViewport,
  });
  const initialRows = visibleRows(state, fixture);
  counters.keyReads += initialRows.length;
  counters.itemReads += initialRows.length;
  bounds.maxMaterializedRows = Math.max(bounds.maxMaterializedRows, initialRows.length);
  bounds.maxRenderedRows = Math.max(bounds.maxRenderedRows, initialRows.length);
  const initialNative = await session.commit(state, initialRows);
  if (captureFrames) {
    frames.push(frameFromNative(state, fixture, "initial", initialRows, initialNative));
  }
  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index];
    if (operation === undefined) throw new Error("external control operation is missing");
    const phase = phaseFor(operation);
    const started = performance.now();
    state = updateState(state, operation, fixture);
    const rows = visibleRows(state, fixture);
    counters.keyReads += rows.length;
    counters.itemReads += rows.length;
    bounds.maxMaterializedRows = Math.max(bounds.maxMaterializedRows, rows.length);
    bounds.maxRenderedRows = Math.max(bounds.maxRenderedRows, rows.length);
    bounds.maxKeyReadsPerOperation = Math.max(bounds.maxKeyReadsPerOperation, rows.length);
    bounds.maxItemReadsPerOperation = Math.max(bounds.maxItemReadsPerOperation, rows.length);
    const native = await session.commit(state, rows);
    timings[phase].push(Math.max(0, Math.round((performance.now() - started) * 1000)));
    const checkpoint =
      (operation.kind === "stream" && operation.revision === fixture.streamUpdates) ||
      (operation.kind === "move" && index === fixture.streamUpdates + fixture.selectionMoves - 1) ||
      operation.kind === "pointer-jump" ||
      operation.kind === "resize";
    if (captureFrames && checkpoint) {
      frames.push(frameFromNative(state, fixture, operationName(operation, index), rows, native));
    }
  }
  return Object.freeze({
    frames: Object.freeze(frames),
    timings: Object.freeze({
      moves: Object.freeze(timings.moves),
      "pointer-jump": Object.freeze(timings["pointer-jump"]),
      "resize-storm": Object.freeze(timings["resize-storm"]),
      streaming: Object.freeze(timings.streaming),
    }),
  });
}

async function runExternalControl(
  request: LargeListControlProcessRequest,
): Promise<LargeListControlRunReport> {
  const environment = createBenchmarkEnvironment(request.environment);
  const session = new ExternalNativeControlSession(request.fixture);
  const counters: MutableReadCounters = { itemReads: 0, keyReads: 0 };
  const bounds: MutableControlBounds = {
    itemReads: 0,
    keyReads: 0,
    maxItemReadsPerOperation: 0,
    maxKeyReadsPerOperation: 0,
    maxMaterializedRows: 0,
    maxRenderedRows: 0,
  };
  const phaseTimings = emptyTimings();
  const memorySamples: Array<number | null> = [];
  let frames: readonly LargeListControlFrame[] = Object.freeze([]);
  try {
    for (let index = 0; index < request.warmup; index += 1) {
      await runControlScenario(
        session,
        request.fixture,
        request.operations,
        counters,
        bounds,
        false,
      );
    }
    for (let index = 0; index < request.samples; index += 1) {
      const before = request.sampleResources ? process.memoryUsage().rss : null;
      const sample = await runControlScenario(
        session,
        request.fixture,
        request.operations,
        counters,
        bounds,
        index === 0,
      );
      const after = request.sampleResources ? process.memoryUsage().rss : null;
      memorySamples.push(request.sampleResources ? Math.max(before ?? 0, after ?? 0) : null);
      if (index === 0) frames = sample.frames;
      for (const phase of PHASES) phaseTimings[phase].push(...sample.timings[phase]);
    }
  } finally {
    session.dispose();
  }
  const phases = Object.fromEntries(
    PHASES.map((phase) => [phase, phaseEvidence(phaseTimings[phase])]),
  ) as Record<LargeListControlPhase, LargeListControlPhaseEvidence>;
  const availableMemory = memorySamples.some((sample) => sample !== null);
  return Object.freeze({
    adapterName: LARGE_LIST_CONTROL_EXECUTABLE_NAME,
    bounds: Object.freeze({
      ...bounds,
      itemReads: counters.itemReads,
      keyReads: counters.keyReads,
      logicalRows: request.fixture.logicalRows,
    }),
    environment,
    executableBinding: request.executableBinding,
    fixture: request.fixture,
    frames,
    memory: Object.freeze({
      available: availableMemory,
      peakBytes: availableMemory
        ? Math.max(...memorySamples.filter((sample): sample is number => sample !== null))
        : null,
      samplesBytes: Object.freeze(memorySamples),
      source: "process-rss-includes-js-and-native" as const,
    }),
    operations: request.operations.length,
    phases: Object.freeze(phases),
    protocolRevision: LARGE_LIST_CONTROL_PROTOCOL_REVISION,
    requestId: request.requestId,
    samples: request.samples,
    warmup: request.warmup,
  });
}

function parseControlRequest(value: unknown): LargeListControlProcessRequest {
  if (!isRecord(value)) throw new Error("large-list control request must be an object");
  if (readString(value, "kind", "large-list control request") !== "large-list-control") {
    throw new Error("large-list control request kind is unsupported");
  }
  if (
    readString(value, "protocolRevision", "large-list control request") !==
    LARGE_LIST_CONTROL_PROTOCOL_REVISION
  ) {
    throw new Error("large-list control request protocol revision is unsupported");
  }
  const fixtureValue = readProperty(value, "fixture", "large-list control request");
  if (!isRecord(fixtureValue)) throw new Error("large-list control request fixture is missing");
  const fixture = fixtureValue as LargeListFixture;
  validateLargeListFixture(fixture);
  const operationsValue = readArray(
    readProperty(value, "operations", "large-list control request"),
    "large-list control request operations",
  );
  const operations = operationsValue as readonly LargeListControlOperation[];
  const bindingValue = readProperty(value, "executableBinding", "large-list control request");
  if (!isRecord(bindingValue)) throw new Error("large-list control request binding is missing");
  const binding: LargeListControlExecutableBinding = Object.freeze({
    arguments: Object.freeze(
      readArray(
        readProperty(bindingValue, "arguments", "control request binding"),
        "control request arguments",
      ).map((argument, index) => {
        if (typeof argument !== "string")
          throw new Error(`control request argument ${String(index)} is invalid`);
        return argument;
      }),
    ),
    cwd: readString(bindingValue, "cwd", "control request binding"),
    executable: readString(bindingValue, "executable", "control request binding"),
  });
  const request: LargeListControlProcessRequest = Object.freeze({
    executableBinding: binding,
    fixture,
    fixtureDigest: readString(value, "fixtureDigest", "large-list control request"),
    kind: "large-list-control",
    operations,
    operationsDigest: readString(value, "operationsDigest", "large-list control request"),
    protocolRevision: LARGE_LIST_CONTROL_PROTOCOL_REVISION,
    requestId: readString(value, "requestId", "large-list control request"),
    sampleResources: readBoolean(value, "sampleResources", "large-list control request"),
    samples: boundedPositive(
      readInteger(value, "samples", "large-list control request"),
      "control request samples",
      MAX_CONTROL_SAMPLES,
    ),
    warmup: boundedNonNegative(
      readInteger(value, "warmup", "large-list control request"),
      "control request warmup",
      MAX_CONTROL_WARMUP,
    ),
    ...(readProperty(value, "environment", "large-list control request") === undefined
      ? {}
      : {
          environment: readProperty(
            value,
            "environment",
            "large-list control request",
          ) as BenchmarkEnvironmentOptions,
        }),
  });
  if (
    request.fixtureDigest !== fixtureDigest(fixture) ||
    request.operationsDigest !== operationsDigest(operations)
  ) {
    throw new Error("large-list control request digests do not match its payload");
  }
  if (
    request.requestId !==
    requestId(
      fixture,
      operations,
      binding,
      request.samples,
      request.warmup,
      request.sampleResources,
      request.environment,
    )
  ) {
    throw new Error("large-list control request identity does not match its payload");
  }
  const expectedOperations = largeListControlOperations(fixture);
  if (
    operations.length !== expectedOperations.length ||
    operations.some((operation, index) => {
      const expected = expectedOperations[index];
      return (
        expected === undefined ||
        serializeCanonicalJson(operationPayload(operation)) !==
          serializeCanonicalJson(operationPayload(expected))
      );
    })
  ) {
    throw new Error("large-list control request operations do not match its fixture");
  }
  return request;
}

async function runControlProcessMain(): Promise<void> {
  let input = "";
  for await (const chunk of process.stdin as AsyncIterable<Uint8Array>) {
    input += new TextDecoder().decode(chunk);
    if (Buffer.byteLength(input, "utf8") > MAX_CONTROL_OUTPUT_BYTES) {
      throw new Error("large-list control request exceeded its bounded input limit");
    }
  }
  const lines = input
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length !== 1) throw new Error("large-list control request must contain one JSON line");
  const request = parseControlRequest(JSON.parse(lines[0] ?? ""));
  const report = await runExternalControl(request);
  process.stdout.write(
    `${JSON.stringify({
      adapterName: report.adapterName,
      bounds: report.bounds,
      executableBinding: request.executableBinding,
      environment: report.environment,
      fixture: report.fixture,
      fixtureDigest: request.fixtureDigest,
      frames: report.frames,
      kind: "large-list-control-result",
      memory: report.memory,
      operations: report.operations,
      operationsDigest: request.operationsDigest,
      phases: report.phases,
      protocolRevision: report.protocolRevision,
      requestId: request.requestId,
      samples: report.samples,
      warmup: report.warmup,
    })}\n`,
  );
}

if (process.argv.includes("--sytui-large-list-control")) {
  void runControlProcessMain().catch((cause: unknown) => {
    const detail =
      cause instanceof Error && cause.message.length > 0
        ? cause.message
        : "unknown control failure";
    process.stderr.write(`${detail}\n`);
    process.exitCode = 1;
  });
}
