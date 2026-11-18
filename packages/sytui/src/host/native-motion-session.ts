import type { MotionCompiledTiming } from "../core/motion-authoring.ts";

import type { NativeSessionHandle } from "./native-public-types.ts";

/** A compiled property identity accepted by the native motion owner. */
export interface NativeMotionProperty {
  readonly id: number;
  readonly name: string;
  readonly mode: string;
  readonly valueKind: string;
  readonly invalidation: string;
}

/** A typed value in the native motion wire representation. */
export interface NativeMotionValue {
  readonly property: NativeMotionProperty;
  readonly kind: string;
  readonly boolean?: boolean | null;
  readonly integer?: string | null;
  readonly raw?: string | null;
  readonly scale?: number | null;
  readonly numerator?: string | null;
  readonly denominator?: string | null;
  readonly length?: Readonly<Record<string, unknown>> | null;
  readonly color?: Readonly<Record<string, unknown>> | null;
  readonly semanticColor?: Readonly<Record<string, unknown>> | null;
  readonly text?: string | null;
  readonly bytes?: readonly number[] | null;
  readonly enumeration?: string | null;
}

/** One from/to property pair passed to the Rust playback owner. */
export interface NativeMotionTransitionTrack {
  readonly property: NativeMotionProperty;
  readonly from: NativeMotionValue;
  readonly to: NativeMotionValue;
}

/** Request to start one generation-scoped native style transition. */
export interface NativeMotionStartRequest {
  readonly identity: string;
  readonly tracks: readonly NativeMotionTransitionTrack[];
  readonly timing: NativeMotionTimingInput;
  readonly policy?: "full" | "reduced" | "disabled";
}

/** Timing input accepted by the native object boundary. */
export interface NativeMotionTimingInput {
  readonly durationMs: number;
  readonly delayMs: number;
  readonly easing: string;
  readonly infinite: boolean;
  readonly fill: string;
  readonly direction: string;
  readonly playState: string;
  readonly cubicBezier?: MotionCompiledTiming["cubicBezier"];
  readonly steps?: MotionCompiledTiming["steps"];
  readonly repeat?: MotionCompiledTiming["repeat"];
}

/** One sampled native frame ready to be encoded into a host mutation. */
export interface NativeMotionFrame {
  readonly identity: string;
  readonly generation: string;
  readonly sequence: string;
  readonly timeMicros: string;
  readonly phase: string;
  readonly progress: number;
  readonly easedProgress: number;
  readonly finalFrame: boolean;
  readonly values: readonly NativeMotionValue[];
}

/** Native acknowledgement for one frame's owning mutation transaction. */
export interface NativeMotionCommitAcknowledgement {
  readonly accepted: boolean;
  readonly active: boolean;
  readonly cancelled: boolean;
  readonly transaction: string;
  readonly nextWakeMicros: string | null;
}

/** Initial frame and generation returned by native motion admission. */
export interface NativeMotionStart {
  readonly identity: string;
  readonly generation: string;
  readonly frame: NativeMotionFrame;
  readonly active: boolean;
  readonly nextWakeMicros: string | null;
}

/** Minimal native-session motion adapter; it contains no interpolation logic. */
export interface NativeMotionSessionAdapter {
  readonly start: (request: NativeMotionStartRequest) => NativeMotionStart | null;
  readonly poll: (maximum: number) => readonly NativeMotionFrame[];
  readonly nextWake: () => string | null;
  readonly nextWakeDelay: () => string | null;
  readonly pending: () => number;
  readonly commit: (
    frame: Pick<NativeMotionFrame, "identity" | "generation" | "sequence">,
    transaction: string,
    accepted: boolean,
  ) => NativeMotionCommitAcknowledgement;
  readonly cancel: (identity: string, generation: string) => boolean;
}

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

