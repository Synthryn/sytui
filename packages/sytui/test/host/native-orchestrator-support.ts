import { target } from "./native-orchestrator-fixtures.ts";

import type { MotionCompilation } from "../../src/core/motion-authoring.ts";
import type {
  NativeMotionCancelIntent,
  NativeMotionStartIntent,
  SlicePropertyValue,
} from "../../src/jsx/index.ts";
import {
  type NativeOrchestratorReconcileReason,
  type NativeOrchestratorReconcileResult,
  type NativeOrchestratorSourceCommit,
} from "../../src/host/index.ts";
import type { NativeCommitSubmission } from "../../src/host/native.ts";

export const cancelMotionIntent: NativeMotionCancelIntent = Object.freeze({
  kind: "cancel",
  identity: "root",
  handle: target,
});

export const cancelMotionIntents = Object.freeze([cancelMotionIntent]);

export const outputDesynchronizedRejection =
  "SYTUI_NAPI_INVALID_STATE: native terminal output is desynchronized; submit a full-frame recovery commit";

export function motionReconcileResult(
  submission: NativeCommitSubmission | Uint8Array | null,
): NativeOrchestratorReconcileResult {
  return Object.freeze({ submission, motionIntents: cancelMotionIntents });
}

export function mutableMotionStartFixture(bytes: Uint8Array = Uint8Array.of(1, 2, 3)) {
  const handle = { ...target };
  const from = new Map<string, SlicePropertyValue>([["payload", { kind: "bytes", value: bytes }]]);
  const to = new Map<string, SlicePropertyValue>([
    ["payload", { kind: "bytes", value: Uint8Array.of(4, 5, 6) }],
  ]);
  const property = {
    id: 140,
    name: "opacity",
    mode: "interpolated" as const,
    valueKind: "fixed-point",
    invalidation: "paint",
  };
  const transitionProperties = [property];
  const cubicBezier = { x1: 1_000, y1: 2_000, x2: 3_000, y2: 4_000 };
  const timing = {
    durationMs: 200,
    delayMs: 10,
    easing: "cubic-bezier",
    cubicBezier,
    steps: null,
    repeat: 1,
    infinite: false,
    fill: "both",
    direction: "normal",
    playState: "running",
  };
  const transitionDiagnostics = [
    { code: "SYTUI_MOTION_TEST", property: "opacity", detail: "retained" },
  ];
  const transitions = [
    {
      properties: transitionProperties,
      timing,
      status: "enabled" as const,
      diagnostics: transitionDiagnostics,
    },
  ];
  const diagnostics = [{ code: "SYTUI_MOTION_ROOT_TEST", property: null, detail: "root retained" }];
  const motion = {
    policy: "full" as const,
    transitions,
    keyframes: [],
    animations: [],
    diagnostics,
  } satisfies MotionCompilation;
  const intent = {
    kind: "start" as const,
    identity: "root",
    handle,
    from,
    to,
    motion,
  } satisfies NativeMotionStartIntent;
  return {
    bytes,
    cubicBezier,
    diagnostics,
    from,
    handle,
    intent,
    timing,
    to,
    transitionDiagnostics,
    transitionProperties,
    transitions,
  };
}

export function mutateMotionStartFixture(
  fixture: ReturnType<typeof mutableMotionStartFixture>,
): void {
  fixture.intent.identity = "changed";
  fixture.handle.node = 99n;
  fixture.from.clear();
  fixture.to.clear();
  fixture.bytes[0] = 9;
  fixture.transitionProperties.length = 0;
  fixture.timing.durationMs = 999;
  fixture.cubicBezier.x1 = 9;
  fixture.transitionDiagnostics.length = 0;
  fixture.transitions.length = 0;
  fixture.diagnostics.length = 0;
}

export function requiredStartIntent(
  result: NativeOrchestratorReconcileResult,
): NativeMotionStartIntent {
  const intent = result.motionIntents[0];
  if (intent?.kind !== "start") throw new Error("expected a motion start intent");
  return intent;
}

export function requiredReconcileResult(
  result: NativeOrchestratorReconcileResult | undefined,
): NativeOrchestratorReconcileResult {
  if (result === undefined) throw new Error("expected a reconcile result");
  return result;
}

export function requiredBytesProperty(
  values: ReadonlyMap<string, SlicePropertyValue>,
  name: string,
): Uint8Array {
  const value = values.get(name);
  if (value?.kind !== "bytes") throw new Error("expected a byte property value");
  return value.value;
}

export function requiredPropertyValue(
  values: ReadonlyMap<string, SlicePropertyValue>,
  name: string,
): SlicePropertyValue {
  const value = values.get(name);
  if (value === undefined) throw new Error("expected a property value");
  return value;
}

export function admissionLabel(
  acknowledgement: { readonly transaction: string },
  recoveryFor: string | undefined,
): string {
  return recoveryFor === undefined
    ? `admitted:${acknowledgement.transaction}`
    : `recovery-admitted:${acknowledgement.transaction}`;
}

export function failureLabel(error: unknown): string {
  return error instanceof Error ? error.message : "unknown";
}

export function recordSourceReason(
  reasons: NativeOrchestratorSourceCommit[],
  reason: NativeOrchestratorReconcileReason,
): Uint8Array {
  if (reason.kind === "source") reasons.push(reason.commit);
  return Uint8Array.of(1);
}

export function requireError(value: unknown): Error {
  if (value instanceof Error) return value;
  throw new Error("expected an error failure");
}

export function hostileObserverError(): unknown {
  return new Proxy(
    {},
    {
      getPrototypeOf: () => {
        throw new Error("prototype inspection failed");
      },
      get: () => {
        throw new Error("string coercion failed");
      },
    },
  );
}

export function coercionTrackingThrownValue(): {
  readonly thrown: unknown;
  readonly attempts: () => number;
} {
  let attempts = 0;
  const thrown: Record<PropertyKey, unknown> = {};
  Object.setPrototypeOf(thrown, null);
  Object.defineProperties(thrown, {
    [Symbol.toPrimitive]: {
      configurable: false,
      get: () => {
        attempts += 1;
        throw new Error("coercion must not run");
      },
    },
    toString: {
      configurable: false,
      value: () => {
        attempts += 1;
        throw new Error("coercion must not run");
      },
    },
  });
  return { thrown, attempts: () => attempts };
}

export function committedSubmissionBytes(
  submission: NativeCommitSubmission | Uint8Array,
): Uint8Array {
  return "bytes" in submission ? submission.bytes : submission;
}

export function requiredSubmissionBytes(
  submission: NativeCommitSubmission | Uint8Array | undefined,
): Uint8Array {
  if (submission === undefined) throw new Error("expected an admitted submission");
  return committedSubmissionBytes(submission);
}

export function messageTrackingThrownValue(): {
  readonly thrown: unknown;
  readonly attempts: () => number;
} {
  let attempts = 0;
  const thrown = new Proxy(new Error("observer failure"), {
    get(_errorTarget, property) {
      if (property === "message") {
        attempts += 1;
        throw new Error("message access must not run");
      }
      return undefined;
    },
  });
  return { thrown, attempts: () => attempts };
}
