import type { StyleEnvironment } from "@sytui/core";
import type {
  NativeAppliedCommit,
  NativeOutputChunk,
  NativeOutputWatermark,
  NativeSessionHandle,
} from "@sytui/host-node";
import { assertNativeOutputReceipt, type NativeOutputHandler } from "./native-output-boundary.ts";
import { assertNativeOutputAuthority } from "./native-output-authority.ts";

const ESC = 0x1b;
const CSI = 0x5b;
const SGR = 0x6d;
const TEXT_ENCODER = new TextEncoder();
const MAX_NATIVE_OUTPUT_RECORD_BYTES = 4 * 1024 * 1024;

const ANSI16_RGB: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [92, 92, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];
const XTERM_LEVELS = [0, 95, 135, 175, 215, 255] as const;

type NativeFramedSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "peekOutputWithProvenance" | "drainOutputWithProvenance">>;

export function nativeOutputWatermark(applied: NativeAppliedCommit): NativeOutputWatermark {
  if (applied.frame === undefined || applied.frame.length === 0) {
    throw new Error("native applied commit is missing its frame correlation");
  }
  return Object.freeze({
    transaction: applied.transaction,
    frame: applied.frame,
    rootEpoch: applied.rootEpoch,
  });
}

/** Adapt native truecolor SGR to the host's negotiated style environment. */
export function adaptNativeOutput(bytes: Uint8Array, environment: StyleEnvironment): Uint8Array {
  const noColor = environment.noColor === true || environment.colorDepth === "monochrome";
  const depth = noColor ? "monochrome" : (environment.colorDepth ?? "truecolor");
  if (depth === "truecolor") return bytes;

  const output: number[] = [];
  let changed = false;
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (bytes[offset] !== ESC || bytes[offset + 1] !== CSI) {
      output.push(bytes[offset] ?? 0);
      offset += 1;
      continue;
    }
    const end = csiEnd(bytes, offset + 2);
    if (end === null || bytes[end] !== SGR) {
      output.push(bytes[offset] ?? 0, bytes[offset + 1] ?? 0);
      offset += 2;
      continue;
    }
    const payload = decodeAscii(bytes, offset + 2, end);
    const replacement = payload === null ? null : adaptSgr(payload, depth);
    if (replacement === null) {
      for (let index = offset; index <= end; index += 1) output.push(bytes[index] ?? 0);
    } else {
      output.push(ESC, CSI, ...TEXT_ENCODER.encode(replacement), SGR);
      changed = true;
    }
    offset = end + 1;
  }
  return changed ? Uint8Array.from(output) : bytes;
}

export async function drainNativeFacadeOutput(options: {
  readonly onOutput: NativeOutputHandler | undefined;
  readonly outputSequence: number;
  readonly session: NativeSessionHandle | null;
  readonly setOutputSequence: (sequence: number) => void;
  readonly styleEnvironment: StyleEnvironment;
  /** Refuse the legacy flat queue when native output is the sole writer. */
  readonly requireFramedOutput?: boolean;
  /** Native applied commit watermark covering every drained output frame. */
  readonly watermark?: NativeOutputWatermark;
}): Promise<void> {
  const session = options.session;
  if (session === null) return;
  if (hasFramedOutput(session)) {
    await drainFramedNativeOutput({ ...options, session }, session);
    return;
  }
  if (options.requireFramedOutput === true) {
    assertNativeOutputAuthority(session, options.onOutput);
  }
  let sequence = options.outputSequence;
  while (session.pendingOutput() > 0) {
    const pending = session.pendingOutput();
    const bytes = session.drainOutput(pending);
    if (bytes.byteLength === 0) throw new Error("native facade output drain made no progress");
    const onOutput = options.onOutput;
    if (onOutput === undefined) continue;
    const output = adaptNativeOutput(bytes, options.styleEnvironment);
    const expectedFrameId = `native-${sequence + 1}`;
    const receipt = await onOutput(output, options.watermark);
    assertNativeOutputReceipt(receipt, output, expectedFrameId);
    sequence += 1;
    options.setOutputSequence(sequence);
  }
}

