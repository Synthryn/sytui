import {
  encodeSliceMutationBatch,
  type HostIdentityResult,
  type MutationTransactionAllocator,
  type NativeMotionIntent,
  type NativeMotionStartIntent,
  type SliceHandle,
  type SliceMutation,
  type SliceMutationBatch,
  type SlicePropertyValue,
} from "../jsx/index.ts";
import type { MotionCompiledProperty, MotionCompiledTiming } from "../core/index.ts";

import type {
  NativeMotionCommitAcknowledgement,
  NativeMotionFrame,
  NativeMotionStartRequest,
  NativeMotionSessionAdapter,
  NativeMotionValue,
} from "./native-motion-session.ts";

const MAX_U64 = (1n << 64n) - 1n;
const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;

/** Synchronous transaction allocator owned by one native host session. */
export class NativeMutationTransactionAllocator implements MutationTransactionAllocator {
  #next: bigint;

  constructor(first = 1n) {
    if (first <= 0n || first > MAX_U64) {
      throw new RangeError("native mutation transaction must start at a non-zero uint64");
    }
    this.#next = first;
  }

  allocate(): bigint {
    const transaction = this.#next;
    if (transaction > MAX_U64) {
      throw new RangeError("native mutation transaction sequence is exhausted");
    }
    this.#next = transaction + 1n;
    return transaction;
  }
}

export type NativeMotionIntentResult =
  | NativeMotionIntentSettlement<"accepted">
  | NativeMotionIntentSettlement<"rejected">
  | NativeMotionIntentSettlement<"cancelled">;

type NativeMotionIntentSettlement<Kind extends "accepted" | "rejected" | "cancelled"> = Readonly<{
  readonly kind: Kind;
  readonly transaction: string;
  readonly intents: readonly NativeMotionIntent[];
}>;

export interface NativeMotionIntentHooks {
  readonly accepted?: (result: NativeMotionIntentResult) => void;
  readonly rejected?: (result: NativeMotionIntentResult) => void;
  readonly cancelled?: (result: NativeMotionIntentResult) => void;
}

/** Build the typed native admission request for one retained start intent. */
export function createNativeMotionStartRequest(
  intent: NativeMotionStartIntent,
): NativeMotionStartRequest {
  const transition = intent.motion.transitions.find(
    (candidate) =>
      candidate.status !== "disabled" &&
      candidate.properties.some((property) => property.mode === "interpolated"),
  );
  if (transition === undefined) {
    throw new TypeError("native motion start has no enabled interpolated transition");
  }
  const tracks = transition.properties
    .filter((property) => property.mode === "interpolated")
    .flatMap((property) => {
      const styleName = retainedStyleName(property.name);
      const from = intent.from.get(styleName);
      const to = intent.to.get(styleName);
      if (from === undefined && to === undefined && isOptionalRetainedStyle(property.name)) {
        return [];
      }
      if (from === undefined || to === undefined) {
        throw new TypeError(`native motion start is missing style ${styleName}`);
      }
      return [
        Object.freeze({
          property: nativeMotionProperty(property),
          from: nativeMotionValue(property, from),
          to: nativeMotionValue(property, to),
        }),
      ];
    });
  if (tracks.length === 0) {
    throw new TypeError("native motion start has no interpolated properties");
  }
  return Object.freeze({
    identity: intent.handle.node.toString(10),
    tracks: Object.freeze(tracks),
    timing: nativeMotionTiming(transition.timing),
    policy: intent.motion.policy,
  });
}

/** An ordinary JSX commit whose motion intents remain inert until settlement. */
export interface StagedNativeMotionIntents {
  readonly transaction: string;
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
  readonly intents: readonly NativeMotionIntent[];
  readonly accepted: () => NativeMotionIntentResult;
  readonly rejected: () => NativeMotionIntentResult;
  readonly cancel: () => NativeMotionIntentResult;
}