/** Return the motion adapter already bound to a loaded native session. */
export function nativeMotionSession(
  session: NativeSessionHandle,
): NativeMotionSessionAdapter | undefined {
  if (
    session.startMotion === undefined ||
    session.pollMotion === undefined ||
    session.nextMotionWake === undefined ||
    session.pendingMotion === undefined ||
    session.commitMotionFrame === undefined ||
    session.cancelMotion === undefined
  ) {
    return undefined;
  }
  return Object.freeze({
    start: (request: NativeMotionStartRequest): NativeMotionStart | null =>
      session.startMotion?.(compactMotionStartRequest(request)) ?? null,
    poll: (maximum: number): readonly NativeMotionFrame[] => session.pollMotion?.(maximum) ?? [],
    nextWake: (): string | null => session.nextMotionWake?.() ?? null,
    nextWakeDelay: (): string | null => session.motionWakeDelayMicros?.() ?? null,
    pending: (): number => session.pendingMotion?.() ?? 0,
    commit: (
      frame: Pick<NativeMotionFrame, "identity" | "generation" | "sequence">,
      transaction: string,
      accepted: boolean,
    ): NativeMotionCommitAcknowledgement =>
      session.commitMotionFrame?.(
        frame.identity,
        frame.generation,
        frame.sequence,
        transaction,
        accepted,
      ) ?? {
        accepted: false,
        active: false,
        cancelled: true,
        transaction,
        nextWakeMicros: null,
      },
    cancel: (identity: string, generation: string): boolean =>
      session.cancelMotion?.(identity, generation) ?? false,
  });
}

export function compactMotionStartRequest(
  request: NativeMotionStartRequest,
): NativeMotionStartRequest {
  return {
    ...request,
    tracks: request.tracks.map((track) => ({
      ...track,
      from: compactMotionValue(track.from),
      to: compactMotionValue(track.to),
    })),
    timing: compactMotionTiming(request.timing),
  };
}

function compactMotionTiming(timing: NativeMotionStartRequest["timing"]): NativeMotionTimingInput {
  return {
    durationMs: timing.durationMs,
    delayMs: timing.delayMs,
    easing: timing.easing,
    infinite: timing.infinite,
    fill: timing.fill,
    direction: timing.direction,
    playState: timing.playState,
    ...(timing.cubicBezier === null || timing.cubicBezier === undefined
      ? {}
      : { cubicBezier: timing.cubicBezier }),
    ...(timing.steps === null || timing.steps === undefined ? {} : { steps: timing.steps }),
    ...(timing.repeat === null || timing.repeat === undefined ? {} : { repeat: timing.repeat }),
  };
}

function compactMotionValue(value: NativeMotionValue): NativeMotionValue {
  return {
    property: value.property,
    kind: value.kind,
    ...(value.boolean === null || value.boolean === undefined ? {} : { boolean: value.boolean }),
    ...(value.integer === null || value.integer === undefined ? {} : { integer: value.integer }),
    ...(value.raw === null || value.raw === undefined ? {} : { raw: value.raw }),
    ...(value.scale === null || value.scale === undefined ? {} : { scale: value.scale }),
    ...(value.numerator === null || value.numerator === undefined
      ? {}
      : { numerator: value.numerator }),
    ...(value.denominator === null || value.denominator === undefined
      ? {}
      : { denominator: value.denominator }),
    ...(value.length === null || value.length === undefined ? {} : { length: value.length }),
    ...(value.color === null || value.color === undefined ? {} : { color: value.color }),
    ...(value.semanticColor === null || value.semanticColor === undefined
      ? {}
      : { semanticColor: value.semanticColor }),
    ...(value.text === null || value.text === undefined ? {} : { text: value.text }),
    ...(value.bytes === null || value.bytes === undefined ? {} : { bytes: value.bytes }),
    ...(value.enumeration === null || value.enumeration === undefined
      ? {}
      : { enumeration: value.enumeration }),
  };
}