async function drainFramedNativeOutput(
  options: {
    readonly onOutput: NativeOutputHandler | undefined;
    readonly outputSequence: number;
    readonly session: NativeSessionHandle;
    readonly setOutputSequence: (sequence: number) => void;
    readonly styleEnvironment: StyleEnvironment;
    readonly watermark?: NativeOutputWatermark;
  },
  session: NativeFramedSession,
): Promise<void> {
  let sequence = options.outputSequence;
  while (true) {
    const peek = session.peekOutputWithProvenance();
    if (peek === null) {
      if (session.pendingOutput() > 0) {
        throw new Error("native facade output queue reported bytes without a commit record");
      }
      return;
    }
    const recordWatermark = nativeOutputChunkWatermark(peek);
    if (
      options.watermark !== undefined &&
      !sameNativeOutputWatermark(options.watermark, recordWatermark)
    ) {
      // A later commit is already framed in the queue. Leave it untouched so
      // its own applied witness can drain it on the next scheduler turn.
      return;
    }
    const output = adaptNativeOutput(
      drainCompleteFramedOutputRecord(session, peek),
      options.styleEnvironment,
    );
    const expectedFrameId = `native-${sequence + 1}`;
    const onOutput = options.onOutput;
    if (onOutput !== undefined) {
      const receipt = await onOutput(output, recordWatermark);
      assertNativeOutputReceipt(receipt, output, expectedFrameId);
      sequence += 1;
      options.setOutputSequence(sequence);
    }
  }
}

function drainCompleteFramedOutputRecord(
  session: NativeFramedSession,
  initial: NativeOutputChunk,
): Uint8Array {
  if (
    initial.total === 0 ||
    initial.total > MAX_NATIVE_OUTPUT_RECORD_BYTES ||
    initial.offset !== 0
  ) {
    throw new Error(
      "native facade framed output record did not start at a bounded zero offset; rebuild or install a current native artifact",
    );
  }
  const output = new Uint8Array(initial.total);
  let offset = 0;
  while (offset < initial.total) {
    const peek = session.peekOutputWithProvenance();
    if (peek === null) {
      throw new Error("native facade framed output ended before its declared total");
    }
    if (!sameNativeOutputRecord(peek, initial) || peek.offset !== offset) {
      throw new Error("native facade framed output chunk offset or witness was not contiguous");
    }
    if (peek.bytes.byteLength === 0) {
      throw new Error("native facade framed output drain made no progress");
    }
    const chunk = session.drainOutputWithProvenance(initial.total - offset);
    if (chunk === null || chunk.bytes.byteLength === 0) {
      throw new Error("native facade framed output drain made no progress");
    }
    if (!sameNativeOutputChunk(chunk, peek) || chunk.offset !== offset) {
      throw new Error("native facade framed output chunk offset or witness changed while draining");
    }
    if (chunk.bytes.byteLength > initial.total - offset) {
      throw new Error("native facade framed output chunk exceeded its declared total");
    }
    if (!sameBytes(chunk.bytes, peek.bytes)) {
      throw new Error("native facade framed output chunk bytes changed while draining");
    }
    output.set(chunk.bytes, offset);
    offset += chunk.bytes.byteLength;
  }
  return output;
}

function hasFramedOutput(session: NativeSessionHandle): session is NativeFramedSession {
  return (
    session.peekOutputWithProvenance !== undefined &&
    session.drainOutputWithProvenance !== undefined
  );
}

function nativeOutputChunkWatermark(chunk: NativeOutputChunk): NativeOutputWatermark {
  return Object.freeze({
    transaction: chunk.transaction,
    frame: chunk.frame,
    rootEpoch: chunk.rootEpoch,
  });
}

function sameNativeOutputWatermark(
  left: NativeOutputWatermark,
  right: NativeOutputWatermark,
): boolean {
  return (
    left.transaction === right.transaction &&
    left.frame === right.frame &&
    left.rootEpoch === right.rootEpoch
  );
}

function sameNativeOutputChunk(left: NativeOutputChunk, right: NativeOutputChunk): boolean {
  return sameNativeOutputRecord(left, right) && left.offset === right.offset;
}