/** Attach explicit one-shot settlement hooks to the motion intents of a JSX commit. */
export function stageNativeMotionIntents(
  result: HostIdentityResult,
  hooks: NativeMotionIntentHooks = {},
): StagedNativeMotionIntents {
  const transaction = resultTransaction(result);
  let settled: NativeMotionIntentResult | undefined;
  const settle = (
    resolution: NativeMotionIntentResult,
    hook: ((result: NativeMotionIntentResult) => void) | undefined,
  ): NativeMotionIntentResult => {
    if (settled !== undefined) return settled;
    settled = resolution;
    hook?.(resolution);
    return resolution;
  };
  return Object.freeze({
    transaction,
    batch: result.batch,
    encoded: result.encoded,
    intents: result.motionIntents,
    accepted: (): NativeMotionIntentResult =>
      settle(intentResult("accepted", transaction, result.motionIntents), hooks.accepted),
    rejected: (): NativeMotionIntentResult =>
      settle(intentResult("rejected", transaction, result.motionIntents), hooks.rejected),
    cancel: (): NativeMotionIntentResult =>
      settle(intentResult("cancelled", transaction, result.motionIntents), hooks.cancelled),
  });
}

function intentResult<Kind extends NativeMotionIntentResult["kind"]>(
  kind: Kind,
  transaction: string,
  intents: readonly NativeMotionIntent[],
): NativeMotionIntentSettlement<Kind> {
  return Object.freeze({ kind, transaction, intents });
}

export type NativeMotionFrameResult =
  | Readonly<{
      readonly kind: "accepted";
      readonly transaction: string;
      readonly acknowledgement: NativeMotionCommitAcknowledgement;
    }>
  | Readonly<{
      readonly kind: "rejected";
      readonly transaction: string;
      readonly acknowledgement: NativeMotionCommitAcknowledgement;
    }>
  | Readonly<{
      readonly kind: "cancelled";
      readonly transaction: string;
      readonly cancelled: boolean;
    }>;

export interface NativeMotionFrameTransaction {
  readonly kind: "motion-frame";
  readonly transaction: string;
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
  readonly accepted: () => NativeMotionFrameResult;
  readonly rejected: () => NativeMotionFrameResult;
  readonly cancel: () => NativeMotionFrameResult;
}

export interface NativeMotionFrameTransactionInput {
  readonly allocator: MutationTransactionAllocator;
  readonly adapter: NativeMotionSessionAdapter;
  readonly frame: NativeMotionFrame;
  readonly handle: SliceHandle;
  readonly revision: SliceMutationBatch["revision"];
}

/** Encode one Rust-sampled frame without sampling or easing in TypeScript. */
export function createNativeMotionFrameTransaction(
  input: NativeMotionFrameTransactionInput,
): NativeMotionFrameTransaction {
  assertMotionFrameOwner(input.frame, input.handle);
  const transactionValue = input.allocator.allocate();
  if (transactionValue <= 0n || transactionValue > MAX_U64) {
    throw new RangeError("native motion transaction allocator returned an invalid uint64");
  }
  const transaction = transactionValue.toString(10);
  const operations = frameOperations(input.frame, input.handle);
  operations.push(Object.freeze({ kind: "commit", transaction: transactionValue }));
  const batch = Object.freeze({
    revision: input.revision,
    operations: Object.freeze(operations),
  });
  const encoded = encodeSliceMutationBatch(batch);
  let settled: NativeMotionFrameResult | undefined;
  const commit = (accepted: boolean): NativeMotionFrameResult => {
    if (settled !== undefined) return settled;
    const acknowledgement = input.adapter.commit(input.frame, transaction, accepted);
    if (
      acknowledgement.transaction !== transaction ||
      acknowledgement.accepted !== accepted ||
      (!accepted && (!acknowledgement.cancelled || acknowledgement.active))
    ) {
      throw new Error("native motion frame settlement did not match its owning transaction");
    }
    const result: NativeMotionFrameResult = Object.freeze({
      kind: accepted ? "accepted" : "rejected",
      transaction,
      acknowledgement,
    });
    settled = result;
    return result;
  };
  return Object.freeze({
    kind: "motion-frame" as const,
    transaction,
    batch,
    encoded,
    accepted: (): NativeMotionFrameResult => commit(true),
    rejected: (): NativeMotionFrameResult => commit(false),
    cancel: (): NativeMotionFrameResult => {
      if (settled !== undefined) return settled;
      settled = Object.freeze({
        kind: "cancelled" as const,
        transaction,
        cancelled: input.adapter.cancel(input.frame.identity, input.frame.generation),
      });
      return settled;
    },
  });
}

