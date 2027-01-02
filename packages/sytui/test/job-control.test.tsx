import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";

import {
  type SytuiAdvancedAppOptions,
  type SytuiJobControlHooks,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
  Input,
  run,
  Text,
  useApp,
} from "../src/index.ts";
import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { createTestFrameSource } from "./support/host-source.ts";
import type { SourceAppOptions } from "../src/host-source.ts";
import { omitUndefined } from "../src/runtime/optional.ts";
import { stripAnsiCsi, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";
import { eventually } from "./support/eventually.ts";

type TestProcessSignal = SytuiProcessSignal | "SIGCONT" | "SIGTSTP";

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

const withStop = (stop: () => void): { readonly jobControlStop: () => void } => ({
  jobControlStop: stop,
});

const ask = (suspend: () => void): void => suspend();
const ignore = (): void => undefined;

function visibleText(bytes: readonly number[]): string {
  return stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(bytes)));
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
    await eventually(() =>
      expect(visibleText(output.bytes.slice(outputBeforeResume))).toContain("job-control"),
    );

    processHooks.emit("SIGTERM");
    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    const resumedOutput = new TextDecoder().decode(
      Uint8Array.from(output.bytes.slice(outputBeforeResume)),
    );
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

  it("refuses suspend when nothing can stop the process", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const app = createSourceApp(
      appOptions(input, new TestOutput(), {
        jobControl: true,
        jobControlSource: processHooks,
        process: processHooks,
      }),
    );
    await app.start();
    expect(() => app.suspend()).toThrow(/stop the process/u);
    expect(input.rawCalls).toEqual([true]);
    await app.close();
  });

  it("says what job control needs on a terminal of its own", async () => {
    let suspend: () => void = ignore;
    function Screen() {
      const app = useApp();
      suspend = () => app.suspend();
      return createElement(Text, null, "up");
    }
    const handle = run(createElement(Screen), {
      advanced: {
        ...appOptions(new TestInput(), new TestOutput(), { jobControl: true }).advanced,
        remote: true,
      },
    });
    await handle.whenIdle();
    expect(() => suspend()).toThrow(
      expect.objectContaining({
        remedy: expect.stringMatching(/remote: false.*jobControlSource/u) as unknown,
      }),
    );
    handle.exit();
    await handle.waitUntilExit();
  });

  it("refuses suspend without a job-control boundary", async () => {
    const app = createSourceApp(appOptions(new TestInput(), new TestOutput(), { enabled: false }));
    await app.start();
    expect(() => app.suspend()).toThrow(/job-control boundary/u);
    await app.close();
  });

  it.each([
    [
      "suspends on Ctrl+Z that no handler takes",
      createElement(Text, null, "idle"),
      withStop,
      [true, false, true],
    ],
    [
      "leaves Ctrl+Z to a focused text field for undo",
      createElement(Input, { "aria-label": "name", autoFocus: true }),
      withStop,
      [true],
    ],
    [
      "leaves Ctrl+Z to a key handler that prevents the default",
      createElement(
        "button",
        { autoFocus: true, onKeyDown: (event: KeyboardEvent) => event.preventDefault() },
        "own",
      ),
      withStop,
      [true],
    ],
    [
      "suspends when a key handler only watches",
      createElement("button", { autoFocus: true, onKeyDown: () => undefined }, "watch"),
      withStop,
      [true, false, true],
    ],
    [
      "keeps running on Ctrl+Z when nothing can stop the process",
      createElement(Text, null, "idle"),
      () => ({}),
      [true],
    ],
  ])("%s", async (_name, element, stopOption, rawCalls) => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    // A continued process takes the terminal back before anything else runs.
    const stop = vi.fn<() => void>(() => processHooks.emit("SIGCONT"));
    const read = vi.fn<() => void>();
    const handle = run(element, {
      advanced: {
        ...appOptions(input, new TestOutput(), {
          enabled: false,
          jobControl: true,
          jobControlSource: processHooks,
          ...stopOption(stop),
          process: processHooks,
        }).advanced,
        onRead: read,
      },
    });
    await handle.whenIdle();
    await waitForInput(input);
    input.emit("data", Buffer.from("\u001a"));
    await eventually(() => expect(read).toHaveBeenCalled());
    // A stop leaves raw mode and takes it again; a key left to the app does neither.
    expect(input.rawCalls).toEqual(rawCalls);
    await handle.whenIdle();
    handle.exit();
    await handle.waitUntilExit();
  });

  it.each<[string, (suspend: () => void) => void, (suspend: () => void) => void]>([
    ["from onRead", ask, ignore],
    ["later in the tick that read it", queueMicrotask, ignore],
    ["from a key handler that only watches", ignore, ask],
  ])("suspends once when the app asks for it %s", async (_name, onRead, onKeyDown) => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const stop = vi.fn<() => void>(() => processHooks.emit("SIGCONT"));
    const read = vi.fn<() => void>();
    let suspend: () => void = ignore;
    function Own() {
      const app = useApp();
      suspend = () => app.suspend();
      return createElement("button", { autoFocus: true, onKeyDown: () => onKeyDown(suspend) }, "z");
    }
    const handle = run(createElement(Own), {
      advanced: {
        ...appOptions(input, new TestOutput(), {
          enabled: false,
          jobControl: true,
          jobControlSource: processHooks,
          jobControlStop: stop,
          process: processHooks,
        }).advanced,
        onRead: () => {
          read();
          onRead(suspend);
        },
      },
    });
    await handle.whenIdle();
    await waitForInput(input);
    input.emit("data", Buffer.from("\u001a"));
    await eventually(() => expect(read).toHaveBeenCalled());
    await handle.whenIdle();
    expect(stop).toHaveBeenCalledTimes(1);
    handle.exit();
    await handle.waitUntilExit();
  });
});
