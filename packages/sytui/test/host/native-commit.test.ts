import { describe, expect, it } from "vitest";

import { nativeAppliedCommit } from "../../src/host/native-commit.ts";
import {
  isOwnedNativeCellOpacityError,
  isOwnedNativeCursorCapabilityError,
} from "../../src/host/native-cell-opacity-error.ts";
import { nativeSessionHandle, type NativeCommitContext } from "../../src/host/native.ts";
import { nativeAppliedCommit as nativeSessionAppliedCommit } from "../../src/host/native-session-witness.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);
const nativeAppliedCommitParsers = [nativeAppliedCommit, nativeSessionAppliedCommit] as const;
const witness = {
  transaction: "1",
  session_generation: "1",
  scene_revision: "1",
  root_epoch: "1",
  columns: 1,
  rows: 1,
};
const maxNativeAnsiBytes = 4 * 1024 * 1024;

function nativeSessionValue(
  overrides: Readonly<{
    readonly drainEvents?: () => unknown;
    readonly pendingEvents?: () => unknown;
  }> = {},
) {
  return {
    commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
    dispose: () => undefined,
    drainEvents: overrides.drainEvents ?? (() => []),
    drainInputEvents: () => new Uint8Array(),
    drainOutput: () => new Uint8Array(),
    feedInput: () => 0,
    isDisposed: () => false,
    lastFrameRevision: () => null,
    pendingEvents: overrides.pendingEvents ?? (() => 0),
    pendingInputEvents: () => 0,
    pendingOutput: () => 0,
    resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
  };
}

