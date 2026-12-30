import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import type * as NativeLoader from "../src/host/native-loader.ts";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import { createSourceApp } from "../src/host-app.ts";

import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
import { ready } from "./public-facade-support.tsx";

const created: FramedFakeNativeSession[] = [];

// A host-owned terminal leases the headless session the loader creates; Rust refuses its suspend.
vi.mock("../src/host/native-loader.ts", async (importOriginal) => {
  const original = await importOriginal<typeof NativeLoader>();
  return {
    ...original,
    createNativeSession: (...args: Parameters<typeof original.createNativeSession>) => {
      if (args[0]?.headless !== true) return original.createNativeSession(...args);
      const session = new FramedFakeNativeSession(true);
      registerLoadedNativeSession(session);
      created.push(session);
      return session;
    },
  };
});

describe("job control under host terminal ownership", () => {
  it("stops the process without asking the headless session to suspend", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const signals = new EventEmitter();
    const stop = vi.fn<() => void>();
    const app = createSourceApp({
      ...appOptions(input, output, {
        interrupts: { jobControl: true, jobControlSource: signals, jobControlStop: stop },
      }),
      source: ready(),
    });
    const running = app.run();
    await waitForInput(input);
    await app.whenIdle();

    app.suspend();
    expect(stop).toHaveBeenCalledTimes(1);
    signals.emit("SIGCONT");
    expect(app.snapshot.state).toBe("active");
    expect(created).toHaveLength(1);

    await app.close();
    await running;
    expect(created[0]?.terminalControl).toEqual([]);
  });

  it("reads the size again on resume, for a resize made while the process was stopped", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    // A terminal stream learns of a new size from a signal or when asked to read it.
    const resized = Object.assign(output, {
      _refreshSize: (): void => {
        output.columns = 30;
        output.rows = 6;
        output.emit("resize");
      },
    });
    const signals = new EventEmitter();
    const app = createSourceApp({
      ...appOptions(input, resized, {
        interrupts: { jobControl: true, jobControlSource: signals, jobControlStop: () => {} },
      }),
      source: ready(),
    });
    const running = app.run();
    await waitForInput(input);
    await app.whenIdle();

    app.suspend();
    signals.emit("SIGCONT");

    await vi.waitFor(() => expect(created.at(-1)?.resizes).toContainEqual([30, 6]));
    await app.close();
    await running;
  });
});