function assertMotionFrameOwner(frame: NativeMotionFrame, handle: SliceHandle): void {
  if (
    typeof handle.node !== "bigint" ||
    handle.node <= 0n ||
    handle.node > MAX_U64 ||
    typeof frame.identity !== "string" ||
    !/^[1-9][0-9]{0,19}$/u.test(frame.identity) ||
    frame.identity !== handle.node.toString(10)
  ) {
    throw new TypeError("native motion frame identity does not match its host node");
  }
}

function resultTransaction(result: HostIdentityResult): string {
  const commit = result.batch.operations.at(-1);
  if (commit?.kind !== "commit") {
    throw new TypeError("native JSX result must end with one commit operation");
  }
  return commit.transaction.toString(10);
}

function frameOperations(frame: NativeMotionFrame, handle: SliceHandle): SliceMutation[] {
  if (frame.values.length === 0) {
    throw new TypeError("native motion frame must contain at least one sampled style value");
  }
  const names = new Set<string>();
  return frame.values.map((value) => {
    const name = retainedStyleName(value.property.name);
    if (names.has(name)) throw new TypeError(`native motion frame repeats style ${name}`);
    names.add(name);
    return Object.freeze({
      kind: "set-style" as const,
      handle,
      name,
      value: motionPropertyValue(value),
    });
  });
}

function nativeMotionProperty(property: MotionCompiledProperty): MotionCompiledProperty {
  return Object.freeze({
    id: property.id,
    name: property.name,
    mode: property.mode,
    valueKind: property.valueKind,
    invalidation: property.invalidation,
  });
}

function nativeMotionTiming(timing: MotionCompiledTiming): NativeMotionStartRequest["timing"] {
  return Object.freeze({
    durationMs: timing.durationMs,
    delayMs: timing.delayMs,
    easing: timing.easing,
    infinite: timing.infinite,
    fill: timing.fill,
    direction: timing.direction,
    playState: timing.playState,
    ...(timing.cubicBezier === null ? {} : { cubicBezier: timing.cubicBezier }),
    ...(timing.steps === null ? {} : { steps: timing.steps }),
    ...(timing.repeat === null ? {} : { repeat: timing.repeat }),
  });
}

function nativeMotionValue(
  property: MotionCompiledProperty,
  value: SlicePropertyValue,
): NativeMotionValue {
  switch (property.valueKind) {
    case "boolean":
      if (value.kind !== "bool") throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "boolean",
        boolean: value.value,
      });
    case "integer":
      if (value.kind !== "integer") throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "integer",
        integer: value.value.toString(10),
      });
    case "fixed-point":
      if (value.kind !== "integer" || value.value < 0n || value.value > 255n) {
        throw incompatibleMotionValue(property, value);
      }
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "fixed-point",
        raw: ((value.value * 1_000n + 127n) / 255n).toString(10),
        scale: 3,
      });
    case "color":
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "color",
        color: parseMotionColor(value, property),
      });
    case "semantic-color":
      if (value.kind !== "text") throw incompatibleMotionValue(property, value);
      if (value.value.startsWith("truecolor:") || value.value.startsWith("#")) {
        return Object.freeze({
          property: nativeMotionProperty(property),
          kind: "color",
          color: parseMotionColor(value, property),
        });
      }
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "semantic-color",
        semanticColor: parseSemanticColor(value.value, property),
      });
    case "length":
      if (value.kind !== "text") throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "length",
        length: parseMotionLength(value.value, property),
      });
    case "fraction": {
      if (value.kind !== "text") throw incompatibleMotionValue(property, value);
      const match = /^(?<numerator>-?[0-9]+)\/(?<denominator>[1-9][0-9]*)$/u.exec(value.value);
      if (match?.groups === undefined) throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "fraction",
        numerator: match.groups.numerator,
        denominator: match.groups.denominator,
      });
    }
    case "bytes":
      if (value.kind !== "bytes") throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: "bytes",
        bytes: [...value.value],
      });
    case "enum":
    case "text":
      if (value.kind !== "text") throw incompatibleMotionValue(property, value);
      return Object.freeze({
        property: nativeMotionProperty(property),
        kind: property.valueKind,
        ...(property.valueKind === "enum" ? { enumeration: value.value } : { text: value.value }),
      });
    default:
      throw new TypeError(`native motion property ${property.name} has unsupported value kind`);
  }
}

