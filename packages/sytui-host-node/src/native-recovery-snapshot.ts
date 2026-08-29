import type {
  NativeCapabilitySnapshot,
  NativeCommitContext,
  NativeCommitSubmission,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeTargetBinding,
  NativeOverlay,
} from "./native.ts";
import { isNativeUint8Array } from "./native-safe.ts";

// Keep this aligned with sytui-protocol::MAX_BATCH_BYTES. The host package
// cannot depend on the Rust protocol crate just to validate retained bytes.
export const MAX_NATIVE_MUTATION_BATCH_BYTES = 1_048_576;
export const MAX_NATIVE_RECOVERY_RETAINED_BYTES = MAX_NATIVE_MUTATION_BATCH_BYTES;

export function nativeCommitSubmissionByteLength(
  submission: NativeCommitSubmission | Uint8Array,
): number {
  return isNativeUint8Array(submission) ? submission.byteLength : submission.bytes.byteLength;
}

export function cloneNativeCommitSubmission(
  submission: NativeCommitSubmission | Uint8Array,
): NativeCommitSubmission | Uint8Array {
  if (isNativeUint8Array(submission)) return new Uint8Array(submission);
  return Object.freeze({
    bytes: new Uint8Array(submission.bytes),
    ...(submission.context === undefined
      ? {}
      : { context: cloneNativeCommitContext(submission.context) }),
  });
}

export function cloneNativeCommitContext(context: NativeCommitContext): NativeCommitContext {
  const targetBindings =
    context.targetBindings === undefined
      ? undefined
      : Object.freeze(context.targetBindings.map(cloneNativeTargetBinding));
  const overlays =
    context.overlays === undefined
      ? undefined
      : Object.freeze(context.overlays.map(cloneNativeOverlay));
  const profile =
    context.profile === undefined ? undefined : cloneNativeOutputProfile(context.profile);
  const capabilitySnapshot =
    context.capabilitySnapshot === undefined
      ? undefined
      : cloneNativeCapabilitySnapshot(context.capabilitySnapshot);
  const modes = context.modes === undefined ? undefined : cloneNativeTerminalModes(context.modes);
  return Object.freeze({
    sessionGeneration: context.sessionGeneration,
    sceneRevision: context.sceneRevision,
    rootEpoch: context.rootEpoch,
    columns: context.columns,
    rows: context.rows,
    ...(context.frame === undefined ? {} : { frame: context.frame }),
    ...(targetBindings === undefined ? {} : { targetBindings }),
    ...(overlays === undefined ? {} : { overlays }),
    ...(context.colorDepth === undefined ? {} : { colorDepth: context.colorDepth }),
    ...(context.noColor === undefined ? {} : { noColor: context.noColor }),
    ...(profile === undefined ? {} : { profile }),
    ...(context.unicodeProfile === undefined ? {} : { unicodeProfile: context.unicodeProfile }),
    ...(capabilitySnapshot === undefined ? {} : { capabilitySnapshot }),
    ...(modes === undefined ? {} : { modes }),
    ...(context.fullFrame === undefined ? {} : { fullFrame: context.fullFrame }),
    ...(context.recoveryOfTransaction === undefined
      ? {}
      : { recoveryOfTransaction: context.recoveryOfTransaction }),
  });
}

function cloneNativeTargetBinding(binding: NativeTargetBinding): NativeTargetBinding {
  return Object.freeze({
    publicNode: binding.publicNode,
    nativeNode: binding.nativeNode,
    generation: binding.generation,
  });
}

function cloneNativeOverlay(overlay: NativeOverlay): NativeOverlay {
  return Object.freeze({
    id: overlay.id,
    owner: overlay.owner,
    x: overlay.x,
    y: overlay.y,
    width: overlay.width,
    height: overlay.height,
    zIndex: overlay.zIndex,
    clipToOwner: overlay.clipToOwner,
  });
}

function cloneNativeOutputProfile(profile: NativeOutputProfile): NativeOutputProfile {
  switch (profile.kind) {
    case "plain":
      return Object.freeze({ kind: "plain" });
    case "ansi":
      return Object.freeze({
        kind: "ansi",
        ...(profile.colorDepth === undefined ? {} : { colorDepth: profile.colorDepth }),
        ...(profile.noColor === undefined ? {} : { noColor: profile.noColor }),
        ...(profile.osc8 === undefined ? {} : { osc8: profile.osc8 }),
      });
    case "terminfo":
      return Object.freeze({
        kind: "terminfo",
        name: profile.name,
        ...(profile.colorDepth === undefined ? {} : { colorDepth: profile.colorDepth }),
        ...(profile.noColor === undefined ? {} : { noColor: profile.noColor }),
        ...(profile.osc8 === undefined ? {} : { osc8: profile.osc8 }),
      });
  }
}

function cloneNativeCapabilitySnapshot(
  snapshot: NativeCapabilitySnapshot,
): NativeCapabilitySnapshot {
  return Object.freeze({
    routeGeneration: snapshot.routeGeneration,
    evidence: Object.freeze(snapshot.evidence.map((evidence) => Object.freeze({ ...evidence }))),
  });
}

function cloneNativeTerminalModes(modes: NativeTerminalModes): NativeTerminalModes {
  return Object.freeze({
    alternateScreen: modes.alternateScreen,
    bracketedPaste: modes.bracketedPaste,
    cursor: modes.cursor,
    mouse: modes.mouse,
  });
}

export function cloneNativeSnapshot<Value>(value: Value): Value;
export function cloneNativeSnapshot<Value>(value: Value, seen: WeakMap<object, object>): Value;
export function cloneNativeSnapshot(value: unknown, seen = new WeakMap<object, object>()): unknown {
  if (typeof value !== "object" || value === null) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (isNativeUint8Array(value)) return new Uint8Array(value);
  if (Array.isArray(value)) {
    const clone: unknown[] = [];
    seen.set(value, clone);
    for (const item of value) clone.push(cloneNativeSnapshot(item, seen));
    return Object.freeze(clone);
  }
  const clone: Record<string, unknown> = {};
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    Object.defineProperty(clone, key, {
      configurable: false,
      enumerable: descriptor.enumerable,
      value: cloneNativeSnapshot(descriptor.value, seen),
      writable: false,
    });
  }
  return Object.freeze(clone);
}