describe("native applied commit validation", () => {
  it("does not brand a caller context accessor failure as a native opacity error", () => {
    const marker = new Error(
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_STYLE_UNSUPPORTED_PROPERTY: opacity below 100% cannot be represented by ANSI cells",
    );
    let getterCalls = 0;
    let nativeCalls = 0;
    const context: NativeCommitContext = {
      sessionGeneration: "1",
      rootEpoch: "1",
      columns: 1,
      rows: 1,
      get sceneRevision(): string {
        getterCalls += 1;
        throw marker;
      },
    };
    const session = nativeSessionHandle(
      {
        commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
        commit_with_context: () => {
          nativeCalls += 1;
          return { accepted: true, queued: 0, transaction: "1", woke: false };
        },
        dispose: () => undefined,
        drainEvents: () => [],
        drainInputEvents: () => new Uint8Array(),
        drainOutput: () => new Uint8Array(),
        feedInput: () => 0,
        isDisposed: () => false,
        lastFrameRevision: () => null,
        pendingEvents: () => 0,
        pendingInputEvents: () => 0,
        pendingOutput: () => 0,
        resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
        setWakeHandler: () => undefined,
        wakeCount: () => 0,
      },
      "native-context-test",
    );

    let failure: unknown;
    try {
      session.commitWithContext?.(Uint8Array.of(1), context);
    } catch (cause: unknown) {
      failure = cause;
    }

    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toMatchObject({ message: "native recovery snapshot contains an accessor" });
    expect(isOwnedNativeCellOpacityError(failure)).toBe(false);
    expect(isOwnedNativeCursorCapabilityError(failure)).toBe(false);
    expect(getterCalls).toBe(0);
    expect(nativeCalls).toBe(0);
    session.dispose();
  });

  it("brands cursor admission only at the loaded native commit boundary", () => {
    const marker =
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: " +
      "physical ANSI output requires cursor controls; route=password=private";
    const nativeFailure = new Error(marker);
    const session = nativeSessionHandle(
      {
        commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
        commit_with_context: () => {
          throw nativeFailure;
        },
        dispose: () => undefined,
        drainEvents: () => [],
        drainInputEvents: () => new Uint8Array(),
        feedInput: () => 0,
        isDisposed: () => false,
        lastFrameRevision: () => null,
        pendingEvents: () => 0,
        pendingInputEvents: () => 0,
        pendingOutput: () => 0,
        resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
        drainOutput: () => new Uint8Array(),
        setWakeHandler: () => undefined,
        wakeCount: () => 0,
      },
      "native-cursor-capability-test",
    );

    let failure: unknown;
    try {
      session.commitWithContext?.(Uint8Array.of(1), {
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 1,
        rows: 1,
      });
    } catch (cause: unknown) {
      failure = cause;
    }

    expect(isOwnedNativeCursorCapabilityError(failure)).toBe(true);
    expect(failure).not.toBe(nativeFailure);
    expect(failure).toMatchObject({
      code: "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED",
      message: "physical terminal cursor capability is unavailable",
      name: "NativeCursorCapabilityError",
    });
    expect(JSON.stringify(failure)).not.toContain("SYTUI_NAPI_INVALID_INPUT");
    expect(JSON.stringify(failure)).not.toContain("password=private");
    expect(failure).not.toHaveProperty("cause");
    session.dispose();
  });

  it("brands cursor failures from native completion drains only with the exact marker prefix", () => {
    const marker =
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: physical ANSI output";
    const nativeFailure = new Error(marker);
    const session = nativeSessionHandle(
      nativeSessionValue({
        drainEvents: () => {
          throw nativeFailure;
        },
      }),
      "native-cursor-drain-test",
    );

    let drainFailure: unknown;
    try {
      session.drainEvents(1);
    } catch (cause: unknown) {
      drainFailure = cause;
    }

    expect(isOwnedNativeCursorCapabilityError(drainFailure)).toBe(true);
    expect(drainFailure).not.toBe(nativeFailure);
    expect(drainFailure).toMatchObject({
      code: "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED",
      message: "physical terminal cursor capability is unavailable",
    });
    session.dispose();

    const nestedMarkerFailure = new Error(`native wrapper: ${marker}`);
    const nestedMarkerSession = nativeSessionHandle(
      nativeSessionValue({
        drainEvents: () => {
          throw nestedMarkerFailure;
        },
      }),
      "native-cursor-prefixed-marker-test",
    );
    let nestedFailure: unknown;
    try {
      nestedMarkerSession.drainEvents(1);
    } catch (cause: unknown) {
      nestedFailure = cause;
    }
    expect(nestedFailure).toBe(nestedMarkerFailure);
    expect(isOwnedNativeCursorCapabilityError(nestedFailure)).toBe(false);
    nestedMarkerSession.dispose();

    const unrelatedMarkerFailure = new Error(marker);
    const unrelatedSession = nativeSessionHandle(
      nativeSessionValue({
        pendingEvents: () => {
          throw unrelatedMarkerFailure;
        },
      }),
      "native-cursor-unrelated-operation-test",
    );
    let unrelatedFailure: unknown;
    try {
      unrelatedSession.pendingEvents();
    } catch (cause: unknown) {
      unrelatedFailure = cause;
    }
    expect(unrelatedFailure).toBe(unrelatedMarkerFailure);
    expect(isOwnedNativeCursorCapabilityError(unrelatedFailure)).toBe(false);
    unrelatedSession.dispose();
  });

  it("keeps commit and session-witness aliases in parity", () => {
    const aliases = [
      {
        ...witness,
        ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: 1 }],
      },
      {
        transaction: "1",
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 1,
        rows: 1,
        ansiSpans: [{ row: 0, column: 0, width: 1, byte_start: 0, byte_end: 1 }],
      },
    ];

    for (const value of aliases) {
      const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
        parse(value, "fixture", fail),
      );
      expect(session).toEqual(commit);
    }
  });

  it("preserves the viewport bounds and identical failure message", () => {
    const invalidWitness = {
      ...witness,
      columns: 2,
      ansi_spans: [{ row: 1, column: 0, width: 1, start: 0, end: 1 }],
    };

    for (const parse of nativeAppliedCommitParsers) {
      expect(() => parse(invalidWitness, "fixture", fail)).toThrowError(
        new Error("the artifact returned malformed native ANSI span fields (fixture)"),
      );
    }
  });

  it("accepts dense spans beyond a one-cell viewport", () => {
    const spanCount = 16_385;
    const ansi_spans = Array.from({ length: spanCount }, (_, start) => ({
      row: 0,
      column: 0,
      width: 1,
      start,
      end: start + 1,
    }));
    const value = { ...witness, ansi_spans };
    const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
      parse(value, "fixture", fail),
    );

    expect(commit?.ansiSpans).toHaveLength(spanCount);
    expect(session).toEqual(commit);
  });

  it("accepts the inclusive ANSI byte ceiling", () => {
    const value = {
      ...witness,
      ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: maxNativeAnsiBytes }],
    };
    const [commit, session] = nativeAppliedCommitParsers.map((parse) =>
      parse(value, "fixture", fail),
    );

    expect(commit?.ansiSpans?.[0]?.end).toBe(maxNativeAnsiBytes);
    expect(session).toEqual(commit);
  });

  it("rejects spans beyond the byte and span-count ceilings", () => {
    const overByteCeiling = {
      ...witness,
      ansi_spans: [{ row: 0, column: 0, width: 1, start: 0, end: maxNativeAnsiBytes + 1 }],
    };
    const overSpanCount: unknown[] = [];
    overSpanCount.length = maxNativeAnsiBytes + 1;
    const overSpanCountWitness = { ...witness, ansi_spans: overSpanCount };

    for (const parse of nativeAppliedCommitParsers) {
      expect(() => parse(overByteCeiling, "fixture", fail)).toThrowError(
        new Error("the artifact returned malformed native ANSI span fields (fixture)"),
      );
      expect(() => parse(overSpanCountWitness, "fixture", fail)).toThrowError(
        new Error("the artifact returned an invalid native ANSI span list (fixture)"),
      );
    }
  });
});