function parseMotionColor(
  value: SlicePropertyValue,
  property: MotionCompiledProperty,
): Readonly<{
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}> {
  if (value.kind !== "text") throw incompatibleMotionValue(property, value);
  const source = value.value.startsWith("truecolor:")
    ? value.value.slice("truecolor:".length)
    : value.value.startsWith("#")
      ? value.value.slice(1)
      : "";
  if (!/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(source)) {
    throw incompatibleMotionValue(property, value);
  }
  return Object.freeze({
    red: Number.parseInt(source.slice(0, 2), 16),
    green: Number.parseInt(source.slice(2, 4), 16),
    blue: Number.parseInt(source.slice(4, 6), 16),
    alpha: source.length === 8 ? Number.parseInt(source.slice(6, 8), 16) : 255,
  });
}

function parseSemanticColor(
  value: string,
  property: MotionCompiledProperty,
): Readonly<{ readonly kind: "terminal-default" | "token"; readonly name?: string }> {
  if (value === "default") return Object.freeze({ kind: "terminal-default" });
  if (value.length > 0) return Object.freeze({ kind: "token", name: value });
  throw incompatibleMotionValue(property, { kind: "text", value });
}

function parseMotionLength(
  value: string,
  property: MotionCompiledProperty,
): Readonly<Record<string, string | number>> {
  if (value === "auto") return Object.freeze({ kind: "auto" });
  const separator = value.indexOf(":");
  if (separator <= 0) throw incompatibleMotionValue(property, { kind: "text", value });
  const kind = value.slice(0, separator);
  const amount = Number(value.slice(separator + 1));
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw incompatibleMotionValue(property, { kind: "text", value });
  }
  if (kind === "cells") return Object.freeze({ kind: "fixed", value: amount });
  if (kind === "percent") return Object.freeze({ kind: "percent", value: amount });
  if (kind === "fraction") return Object.freeze({ kind: "flex", grow: amount, shrink: 0 });
  throw incompatibleMotionValue(property, { kind: "text", value });
}

function incompatibleMotionValue(
  property: MotionCompiledProperty,
  value: SlicePropertyValue,
): TypeError {
  return new TypeError(`native motion ${property.name} cannot consume ${value.kind} style values`);
}

function retainedStyleName(name: string): string {
  return (
    (
      {
        color: "foreground",
        "background-color": "background",
        "border-color": "border",
        "border-width": "borderWidth",
        "border-top-width": "borderTopWidth",
        "border-right-width": "borderRightWidth",
        "border-bottom-width": "borderBottomWidth",
        "border-left-width": "borderLeftWidth",
        "border-radius": "radius",
        "min-width": "minWidth",
        "min-height": "minHeight",
        "text-align": "textAlign",
        "text-overflow": "truncate",
        "scrollbar-width": "scrollbarWidth",
        "pointer-events": "pointerEvents",
      } as Readonly<Record<string, string>>
    )[name] ?? name
  );
}

function isOptionalRetainedStyle(name: string): boolean {
  return (
    name === "border-color" ||
    name === "border-width" ||
    name === "border-top-width" ||
    name === "border-right-width" ||
    name === "border-bottom-width" ||
    name === "border-left-width" ||
    name === "min-width" ||
    name === "min-height"
  );
}

