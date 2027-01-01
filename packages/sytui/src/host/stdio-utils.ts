import type {
  StdioInputStream,
  StdioOutputStream,
  StdioProcessSignal,
  StdioSignalSource,
  StdioJobControlSignalSource,
  StdioTerminalOptions,
} from "./stdio.ts";
import { omitUndefined } from "../runtime/optional.ts";
import type { InputArrivalRange, NodeTerminalHandleReadResult } from "./host-node-contracts.ts";
import { resolveStdioProcessSignals } from "./stdio-signals.ts";
import type { StdioTerminalMode } from "./stdio-mode.ts";
import {
  inputRemainderByteLength,
  takeInputBytes,
  toInputRemainder,
  type InputRemainder,
} from "./input-remainder.ts";
import type { ModeLeaseError, ModeRestoreReport } from "./mode-lease.ts";

export const MAX_INPUT_CHUNK_BYTES = 65_536;
export const MAX_QUEUED_INPUT_BYTES = 4_194_304;
const MAX_CLEANUP_REASON_LENGTH = 512;

/** A parser uses the range containing a sequence's first byte as its arrival witness. */
const INPUT_ARRIVAL_RANGES = Symbol("sytui.input-arrival-ranges");
const EMPTY_INPUT_ARRIVAL_RANGES: readonly InputArrivalRange[] = Object.freeze([]);

type InputArrivalRangesCarrier = {
  readonly [INPUT_ARRIVAL_RANGES]?: readonly InputArrivalRange[];
};

export interface QueuedInput {
  readonly outcome: "input";
  readonly input: Uint8Array;
  readonly remainder: InputRemainder;
  readonly remainderArrivalRanges: readonly InputArrivalRange[];
  readonly retainedBytes: number;
}

export type QueuedRead =
  | Exclude<NodeTerminalHandleReadResult, { readonly outcome: "input" }>
  | QueuedInput;

export type CleanupStage = "detach" | "mode" | "open" | "output" | "pause" | "raw";

export interface CleanupFailure {
  readonly cause: unknown;
  readonly stage: CleanupStage;
}

export function supportedSignals(source: StdioSignalSource): readonly StdioProcessSignal[] {
  return resolveStdioProcessSignals(source.supportedSignals);
}

