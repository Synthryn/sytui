import { describe, expect, it, vi } from "vitest";

import { nativeSessionHandle, type NativeSessionHandle } from "../../src/host/native.ts";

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

  it("closes once across aliases and ignores reentrant disposal", () => {
    let disposed = false;
    let disposeCalls = 0;
    let session: NativeSessionHandle | undefined;
    const native = {
      commit: () => {
        throw new Error("native session is disposed");
      },
      dispose: () => {
        disposeCalls += 1;
        disposed = true;
        session?.close();
      },
      drainEvents: () => [],
      drainInputEvents: () => new Uint8Array(),
      drainOutput: () => new Uint8Array(),
      feedInput: () => 0,
      isDisposed: () => disposed,
      lastFrameRevision: () => null,
      pendingEvents: () => 0,
      pendingInputEvents: () => 0,
      pendingOutput: () => 0,
      resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
      setWakeHandler: () => undefined,
      wakeCount: () => 0,
    };
    session = nativeSessionHandle(native, "reentrant-close-test");

    session.close();
    session.dispose();

    expect(disposeCalls).toBe(1);
    expect(session.isDisposed()).toBe(true);
    expect(() => session.commit(new Uint8Array())).toThrow("native session is disposed");
  });

  it("does not cache a failed native close as completed", () => {
    let disposed = false;
    const failure = new Error("pixel cleanup unavailable");
    const dispose = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw failure;
      })
      .mockImplementationOnce(() => {
        disposed = true;
      });
    const native = {
      commit: () => ({ accepted: true, queued: 0, transaction: "1", woke: false }),
      dispose,
      drainEvents: () => [],
      drainInputEvents: () => new Uint8Array(),
      drainOutput: () => new Uint8Array(),
      feedInput: () => 0,
      isDisposed: () => disposed,
      lastFrameRevision: () => null,
      pendingEvents: () => 0,
      pendingInputEvents: () => 0,
      pendingOutput: () => 0,
      resize: () => ({ columns: 1, rows: 1, sequence: "1", woke: false }),
      setWakeHandler: () => undefined,
      wakeCount: () => 0,
    };
    const session = nativeSessionHandle(native, "retry-close-test");

    expect(() => session.close()).toThrow(failure);
    expect(session.isDisposed()).toBe(false);
    session.dispose();
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(session.isDisposed()).toBe(true);
    session.close();
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});
