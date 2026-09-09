import { describe, expect, it } from "vitest";

import { nativeSessionHandle } from "../src/native.ts";

describe("native wake-handler boundary", () => {
  it("rejects invalid raw-JS handlers before native call or state mutation", () => {
    let nativeCalls = 0;
    let nativeHandler: (() => void) | null = null;
    let wakeCalls = 0;
    const native = {
      commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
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
      setWakeHandler: (handler: (() => void) | null): void => {
        nativeCalls += 1;
        nativeHandler = handler;
      },
      wakeCount: () => 0,
    };
    const session = nativeSessionHandle(native, "wake-handler-test");
    const handler = (): void => {
      wakeCalls += 1;
    };

    session.setWakeHandler(handler);
    expect(nativeCalls).toBe(1);

    const setWakeHandler = session.setWakeHandler.bind(session);
    let failure: unknown;
    try {
      Reflect.apply(setWakeHandler, session, [42]);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).toMatchObject({ message: "invalid wake handler" });
    expect(nativeCalls).toBe(1);
    (nativeHandler as (() => void) | null)?.();
    expect(wakeCalls).toBe(1);

    session.setWakeHandler(null);
    expect(nativeCalls).toBe(2);
    expect(nativeHandler).toBeNull();
    session.dispose();
  });
});
