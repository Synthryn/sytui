import { describe, expect, it } from "vitest";

import { fixtureNativeMessages } from "./native-messages-fixture.ts";
import { asNativeBinding, loadedNativeSession } from "../../src/host/native-binding.ts";
import type {
  NativeHitTestReceipt,
  NativeInputCaretCandidate,
  NativeInputCaretQuery,
  NativeSessionHandle,
} from "../../src/host/native-public-types.ts";

const query: NativeInputCaretQuery = {
  hitTest: {
    sequence: "0",
    admissionId: null,
    transaction: "1",
    sessionGeneration: "9",
    sceneRevision: "4",
    rootEpoch: "2",
    pointerId: "0",
    target: { session: "1", node: "9002", generation: "1" },
    owner: { session: "1", node: "9001", generation: "1" },
    column: 2,
    row: 0,
    visibleRect: { column: 0, row: 0, width: 6, height: 1 },
    layer: "content",
    paintOrder: 1,
    captured: false,
    selectionStartAllowed: true,
  } satisfies NativeHitTestReceipt,
  expectedTarget: { session: "1", node: "9002", generation: "1" },
  expectedDisplayedValue: "same",
};

const candidate: NativeInputCaretCandidate = {
  transaction: "1",
  sessionGeneration: "9",
  sceneRevision: "4",
  rootEpoch: "2",
  target: { session: "1", node: "9002", generation: "1" },
  sourceOffsetUtf16: 2,
  affinity: "leading",
};

function nativeSessionValue(
  method?: (...args: readonly unknown[]) => unknown,
  methodName: "input_caret_at" | "inputCaretAt" = "input_caret_at",
): Record<string, unknown> {
  const value: Record<string, unknown> = {
    dispose: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
    drainEvents: () => [],
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
  };
  if (method !== undefined) value[methodName] = method;
  return value;
}

function requireInputCaretAt(
  session: NativeSessionHandle,
): NonNullable<NativeSessionHandle["inputCaretAt"]> {
  const inputCaretAt = session.inputCaretAt;
  if (inputCaretAt === undefined) throw new Error("native caret method was not installed");
  return inputCaretAt;
}

function loadedConstructor(method?: (...args: readonly unknown[]) => unknown): new () => unknown {
  return class NativeSession {
    readonly #methods = nativeSessionValue(method, "inputCaretAt");

    constructor() {
      Object.assign(this, this.#methods);
    }
  };
}

function nativeQueryWithoutMissingAdmission(): Readonly<Record<string, unknown>> {
  const { admissionId, ...hitTest } = query.hitTest;
  if (admissionId !== null) throw new Error("the test query must have no admission id");
  return { ...query, hitTest };
}

describe("native input caret adapter", () => {
  it("adapts the optional create-session method and validates its result", () => {
    const calls: unknown[] = [];
    const binding = asNativeBinding(
      {
        NativeSession: loadedConstructor(),
        nativeMessages: fixtureNativeMessages,
        create: () =>
          nativeSessionValue((...args) => {
            calls.push(args[0]);
            return {
              transaction: "1",
              session_generation: "9",
              scene_revision: "4",
              root_epoch: "2",
              target: { session: "1", node: "9002", generation: "1" },
              source_offset_utf16: 2,
              affinity: "leading",
            };
          }),
      },
      "native-input-caret-create-test",
    );
    const session = binding.create();

    expect(requireInputCaretAt(session).call(session, query)).toEqual(candidate);
    expect(calls).toEqual([nativeQueryWithoutMissingAdmission()]);
    expect(query.hitTest.admissionId).toBeNull();
    expect(() => Reflect.apply(requireInputCaretAt(session), {}, [query])).toThrow(
      "native session method called with an invalid receiver",
    );
    session.dispose();

    const malformedBinding = asNativeBinding(
      {
        NativeSession: loadedConstructor(),
        nativeMessages: fixtureNativeMessages,
        create: () => nativeSessionValue(() => ({ ...candidate, sourceOffsetUtf16: -1 })),
      },
      "native-input-caret-malformed-test",
    );
    const malformed = malformedBinding.create();
    expect(() => requireInputCaretAt(malformed).call(malformed, query)).toThrow(
      /SYTUI_NATIVE_ARTIFACT_INVALID/u,
    );
    malformed.dispose();

    const zeroNodeBinding = asNativeBinding(
      {
        NativeSession: loadedConstructor(),
        nativeMessages: fixtureNativeMessages,
        create: () =>
          nativeSessionValue(() => ({
            ...candidate,
            target: { ...candidate.target, node: "0" },
          })),
      },
      "native-input-caret-zero-target-test",
    );
    const zeroNode = zeroNodeBinding.create();
    expect(() => requireInputCaretAt(zeroNode).call(zeroNode, query)).toThrow(
      /SYTUI_NATIVE_ARTIFACT_INVALID/u,
    );
    zeroNode.dispose();
  });

  it("proxies constructor sessions, rejects malformed results, and preserves old artifacts", () => {
    const calls: unknown[] = [];
    const Session = loadedNativeSession(
      loadedConstructor((...args) => {
        calls.push(args[0]);
        return candidate;
      }),
      "native-input-caret-loaded-test",
      undefined,
    );
    const session = new Session();
    const inputCaretAt = requireInputCaretAt(session);
    expect(inputCaretAt.call(session, query)).toEqual(candidate);
    expect(calls).toEqual([nativeQueryWithoutMissingAdmission()]);
    expect(query.hitTest.admissionId).toBeNull();
    expect(() => Reflect.apply(inputCaretAt, {}, [query])).toThrow(
      "native session method called with an invalid receiver",
    );
    session.dispose();

    const malformedSession = new (loadedNativeSession(
      loadedConstructor(() => ({ ...candidate, affinity: "center" })),
      "native-input-caret-loaded-malformed-test",
      undefined,
    ))();
    expect(() => requireInputCaretAt(malformedSession).call(malformedSession, query)).toThrow(
      /SYTUI_NATIVE_ARTIFACT_INVALID/u,
    );
    malformedSession.dispose();

    const zeroNodeSession = new (loadedNativeSession(
      loadedConstructor(() => ({ ...candidate, target: { ...candidate.target, node: "0" } })),
      "native-input-caret-loaded-zero-target-test",
      undefined,
    ))();
    expect(() => requireInputCaretAt(zeroNodeSession).call(zeroNodeSession, query)).toThrow(
      /SYTUI_NATIVE_ARTIFACT_INVALID/u,
    );
    zeroNodeSession.dispose();

    const oldCreateBinding = asNativeBinding(
      {
        NativeSession: loadedConstructor(),
        nativeMessages: fixtureNativeMessages,
        create: () => nativeSessionValue(),
      },
      "native-input-caret-old-create-test",
    );
    const OldSession = loadedNativeSession(
      loadedConstructor(),
      "native-input-caret-old-loaded-test",
      undefined,
    );
    const oldLoadedSession = new OldSession();
    const oldCreateSession = oldCreateBinding.create();
    expect(oldCreateSession.inputCaretAt).toBeUndefined();
    expect(oldLoadedSession.inputCaretAt).toBeUndefined();
    oldCreateSession.dispose();
    oldLoadedSession.dispose();
  });
});
