import { describe, expect, it, vi } from "vitest";

import { runApp } from "../src/index.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import {
  appOptions,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForInput,
} from "./public-facade-fixtures.tsx";

describe("native terminal ownership", () => {
  it("keeps native frame output split from host reads, resize, signals, and cleanup", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runApp(
      appOptions(input, output, {
        nativeSession: factory,
        interrupts: { process: processHooks },
      }),
    );

    await waitForInput(input);
    expect(output.listenerCount("resize")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(1);

    input.emit("data", Uint8Array.from([0x61]));
    output.columns = 31;
    output.rows = 5;
    output.emit("resize");
    await expect.poll(() => session.fedInput.length).toBeGreaterThan(0);
    await expect.poll(() => session.resizes.length).toBeGreaterThan(0);

    expect(session.fedInput).toContainEqual(Uint8Array.from([0x61]));
    expect(session.resizes).toContainEqual([31, 5]);
    expect(output.bytes).toEqual([]);

    processHooks.emit("SIGTERM");
    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(session.disposeCalls()).toBe(1);
  });
});