function motionPropertyValue(value: NativeMotionValue): SlicePropertyValue {
  switch (value.kind) {
    case "boolean":
      if (value.boolean === null || value.boolean === undefined) return invalidValue(value);
      return Object.freeze({ kind: "bool", value: value.boolean });
    case "integer":
      return Object.freeze({ kind: "integer", value: signedI64(value.integer, value) });
    case "fixed-point":
      return fixedPointValue(value);
    case "color":
      return colorValue(value);
    case "text":
      if (value.text === null || value.text === undefined) return invalidValue(value);
      return Object.freeze({ kind: "text", value: value.text });
    case "bytes":
      if (value.bytes === null || value.bytes === undefined) return invalidValue(value);
      return Object.freeze({ kind: "bytes", value: Uint8Array.from(value.bytes) });
    case "enum":
      if (value.enumeration === null || value.enumeration === undefined) return invalidValue(value);
      return Object.freeze({ kind: "text", value: value.enumeration });
    case "semantic-color":
      return semanticColorValue(value);
    case "length":
      return lengthValue(value);
    case "fraction":
      return invalidValue(value);
    default:
      return invalidValue(value);
  }
}

function fixedPointValue(value: NativeMotionValue): SlicePropertyValue {
  if (
    value.property.name !== "opacity" ||
    value.scale !== 3 ||
    value.raw === null ||
    value.raw === undefined
  ) {
    return invalidValue(value);
  }
  const raw = signedDecimal(value.raw, value);
  if (raw < 0n || raw > 1_000n) return invalidValue(value);
  return Object.freeze({ kind: "integer", value: (raw * 255n + 500n) / 1_000n });
}

function colorValue(value: NativeMotionValue): SlicePropertyValue {
  const color = value.color;
  if (color === null || color === undefined) return invalidValue(value);
  const red = colorChannel(color.red, value);
  const green = colorChannel(color.green, value);
  const blue = colorChannel(color.blue, value);
  const alpha = colorChannel(color.alpha, value);
  const rgb = `${hexByte(red)}${hexByte(green)}${hexByte(blue)}`;
  return Object.freeze({
    kind: "text",
    value: alpha === 255 ? `truecolor:${rgb}` : `#${rgb}${hexByte(alpha)}`,
  });
}

function semanticColorValue(value: NativeMotionValue): SlicePropertyValue {
  const color = value.semanticColor;
  if (color === null || color === undefined) return invalidValue(value);
  if (color.kind === "terminal-default") return Object.freeze({ kind: "text", value: "default" });
  if (color.kind === "token" && typeof color.name === "string" && color.name.length > 0) {
    return Object.freeze({ kind: "text", value: color.name });
  }
  return invalidValue(value);
}

function lengthValue(value: NativeMotionValue): SlicePropertyValue {
  const length = value.length;
  if (length === null || length === undefined || typeof length.kind !== "string") {
    return invalidValue(value);
  }
  if (length.kind === "auto") return Object.freeze({ kind: "text", value: "auto" });
  if (
    (length.kind === "fixed" || length.kind === "percent") &&
    typeof length.value === "number" &&
    Number.isSafeInteger(length.value) &&
    length.value >= 0
  ) {
    return Object.freeze({
      kind: "text",
      value: `${length.kind === "fixed" ? "cells" : "percent"}:${String(length.value)}`,
    });
  }
  return invalidValue(value);
}

function signedI64(candidate: string | null | undefined, value: NativeMotionValue): bigint {
  if (candidate === null || candidate === undefined) return invalidValue(value);
  const parsed = signedDecimal(candidate, value);
  if (parsed < MIN_I64 || parsed > MAX_I64) return invalidValue(value);
  return parsed;
}

function signedDecimal(candidate: string, value: NativeMotionValue): bigint {
  if (!/^-?(?:0|[1-9][0-9]*)$/u.test(candidate) || candidate === "-0") {
    return invalidValue(value);
  }
  return BigInt(candidate);
}

function colorChannel(candidate: unknown, value: NativeMotionValue): number {
  if (
    typeof candidate !== "number" ||
    !Number.isSafeInteger(candidate) ||
    candidate < 0 ||
    candidate > 255
  ) {
    return invalidValue(value);
  }
  return candidate;
}

function hexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

function invalidValue(value: NativeMotionValue): never {
  throw new TypeError(
    `native motion ${value.property.name} frame value ${value.kind} cannot be encoded as a retained style`,
  );
}
