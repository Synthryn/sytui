import { describe, expect, it } from "vitest";

import { loadedNativeSession } from "../../src/host/native-binding.ts";
import type {
  NativeMouseModeLeaseRequest,
  NativeSessionHandle,
} from "../../src/host/native-public-types.ts";

function loadedSession(
  setMouseModeLease: (...args: readonly unknown[]) => unknown,
  mouseModeRestoreStatus?: (...args: readonly unknown[]) => unknown,
): NativeSessionHandle {
  class NativeSession {
    readonly setMouseModeLease = setMouseModeLease;
    readonly mouseModeRestoreStatus = mouseModeRestoreStatus;
    readonly commit = () => ({ accepted: true, queued: 0, transaction: "1", woke: false });
    readonly dispose = () => undefined;
    readonly drainEvents = () => [];
    readonly drainInputEvents = () => new Uint8Array();
    readonly drainOutput = () => new Uint8Array();
    readonly feedInput = () => 0;
    readonly isDisposed = () => false;
    readonly lastFrameRevision = () => null;
    readonly pendingEvents = () => 0;
    readonly pendingInputEvents = () => 0;
    readonly pendingOutput = () => 0;
    readonly resize = () => ({ columns: 1, rows: 1, sequence: "1", woke: false });
    readonly setWakeHandler = () => undefined;
    readonly wakeCount = () => 0;
  }

  const LoadedSession = loadedNativeSession(
    NativeSession,
    "native-mouse-mode-lease-test",
    undefined,
  );
  return new LoadedSession();
}

function requireSetMouseModeLease(
  session: NativeSessionHandle,
): NonNullable<NativeSessionHandle["setMouseModeLease"]> {
  const method = session.setMouseModeLease;
  if (method === undefined) throw new Error("native mouse lease method was not installed");
  return method;
}

function invokeSetMouseModeLease(
  session: NativeSessionHandle,
  request: NativeMouseModeLeaseRequest,
): Promise<void> {
  return requireSetMouseModeLease(session).call(session, request);
}

function requireMouseModeRestoreStatus(
  session: NativeSessionHandle,
): NonNullable<NativeSessionHandle["mouseModeRestoreStatus"]> {
  const method = session.mouseModeRestoreStatus;
  if (method === undefined) throw new Error("native mouse restore status method was not installed");
  return method;
}

const acquire: NativeMouseModeLeaseRequest = { operation: "acquire" };

describe("native mouse mode lease binding", () => {
  it("settles only with the native worker promise and passes only the operation", async () => {
    const calls: unknown[][] = [];
    const resolvers: Array<() => void> = [];
    const completion = new Promise<void>((resolve) => resolvers.push(resolve));
    const session = loadedSession((...args) => {
      calls.push([...args]);
      return completion;
    });
    const pending = invokeSetMouseModeLease(session, acquire);
    let settled = false;
    void pending.then(() => {
      settled = true;
      return undefined;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(calls).toEqual([["acquire"]]);

    resolvers[0]?.();
    await pending;
    expect(settled).toBe(true);
    expect(calls).toHaveLength(1);
    session.dispose();
  });

  it("preserves worker rejection and rejects malformed completion results", async () => {
    const failure = new Error("native terminal write failed");
    const session = loadedSession(() => Promise.reject(failure));
    await expect(invokeSetMouseModeLease(session, acquire)).rejects.toBe(failure);
    session.dispose();

    const malformed = loadedSession(() => undefined);
    expect(() => invokeSetMouseModeLease(malformed, acquire)).toThrow(
      "non-promise mouse mode lease completion",
    );
    malformed.dispose();

    const invalidCompletion = loadedSession(() => Promise.resolve(1));
    await expect(invokeSetMouseModeLease(invalidCompletion, acquire)).rejects.toThrow(
      "invalid mouse mode lease completion",
    );
    invalidCompletion.dispose();
  });

  it("rejects calls through an invalid loaded-session receiver", () => {
    let calls = 0;
    const session = loadedSession(() => {
      calls += 1;
      return Promise.resolve();
    });
    const setMouseModeLease = requireSetMouseModeLease(session);

    expect(() => Reflect.apply(setMouseModeLease, {}, [acquire])).toThrow(
      "native session method called with an invalid receiver",
    );
    expect(calls).toBe(0);
    session.dispose();
  });

  it("exposes only native restoration evidence and preserves Unknown after errors and disposal", async () => {
    const failure = new Error("native terminal write failed");
    const session = loadedSession(
      () => Promise.reject(failure),
      () => "Unknown",
    );

    await expect(invokeSetMouseModeLease(session, acquire)).rejects.toBe(failure);
    session.dispose();
    expect(requireMouseModeRestoreStatus(session).call(session)).toBe("Unknown");
  });

  it("validates the native restoration status and keeps the loaded receiver guard", () => {
    const valid = loadedSession(
      () => Promise.resolve(),
      () => "ConfirmedRestored",
    );
    const mouseModeRestoreStatus = requireMouseModeRestoreStatus(valid);
    expect(mouseModeRestoreStatus.call(valid)).toBe("ConfirmedRestored");
    expect(() => Reflect.apply(mouseModeRestoreStatus, {}, [])).toThrow(
      "native session method called with an invalid receiver",
    );
    valid.dispose();

    const invalid = loadedSession(
      () => Promise.resolve(),
      () => "restored",
    );
    expect(() => requireMouseModeRestoreStatus(invalid).call(invalid)).toThrow(
      /^SYTUI_NATIVE_ARTIFACT_INVALID: the artifact returned an invalid mouse mode restore status/,
    );
    invalid.dispose();
  });

  it("does not fabricate restoration evidence when the native artifact lacks the method", () => {
    const session = loadedSession(() => Promise.resolve());
    expect(session.mouseModeRestoreStatus).toBeUndefined();
    session.dispose();
  });
});
