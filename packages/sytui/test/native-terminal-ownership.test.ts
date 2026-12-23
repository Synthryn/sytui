import { describe, expect, it, vi } from "vitest";

import { registerLoadedNativeSession } from "../src/host/native.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import {
  appOptions,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForInput,
} from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { eventually } from "./support/eventually.ts";

describe("native terminal ownership", () => {
  it("leaves borrowed native mode restoration to the caller", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const app = createSourceApp(
      appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    );

    await app.start();
    await app.close();
    expect(session.disposeCalls()).toBe(0);
    expect(session.isDisposed()).toBe(false);

    session.dispose();
    expect(session.disposeCalls()).toBe(1);
    expect(session.isDisposed()).toBe(true);
  });

  it("disposes an app-owned native session during app cleanup", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const app = createSourceApp(
      appOptions(new TestInput(), new TestOutput(), { nativeSession: factory }),
    );

    await app.start();
    await app.close();
    expect(factory).toHaveBeenCalledOnce();
    expect(session.disposeCalls()).toBe(1);
    expect(session.isDisposed()).toBe(true);
  });

  it("keeps native frame output split from host reads, resize, signals, and cleanup", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, {
        nativeSession: factory,
        interrupts: { process: processHooks },
      }),
    );

    await waitForInput(input);
    expect(output.listenerCount("resize")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(1);

    output.columns = 31;
    output.rows = 5;
    output.emit("resize");
    await eventually(() => expect(session.resizes).toContainEqual([31, 5]));
    input.emit("data", Uint8Array.from([0x61]));
    await eventually(() => expect(session.fedInput.length).toBeGreaterThan(0));

    expect(session.fedInput).toContainEqual(Uint8Array.from([0x61]));
    expect(session.resizes).toContainEqual([31, 5]);
    expect(output.bytes).toEqual([]);

    processHooks.emit("SIGTERM");
    const result = await running;
    expect(result.outcome).toBe("terminated");
    expect(result.signal).toBe("SIGTERM");
    expect(result.error).toBeNull();
    expect(result.close.outcome).toBe("closed");
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(session.disposeCalls()).toBe(1);
  });

  it("preserves unavailable when native input deadline ownership throws", async () => {
    const session = new FramedFakeNativeSession();
    Object.defineProperty(session, "pendingInputDeadline", {
      value: (): never => {
        throw new Error("native deadline failed");
      },
    });
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const running = runSourceApp(
      appOptions(input, output, {
        nativeSession: () => session,
      }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x61]));
    const result = await running;
    expect(result.outcome).toBe("unavailable");
    expect(result.error).not.toBeNull();
    expect(result.close.outcome).toBe("closed");
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(session.disposeCalls()).toBe(1);
  });
});