export function enabledModes(
  modes: StdioTerminalOptions["modes"],
  outputIsTTY: boolean,
): readonly StdioTerminalMode[] {
  if (!outputIsTTY) return Object.freeze([]);
  const enabled: StdioTerminalMode[] = [];
  if (modes?.alternateScreen === true) enabled.push("alternateScreen");
  if (modes?.cursor === true) enabled.push("cursor");
  if (modes?.mouse === true) enabled.push("mouse");
  if (modes?.bracketedPaste === true) enabled.push("bracketedPaste");
  return Object.freeze(enabled);
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function toInputRemainderValue(value: unknown): InputRemainder | null {
  if (typeof value === "string" || value instanceof Uint8Array) return toInputRemainder(value);
  if (value instanceof ArrayBuffer) return toInputRemainder(new Uint8Array(value));
  return null;
}

export function inputArrivalRanges(input: Uint8Array): readonly InputArrivalRange[] {
  const carrier = input as Uint8Array & InputArrivalRangesCarrier;
  return carrier[INPUT_ARRIVAL_RANGES] ?? EMPTY_INPUT_ARRIVAL_RANGES;
}

export function inputArrivalRange(
  byteLength: number,
  sequenceStartArrival: bigint,
  arrivedAtMs?: number,
  quietUntilMs?: number,
): readonly InputArrivalRange[] {
  if (byteLength === 0) return EMPTY_INPUT_ARRIVAL_RANGES;
  const range = { start: 0, end: byteLength, sequenceStartArrival };
  return Object.freeze([Object.freeze(omitUndefined({ ...range, arrivedAtMs, quietUntilMs }))]);
}

/** One input holding `inputs` in order, each keeping the arrival ranges it was admitted with. */
export function mergeAdmittedInputs(inputs: readonly Uint8Array[]): Uint8Array {
  const merged = concatBytes(inputs);
  const ranges: InputArrivalRange[] = [];
  let offset = 0;
  for (const input of inputs) {
    for (const range of inputArrivalRanges(input)) {
      ranges.push(
        Object.freeze({ ...range, start: range.start + offset, end: range.end + offset }),
      );
    }
    offset += input.byteLength;
  }
  return withArrivalRanges(merged, Object.freeze(ranges));
}

/** Gives `input`, which has none yet, its arrival ranges. */
export function withArrivalRanges(
  input: Uint8Array,
  ranges: readonly InputArrivalRange[],
): Uint8Array {
  Object.defineProperty(input, INPUT_ARRIVAL_RANGES, { value: ranges });
  return input;
}

/** A view of a part of an admitted input, which keeps its arrival ranges. */
export function sliceAdmittedInput(input: Uint8Array, start: number, end: number): Uint8Array {
  const [, fromStart] = splitInputArrivalRanges(inputArrivalRanges(input), start);
  const [ranges] = splitInputArrivalRanges(fromStart, end - start);
  return withArrivalRanges(input.subarray(start, end), ranges);
}

export function admittedInput(
  input: InputRemainder,
  arrivalRanges: readonly InputArrivalRange[],
  retainedBytes: number = inputRemainderByteLength(input, MAX_QUEUED_INPUT_BYTES),
): QueuedInput | null {
  const taken = takeInputBytes(input, MAX_INPUT_CHUNK_BYTES, retainedBytes);
  if (taken.bytes.byteLength === 0) return null;
  const [admittedRanges, remainderArrivalRanges] = splitInputArrivalRanges(
    arrivalRanges,
    taken.bytes.byteLength,
  );
  withArrivalRanges(taken.bytes, admittedRanges);
  return Object.freeze({
    outcome: "input" as const,
    input: taken.bytes,
    remainder: taken.remainder,
    remainderArrivalRanges,
    retainedBytes,
  });
}

function splitInputArrivalRanges(
  ranges: readonly InputArrivalRange[],
  consumedBytes: number,
): readonly [readonly InputArrivalRange[], readonly InputArrivalRange[]] {
  const inputRanges: InputArrivalRange[] = [];
  const remainderRanges: InputArrivalRange[] = [];
  for (const range of ranges) {
    const inputEnd = Math.min(range.end, consumedBytes);
    if (range.start < inputEnd) {
      inputRanges.push(inputEnd === range.end ? range : Object.freeze({ ...range, end: inputEnd }));
    }
    const remainderStart = Math.max(range.start, consumedBytes);
    if (remainderStart < range.end) {
      remainderRanges.push(
        Object.freeze({
          ...range,
          start: remainderStart - consumedBytes,
          end: range.end - consumedBytes,
        }),
      );
    }
  }
  return Object.freeze([Object.freeze(inputRanges), Object.freeze(remainderRanges)]);
}

export function providedBoolean(value: unknown, fallback: boolean): boolean {
  return value === undefined ? fallback : value === true;
}

export function streamIsTTY(stream: StdioInputStream | StdioOutputStream): boolean {
  try {
    return stream.isTTY === true;
  } catch {
    // A throwing getter on a hostile stream counts as not a TTY.
    return false;
  }
}

export function streamIsRaw(stream: StdioInputStream): boolean {
  try {
    return stream.isRaw === true;
  } catch {
    // A throwing getter on a hostile stream counts as not raw.
    return false;
  }
}

export function asJobControlSignalSource(
  value: StdioSignalSource,
): StdioJobControlSignalSource | null {
  const on = Reflect.get(value, "on");
  const removeListener = Reflect.get(value, "removeListener");
  if (typeof on !== "function" || typeof removeListener !== "function") return null;
  return Object.freeze({
    on: (event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown =>
      Reflect.apply(on, value, [event, listener]),
    removeListener: (event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown =>
      Reflect.apply(removeListener, value, [event, listener]),
  });
}

export function recordCleanupFailure(
  failures: CleanupFailure[],
  stage: CleanupStage,
  operation: () => unknown,
): void {
  try {
    const cause = operation();
    if (cause !== undefined) failures.push({ cause, stage });
  } catch (cause: unknown) {
    failures.push({ cause, stage });
  }
}

export function describeCleanupFailures(failures: readonly CleanupFailure[]): string {
  const details = failures
    .map(({ cause, stage }) => `${stage}: ${describeCause(cause)}`)
    .join("; ");
  const reason = `stdio terminal cleanup failed: ${details}`;
  return reason.length <= MAX_CLEANUP_REASON_LENGTH
    ? reason
    : `${reason.slice(0, MAX_CLEANUP_REASON_LENGTH - 3)}...`;
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return "operation failed";
}

export function modeReportError(report: ModeRestoreReport): Error {
  const details = report.errors.map((error: ModeLeaseError) => error.message).join("; ");
  return new Error(details.length > 0 ? details : "mode restoration failed");
}

export function describeModeReport(prefix: string, report: ModeRestoreReport): string {
  const details = report.errors.map((error: ModeLeaseError) => error.message).join("; ");
  return details.length > 0 ? `${prefix}: ${details}` : prefix;
}