function sameNativeOutputRecord(left: NativeOutputChunk, right: NativeOutputChunk): boolean {
  return (
    sameNativeOutputWatermark(
      nativeOutputChunkWatermark(left),
      nativeOutputChunkWatermark(right),
    ) && left.total === right.total
  );
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength > right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function csiEnd(bytes: Uint8Array, start: number): number | null {
  for (let offset = start; offset < bytes.byteLength; offset += 1) {
    const value = bytes[offset] ?? 0;
    if (value >= 0x40 && value <= 0x7e) return offset;
  }
  return null;
}

function decodeAscii(bytes: Uint8Array, start: number, end: number): string | null {
  let value = "";
  for (let offset = start; offset < end; offset += 1) {
    const byte = bytes[offset] ?? 0;
    if ((byte < 0x30 || byte > 0x39) && byte !== 0x3b) return null;
    value += String.fromCharCode(byte);
  }
  return value;
}

function adaptSgr(payload: string, depth: "monochrome" | "ansi16" | "ansi256"): string | null {
  const parts = payload.length === 0 ? [""] : payload.split(";");
  const parameters: number[] = [];
  for (const part of parts) {
    if (part === "") return null;
    const value = Number(part);
    if (!Number.isSafeInteger(value)) return null;
    parameters.push(value);
  }

  const result: string[] = [];
  let changed = false;
  for (let index = 0; index < parameters.length; index += 1) {
    const parameter = parameters[index];
    if (parameter === undefined) return null;
    if (depth === "monochrome") {
      if (isColorParameter(parameter)) {
        const consumed = colorParameterLength(parameters, index);
        if (consumed === 0) return null;
        index += consumed - 1;
        changed = true;
        continue;
      }
      result.push(String(parameter));
      continue;
    }
    if (parameter !== 38 && parameter !== 48) {
      result.push(String(parameter));
      continue;
    }
    const color = truecolorParameter(parameters, index);
    if (color === null) {
      result.push(String(parameter));
      continue;
    }
    const replacement = encodeColor(parameter === 48, color, depth);
    result.push(...replacement);
    index += 4;
    changed = true;
  }
  return changed ? result.join(";") : payload;
}

function isColorParameter(value: number): boolean {
  return (
    (value >= 30 && value <= 37) ||
    (value >= 40 && value <= 47) ||
    (value >= 90 && value <= 97) ||
    (value >= 100 && value <= 107) ||
    value === 38 ||
    value === 39 ||
    value === 48 ||
    value === 49
  );
}

function colorParameterLength(parameters: readonly number[], start: number): number {
  const mode = parameters[start + 1];
  if (mode === 2) return parameters.length >= start + 5 ? 5 : 0;
  if (mode === 5) return parameters.length >= start + 3 ? 3 : 0;
  return 1;
}

function truecolorParameter(
  parameters: readonly number[],
  start: number,
): readonly [number, number, number] | null {
  if (parameters[start + 1] !== 2) return null;
  const red = parameters[start + 2];
  const green = parameters[start + 3];
  const blue = parameters[start + 4];
  if (
    red === undefined ||
    green === undefined ||
    blue === undefined ||
    ![red, green, blue].every((value) => value >= 0 && value <= 255)
  ) {
    return null;
  }
  return [red, green, blue];
}

function encodeColor(
  background: boolean,
  color: readonly [number, number, number],
  depth: "ansi16" | "ansi256",
): readonly string[] {
  const exact = ANSI16_RGB.findIndex(
    ([red, green, blue]) => red === color[0] && green === color[1] && blue === color[2],
  );
  if (exact >= 0) return [String(ansi16Code(exact, background))];
  if (depth === "ansi16") return [String(ansi16Code(nearestAnsi16(color), background))];
  return [background ? "48" : "38", "5", String(nearestAnsi256(color))];
}

function ansi16Code(index: number, background: boolean): number {
  const base = background ? 40 : 30;
  return base + (index < 8 ? index : 60 + index - 8);
}

function nearestAnsi16(color: readonly [number, number, number]): number {
  return nearest(color, ANSI16_RGB);
}

function nearestAnsi256(color: readonly [number, number, number]): number {
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = 0; index <= 255; index += 1) {
    const candidate = xtermRgb(index);
    const current = colorDistance(color, candidate);
    if (current < distance) {
      distance = current;
      best = index;
    }
  }
  return best;
}

function nearest(
  color: readonly [number, number, number],
  palette: readonly (readonly [number, number, number])[],
): number {
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [index, candidate] of palette.entries()) {
    const current = colorDistance(color, candidate);
    if (current < distance) {
      distance = current;
      best = index;
    }
  }
  return best;
}

function xtermRgb(index: number): readonly [number, number, number] {
  if (index < 16) return ANSI16_RGB[index] ?? [0, 0, 0];
  if (index < 232) {
    const cube = index - 16;
    return [
      XTERM_LEVELS[Math.floor(cube / 36)] ?? 0,
      XTERM_LEVELS[Math.floor((cube % 36) / 6)] ?? 0,
      XTERM_LEVELS[cube % 6] ?? 0,
    ];
  }
  const level = 8 + (index - 232) * 10;
  return [level, level, level];
}

function colorDistance(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  return (left[0] - right[0]) ** 2 + (left[1] - right[1]) ** 2 + (left[2] - right[2]) ** 2;
}
