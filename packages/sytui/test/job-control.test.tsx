import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";

import {
  type SytuiAdvancedAppOptions,
  type SytuiJobControlHooks,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import type { StdioInputStream, StdioOutputStream } from "../src/host/index.ts";
import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { createTestFrameSource } from "./support/host-source.ts";
import type { SourceAppOptions } from "../src/host-source.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

type TestProcessSignal = SytuiProcessSignal | "SIGCONT" | "SIGTSTP";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  rows = 20;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class TestProcessHooks implements SytuiProcessHooks, SytuiJobControlHooks {
  readonly #listeners = new Map<TestProcessSignal, Set<() => void>>();

  on(signal: TestProcessSignal, listener: () => void): this {
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: TestProcessSignal, listener: () => void): this {
    this.#listeners.get(signal)?.delete(listener);
    return this;
  }

  raise(_signal: SytuiProcessSignal): void {}

  onFailure(_event: SytuiProcessFailureEvent, _listener: (cause: unknown) => void): this {
    return this;
  }

  removeFailureListener(
    _event: SytuiProcessFailureEvent,
    _listener: (cause: unknown) => void,
  ): this {
    return this;
  }

  rethrow(_cause: unknown): void {}

  emit(signal: TestProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: TestProcessSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  interrupts: SytuiAdvancedAppOptions["interrupts"],
): SourceAppOptions<null> {
  return {
    advanced: omitUndefined({
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      interrupts,
      output,
    }),
    source: createTestFrameSource({
      initialState: null,
      render: () => createElement("text", null, "job-control"),
    }),
  };
}

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

const ANSI_CSI = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-?]*[ -/]*[@-~]`, "gu");

function visibleText(bytes: readonly number[]): string {
  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(ANSI_CSI, "");
}

describe("sytui job-control lifecycle", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("restores modes and repaints after a continue in runSourceApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, { jobControlSource: processHooks, process: processHooks }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(1);
    expect(processHooks.listenerCount("SIGCONT")).toBe(1);
    processHooks.emit("SIGCONT");
    processHooks.emit("SIGTSTP");
    processHooks.emit("SIGTSTP");
    expect(input.rawCalls).toEqual([true, false]);
    const outputBeforeResume = output.bytes.length;
    processHooks.emit("SIGCONT");
    processHooks.emit("SIGCONT");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(input.rawCalls).toEqual([true, false, true]);

    processHooks.emit("SIGTERM");
    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    const resumedOutput = new TextDecoder().decode(
      Uint8Array.from(output.bytes.slice(outputBeforeResume)),
    );
    expect(visibleText(output.bytes.slice(outputBeforeResume))).toContain("job-control");
    expect(resumedOutput).toContain("\u001b[2J");
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    expect(processHooks.listenerCount("SIGCONT")).toBe(0);
    expect(input.rawCalls).toEqual([true, false, true, false]);
  });

  it("supports caller-managed job-control boundaries through createSourceApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const source = createTestFrameSource({
      initialState: { text: "job-control" },
      render: (state) => createElement("text", null, state.text),
    });
    const app = createSourceApp({
      ...appOptions(input, output, {
        jobControl: true,
        jobControlSource: processHooks,
        process: processHooks,
      }),
      source,
    });

    await app.start();
    const initialOutput = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(visibleText(output.bytes)).toContain("job-control");
    expect(initialOutput).toContain("\u001b[2J");
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(1);
    expect(processHooks.listenerCount("SIGCONT")).toBe(1);
    processHooks.emit("SIGTSTP");
    const outputBeforeContinue = output.bytes.length;
    // Keep the newer snapshot available without scheduling output while suspended.
    source.setState({ text: "resumed-frame" });
    processHooks.emit("SIGCONT");
    processHooks.emit("SIGCONT");
    await app.whenIdle();
    expect(input.rawCalls).toEqual([true, false, true]);
    const resumedOutput = new TextDecoder().decode(
      Uint8Array.from(output.bytes.slice(outputBeforeContinue)),
    );
    expect(visibleText(output.bytes.slice(outputBeforeContinue))).toContain("resumed-frame");
    expect(resumedOutput).toContain("\u001b[2J");
    const outputAfterResume = output.bytes.length;
    await app.whenIdle();
    expect(output.bytes.length).toBe(outputAfterResume);

    await app.close();
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    expect(processHooks.listenerCount("SIGCONT")).toBe(0);
    expect(input.rawCalls).toEqual([true, false, true, false]);
  });

  it("suspends on request with interrupts disabled and repaints on continue", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const stop = vi.fn<() => void>();
    const app = createSourceApp(
      appOptions(input, output, {
        enabled: false,
        jobControl: true,
        jobControlSource: processHooks,
        jobControlStop: stop,
        process: processHooks,
      }),
    );

    await app.start();
    app.suspend();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(input.rawCalls).toEqual([true, false]);
    const before = output.bytes.length;
    processHooks.emit("SIGCONT");
    await app.whenIdle();
    expect(input.rawCalls).toEqual([true, false, true]);
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes.slice(before)))).toContain(
      "\u001b[2J",
    );
    await app.close();
  });

  it("refuses suspend without a job-control boundary", async () => {
    const app = createSourceApp(appOptions(new TestInput(), new TestOutput(), { enabled: false }));
    await app.start();
    expect(() => app.suspend()).toThrow(/job-control boundary/u);
    await app.close();
  });
});