export function nativeMotionStart(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeMotionStart | null {
  if (value === null || value === undefined) return null;
  const record = nativeRecord(value, "native motion start", artifactPath, invalidArtifact);
  const frame = nativeMotionFrame(record.frame, artifactPath, invalidArtifact);
  const identity = nativeDecimal(
    record,
    ["identity"],
    "native motion identity",
    artifactPath,
    invalidArtifact,
  );
  const generation = nativeDecimal(
    record,
    ["generation"],
    "native motion generation",
    artifactPath,
    invalidArtifact,
  );
  const active = record.active;
  if (
    typeof active !== "boolean" ||
    frame.identity !== identity ||
    frame.generation !== generation
  ) {
    throw invalidArtifact("the artifact returned an invalid native motion start", artifactPath);
  }
  return Object.freeze({
    identity,
    generation,
    frame,
    active,
    nextWakeMicros: nativeNullableDecimal(
      record,
      ["next_wake_micros", "nextWakeMicros"],
      "native motion wake",
      artifactPath,
      invalidArtifact,
    ),
  });
}

export function nativeMotionFrames(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly NativeMotionFrame[] {
  if (!Array.isArray(value)) {
    throw invalidArtifact(
      "the artifact returned an invalid native motion frame list",
      artifactPath,
    );
  }
  return Object.freeze(
    value.map((frame) => nativeMotionFrame(frame, artifactPath, invalidArtifact)),
  );
}

function nativeMotionFrame(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeMotionFrame {
  const record = nativeRecord(value, "native motion frame", artifactPath, invalidArtifact);
  const identity = nativeDecimal(
    record,
    ["identity"],
    "native motion identity",
    artifactPath,
    invalidArtifact,
  );
  const generation = nativeDecimal(
    record,
    ["generation"],
    "native motion generation",
    artifactPath,
    invalidArtifact,
  );
  const sequence = nativeDecimal(
    record,
    ["sequence"],
    "native motion sequence",
    artifactPath,
    invalidArtifact,
  );
  const timeMicros = nativeUnsignedDecimal(
    record,
    ["time_micros", "timeMicros"],
    "native motion timestamp",
    artifactPath,
    invalidArtifact,
  );
  const phase = record.phase;
  const progress = record.progress;
  const easedProgress = record.eased_progress ?? record.easedProgress;
  const finalFrame = record.final_frame ?? record.finalFrame;
  if (
    typeof phase !== "string" ||
    typeof progress !== "number" ||
    !Number.isSafeInteger(progress) ||
    progress < 0 ||
    progress > 10_000 ||
    typeof easedProgress !== "number" ||
    !Number.isSafeInteger(easedProgress) ||
    easedProgress < 0 ||
    easedProgress > 10_000 ||
    typeof finalFrame !== "boolean" ||
    !Array.isArray(record.values)
  ) {
    throw invalidArtifact("the artifact returned an invalid native motion frame", artifactPath);
  }
  const values = Object.freeze(
    record.values.map((item) => nativeMotionValue(item, artifactPath, invalidArtifact)),
  );
  return Object.freeze({
    identity,
    generation,
    sequence,
    timeMicros,
    phase,
    progress,
    easedProgress,
    finalFrame,
    values,
  });
}

function nativeMotionValue(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeMotionValue {
  const record = nativeRecord(value, "native motion value", artifactPath, invalidArtifact);
  if (
    typeof record.kind !== "string" ||
    !isRecord(record.property) ||
    typeof record.property.id !== "number" ||
    !Number.isSafeInteger(record.property.id) ||
    record.property.id < 0 ||
    typeof record.property.name !== "string" ||
    typeof record.property.mode !== "string"
  ) {
    throw invalidArtifact("the artifact returned an invalid native motion value", artifactPath);
  }
  const property = record.property;
  const propertyId = numberField(
    property,
    "id",
    "native motion property id",
    artifactPath,
    invalidArtifact,
  );
  const propertyName = stringField(
    property,
    ["name"],
    "native motion property name",
    artifactPath,
    invalidArtifact,
  );
  const propertyMode = stringField(
    property,
    ["mode"],
    "native motion property mode",
    artifactPath,
    invalidArtifact,
  );
  return Object.freeze({
    property: Object.freeze({
      id: propertyId,
      name: propertyName,
      mode: propertyMode,
      valueKind: stringField(
        property,
        ["value_kind", "valueKind"],
        "native motion value kind",
        artifactPath,
        invalidArtifact,
      ),
      invalidation: stringField(
        property,
        ["invalidation"],
        "native motion invalidation",
        artifactPath,
        invalidArtifact,
      ),
    }),
    kind: record.kind,
    boolean: nullableBoolean(
      record.boolean,
      "native motion boolean",
      artifactPath,
      invalidArtifact,
    ),
    integer: nullableString(record.integer, "native motion integer", artifactPath, invalidArtifact),
    raw: nullableString(record.raw, "native motion raw value", artifactPath, invalidArtifact),
    scale: nullableNumber(record.scale, "native motion scale", artifactPath, invalidArtifact),
    numerator: nullableString(
      record.numerator,
      "native motion numerator",
      artifactPath,
      invalidArtifact,
    ),
    denominator: nullableString(
      record.denominator,
      "native motion denominator",
      artifactPath,
      invalidArtifact,
    ),
    length: nullableRecord(record.length, "native motion length", artifactPath, invalidArtifact),
    color: nullableRecord(record.color, "native motion color", artifactPath, invalidArtifact),
    semanticColor: nullableRecord(
      record.semantic_color ?? record.semanticColor,
      "native motion semantic color",
      artifactPath,
      invalidArtifact,
    ),
    text: nullableString(record.text, "native motion text", artifactPath, invalidArtifact),
    bytes: nullableNumbers(record.bytes, "native motion bytes", artifactPath, invalidArtifact),
    enumeration: nullableString(
      record.enumeration,
      "native motion enum",
      artifactPath,
      invalidArtifact,
    ),
  });
}

export function nativeMotionCommitAcknowledgement(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeMotionCommitAcknowledgement {
  const record = nativeRecord(
    value,
    "native motion commit acknowledgement",
    artifactPath,
    invalidArtifact,
  );
  if (
    typeof record.accepted !== "boolean" ||
    typeof record.active !== "boolean" ||
    typeof record.cancelled !== "boolean"
  ) {
    throw invalidArtifact(
      "the artifact returned an invalid native motion commit acknowledgement",
      artifactPath,
    );
  }
  return Object.freeze({
    accepted: record.accepted,
    active: record.active,
    cancelled: record.cancelled,
    transaction: nativeDecimal(
      record,
      ["transaction"],
      "native motion transaction",
      artifactPath,
      invalidArtifact,
    ),
    nextWakeMicros: nativeNullableDecimal(
      record,
      ["next_wake_micros", "nextWakeMicros"],
      "native motion wake",
      artifactPath,
      invalidArtifact,
    ),
  });
}

export function nativeMotionWake(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/u.test(value)) {
    throw invalidArtifact("the artifact returned an invalid native motion wake", artifactPath);
  }
  return value;
}

function nativeRecord(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value) || Array.isArray(value)) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function nativeDecimal(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string {
  const value = keys.map((key) => record[key]).find((candidate) => candidate !== undefined);
  if (typeof value !== "string" || !/^[1-9][0-9]{0,19}$/u.test(value)) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function nativeNullableDecimal(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string | null {
  const value = keys.map((key) => record[key]).find((candidate) => candidate !== undefined);
  if (value === null || value === undefined) return null;
  return nativeUnsignedDecimal({ value }, ["value"], operation, artifactPath, invalidArtifact);
}

function nativeUnsignedDecimal(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string {
  const value = keys.map((key) => record[key]).find((candidate) => candidate !== undefined);
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/u.test(value)) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringField(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string {
  const value = keys.map((key) => record[key]).find((candidate) => candidate !== undefined);
  if (typeof value !== "string")
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  return value;
}

function numberField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function nullableString(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  return value;
}

function nullableNumber(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  return value;
}

function nullableBoolean(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "boolean")
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  return value;
}

function nullableNumbers(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): readonly number[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  }
  const bytes: number[] = [];
  for (const candidate of value) {
    if (
      typeof candidate !== "number" ||
      !Number.isSafeInteger(candidate) ||
      candidate < 0 ||
      candidate > 255
    ) {
      throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
    }
    bytes.push(candidate);
  }
  return Object.freeze(bytes);
}

function nullableRecord(
  value: unknown,
  operation: string,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): Readonly<Record<string, unknown>> | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value))
    throw invalidArtifact(`the artifact returned an invalid ${operation}`, artifactPath);
  return Object.freeze({ ...value });
}
