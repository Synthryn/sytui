import { EventEmitter } from "node:events";
import type * as NodeFs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type * as NativeLoader from "../../src/host/native-loader.ts";
import { resolveProcessHooks } from "../../src/app-process-hooks.ts";
import {
  endTerminalLoan,
  markTerminalLent,
  releaseStderr,
  terminalLent,
} from "../../src/host/held-output.ts";
import {
  createStdioTerminal,
  lendStdioTerminal,
  type StdioTerminal,
  type StdioTerminalOptions,
} from "../../src/host/stdio.ts";
import { guardTerminalUntilExit } from "../../src/terminal-exit-guard.ts";
import {
  CLOSE_PLAN,
  DelayedOutput,
  FakeInput,
  FakeJobControlSource,
  FakeOutput,
  FakeResizeSource,
  OPEN_PLAN,
} from "./stdio-support.ts";

const fs = vi.hoisted(() => ({ written: [] as { descriptor: number; text: string }[] }));
const redirect = vi.hoisted(() => ({ events: [] as string[] }));
const typed = vi.hoisted(() => ({ unread: "" }));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof NodeFs>()),
  writeSync: (descriptor: number, data: string | Uint8Array, offset = 0): number => {
    const bytes = typeof data === "string" ? Buffer.from(data) : Buffer.from(data.subarray(offset));
    fs.written.push({ descriptor, text: bytes.toString() });
    return bytes.byteLength;
  },
}));

vi.mock("../../src/host/native-loader.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof NativeLoader>()),
  restoreNativeConsole: () => undefined,
  takeNativeUnreadInput: () => {
    const taken = Buffer.from(typed.unread);
    typed.unread = "";
    return taken;
  },
  loadNativeBinding: () => ({
    heldStderr: {
      hold: () => {
        redirect.events.push("hold");
        return true;
      },
      release: () => {
        redirect.events.push("release");
        return "";
      },
    },
  }),
}));

function written(output: FakeOutput): string {
  return output.writes.map((bytes) => Buffer.from(bytes).toString()).join("");
}

function setup(options: Partial<StdioTerminalOptions> = {}) {
  const input = new FakeInput();
  const output = new FakeOutput();
  const events: string[] = [];
  const hooks = {
    suspend: vi.fn<() => void>(() => void events.push("suspend")),
    resume: vi.fn<() => void>(() => void events.push("resume")),
    stop: vi.fn<() => void>(() => void events.push("stop")),
    interrupt: vi.fn<() => boolean>(() => false),
  };
  const terminal = createStdioTerminal({
    input,
    output,
    modes: { alternateScreen: true, cursor: true },
    ...options,
  });
  expect(terminal.handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
  return { input, output, events, hooks, terminal };
}

function forget(): void {
  fs.written.length = 0;
  redirect.events.length = 0;
  typed.unread = "";
}

/** Makes the process's stdout look like a terminal; returns the undo. */
function pretendStdoutIsTTY(): () => void {
  const earlier = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
  return () => {
    if (earlier === undefined) Reflect.deleteProperty(process.stdout, "isTTY");
    else Object.defineProperty(process.stdout, "isTTY", earlier);
  };
}

/** A scripted input in the place of the process's own, until the test ends. */
function standardInput(): FakeInput {
  const input = new FakeInput();
  const earlier = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", { configurable: true, value: input });
  onTestFinished(() => void Object.defineProperty(process, "stdin", { ...earlier }));
  return input;
}

/** Runs the exit guard's listeners and returns the restore writes they made. */
function exitProcess(output: object) {
  const before = process.listeners("exit");
  const release = guardTerminalUntilExit(true, () => null, output);
  const added = process.listeners("exit").filter((listener) => !before.includes(listener));
  fs.written.length = 0;
  for (const listener of added) listener.call(process, 0);
  release();
  return fs.written.filter(({ text }) => text.includes("\u001b[?1049l"));
}

/** The object whose `write` a capture accepts as the stream's own. */
function stdoutPrototype(): typeof process.stdout {
  const prototype: unknown = Object.getPrototypeOf(process.stdout);
  if (!isStdout(prototype)) throw new Error("stdout has no writable prototype");
  return prototype;
}

function isStdout(value: unknown): value is typeof process.stdout {
  return typeof value === "object" && value !== null && "write" in value;
}

/** A write the stream takes at once. */
function acknowledge(...args: unknown[]): boolean {
  const done = args.at(-1);
  if (typeof done === "function") queueMicrotask(() => void Reflect.apply(done, undefined, []));
  return true;
}

describe("lending the terminal", () => {
  const opened: StdioTerminal[] = [];
  const open = (options?: Partial<StdioTerminalOptions>) => {
    const context = setup(options);
    opened.push(context.terminal);
    return context;
  };

  beforeEach(forget);
  afterEach(async () => {
    for (const terminal of opened.splice(0)) await terminal.handle.close(CLOSE_PLAN);
  });

  it("restores the modes and stops reading before the work, and takes both back after", async () => {
    const { input, output, events, hooks, terminal } = open();
    const before = output.writes.length;
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    await loan.run(() => {
      expect(events).toEqual(["suspend"]);
      expect(input.paused).toBe(true);
      expect(input.isRaw).toBe(false);
      expect(written(output).includes("\u001b[?1049l")).toBe(true);
      expect(output.writes.length).toBeGreaterThan(before);
    });
    expect(loan.end()).toBe(true);

    expect(events).toEqual(["suspend", "resume"]);
    expect(input.paused).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(written(output).lastIndexOf("\u001b[?1049h")).toBeGreaterThan(
      written(output).lastIndexOf("\u001b[?1049l"),
    );
  });

  it("writes nothing more when ended twice", async () => {
    const { output, hooks, terminal } = open();
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    expect(loan.end()).toBe(true);
    const writes = output.writes.length;
    expect(loan.end()).toBe(true);

    expect(output.writes).toHaveLength(writes);
    expect(hooks.resume).toHaveBeenCalledTimes(1);
  });

  it("lets the work write while other output waits until the terminal returns", async () => {
    const { output, hooks, terminal } = open({ screenMode: "split-footer", footerHeight: 4 });
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    output.write("unrelated");
    await loan.run(async () => {
      await Promise.resolve();
      output.write("from work");
    });

    expect(written(output)).toContain("from work");
    expect(written(output)).not.toContain("unrelated");
    loan.end();
    await terminal.handle.close(CLOSE_PLAN);
    expect(written(output).split("unrelated")).toHaveLength(2);
  });

  it("prints held output once when the terminal closes during the loan", async () => {
    const { output, hooks, terminal } = open({ screenMode: "split-footer", footerHeight: 4 });
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    output.write("held line");

    await terminal.handle.close(CLOSE_PLAN);
    loan.end();

    expect(written(output).split("held line")).toHaveLength(2);
  });

  it("closes cleanly during a loan while a line from before it is still being written", async () => {
    const output = new DelayedOutput();
    const { hooks, terminal } = open({ output, screenMode: "split-footer", footerHeight: 4 });
    while (output.completions.length > 0) await output.settle();
    output.write("line from before\n");
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    expect(await terminal.handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    while (output.completions.length > 0) await output.settle();
    loan.end();
    while (output.completions.length > 0) await output.settle();

    expect(written(output).split("line from before")).toHaveLength(2);
  });

  it("releases standard error for the loan and holds it again after", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const restoreTTY = pretendStdoutIsTTY();
    try {
      const input = new FakeInput();
      const terminal = createStdioTerminal({
        input,
        output: process.stdout,
        outputIsTTY: true,
        modes: { alternateScreen: true },
      });
      terminal.handle.open(OPEN_PLAN);
      expect(redirect.events).toEqual(["hold"]);

      const loan = await lendStdioTerminal(terminal.handle, {
        suspend: () => undefined,
        resume: () => undefined,
        stop: () => undefined,
        interrupt: () => false,
      });
      expect(redirect.events).toEqual(["hold", "release"]);
      process.stderr.write("held during the loan");
      expect(fs.written.filter(({ descriptor }) => descriptor === 2)).toEqual([]);

      loan.end();
      expect(redirect.events).toEqual(["hold", "release", "hold"]);
      await terminal.handle.close(CLOSE_PLAN);
      expect(fs.written.filter(({ text }) => text === "held during the loan")).toHaveLength(1);
    } finally {
      releaseStderr();
      stdout.mockRestore();
      restoreTTY();
    }
  });

  it("leaves standard error held for the app on the process's terminal when another app lends and closes", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const restoreTTY = pretendStdoutIsTTY();
    try {
      const own = createStdioTerminal({
        input: new FakeInput(),
        output: process.stdout,
        outputIsTTY: true,
        modes: { alternateScreen: true },
      });
      own.handle.open(OPEN_PLAN);
      const channel = setup();
      const loan = await lendStdioTerminal(channel.terminal.handle, channel.hooks);
      loan.end();
      await channel.terminal.handle.close(CLOSE_PLAN);
      expect(redirect.events).toEqual(["hold"]);
      await own.handle.close(CLOSE_PLAN);
      expect(redirect.events).toEqual(["hold", "release"]);
    } finally {
      releaseStderr();
      stdout.mockRestore();
      restoreTTY();
    }
  });

  it("outlasts the loan of an app on another terminal", async () => {
    const footer = { screenMode: "split-footer", footerHeight: 4 } as const;
    const first = open(footer);
    const second = open(footer);
    const loan = await lendStdioTerminal(first.terminal.handle, first.hooks);
    const other = await lendStdioTerminal(second.terminal.handle, second.hooks);
    loan.end();
    await other.run(() => void second.output.write("from work"));
    expect(written(second.output)).toContain("from work");
    other.end();
  });

  it("prints inline lines still waiting for a frame when the process exits", async () => {
    const stdout = vi.spyOn(stdoutPrototype(), "write").mockImplementation(acknowledge);
    const restoreTTY = pretendStdoutIsTTY();
    try {
      const terminal = createStdioTerminal({
        input: new FakeInput(),
        output: process.stdout,
        outputIsTTY: true,
        modes: {},
        screenMode: "split-footer",
        footerHeight: 3,
      });
      terminal.handle.open(OPEN_PLAN);
      process.stdout.write("before the first frame\n");
      exitProcess(process.stdout);
      expect(fs.written.map(({ text }) => text).join("")).toContain("before the first frame");
      await terminal.handle.close(CLOSE_PLAN);
    } finally {
      releaseStderr();
      stdout.mockRestore();
      restoreTTY();
    }
  });

  it("ignores Ctrl+C and Ctrl+\\ on the process's terminal and then restores the earlier listeners in order", async () => {
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    process.on("SIGINT", first);
    process.on("SIGINT", second);
    const earlier = process.rawListeners("SIGINT");
    const quit = process.rawListeners("SIGQUIT");
    try {
      const { hooks, terminal } = open({ processTerminal: true });
      const loan = await lendStdioTerminal(terminal.handle, hooks);

      process.emit("SIGINT", "SIGINT");
      expect(first).not.toHaveBeenCalled();
      expect(process.listenerCount("SIGINT")).toBeGreaterThan(0);
      expect(process.listenerCount("SIGQUIT")).toBeGreaterThan(0);
      loan.end();

      expect(process.rawListeners("SIGINT")).toEqual(earlier);
      expect(process.rawListeners("SIGQUIT")).toEqual(quit);
    } finally {
      process.removeListener("SIGINT", first);
      process.removeListener("SIGINT", second);
    }
  });

  it("leaves the signals of the process as they are on another terminal", async () => {
    const interrupted = vi.fn<() => void>();
    process.on("SIGINT", interrupted);
    const earlier = process.rawListeners("SIGINT");
    try {
      const { hooks, terminal } = open();
      const loan = await lendStdioTerminal(terminal.handle, hooks);
      expect(process.rawListeners("SIGINT")).toEqual(earlier);
      process.emit("SIGINT", "SIGINT");
      expect(interrupted).toHaveBeenCalledOnce();
      loan.end();
    } finally {
      process.removeListener("SIGINT", interrupted);
    }
  });

  it("restores no listener of an app that ended during the loan", async () => {
    const hooks = resolveProcessHooks(undefined);
    const ended = vi.fn<() => void>();
    const earlier = process.rawListeners("SIGINT");
    hooks.on("SIGINT", ended);
    const own = open({ processTerminal: true });
    const loan = await lendStdioTerminal(own.terminal.handle, own.hooks);
    hooks.removeListener("SIGINT", ended);
    loan.end();
    expect(process.rawListeners("SIGINT")).toEqual(earlier);
  });

  it("goes on when an earlier loan of the same terminal ends late", () => {
    const [output, first, second] = [{}, {}, {}];
    markTerminalLent(output, first);
    markTerminalLent(output, second);
    endTerminalLoan(output, first);
    expect(terminalLent(output)).toBe(true);
    endTerminalLoan(output, second);
    expect(terminalLent(output)).toBe(false);
  });

  it("does not close on an interrupt from an injected signal source", async () => {
    // FakeSignalSource calls every listener, whatever the signal.
    const signalSource = new EventEmitter();
    const { hooks, terminal, input } = open({ signalSource });
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    signalSource.emit("SIGINT");
    signalSource.emit("SIGQUIT");

    expect(loan.end()).toBe(true);
    expect(input.paused).toBe(false);
  });

  it("stops the process on Ctrl+Z without restoring again, and SIGCONT does not reclaim", async () => {
    const jobControlSource = new FakeJobControlSource();
    const { input, output, events, hooks, terminal } = open({
      jobControl: true,
      jobControlSource,
    });
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    const writes = output.writes.length;

    jobControlSource.emit("SIGTSTP");
    jobControlSource.emit("SIGCONT");

    expect(events).toEqual(["suspend", "stop"]);
    expect(output.writes).toHaveLength(writes);
    expect(input.paused).toBe(true);
    expect(loan.end()).toBe(true);
    expect(events).toEqual(["suspend", "stop", "resume"]);
  });

  it("reports the new size only when the terminal returns", async () => {
    const resizeSource = new FakeResizeSource();
    const { output, hooks, terminal } = open({ resizeSource });
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    output.columns = 61;
    output.rows = 17;
    resizeSource.columns = 61;
    resizeSource.rows = 17;
    resizeSource.emit();
    output.emit("resize");
    expect(terminal.handle.geometry.terminalWidth).toBe(100);
    loan.end();

    expect(terminal.handle.geometry).toMatchObject({ terminalWidth: 61, terminalHeight: 17 });
  });

  it("restores once when the terminal closes during the loan", async () => {
    const { output, hooks, terminal } = open();
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    const restores = () => written(output).split("\u001b[?1049l").length - 1;
    expect(restores()).toBe(1);

    await terminal.handle.close(CLOSE_PLAN);
    expect(loan.end()).toBe(false);

    expect(restores()).toBe(1);
    expect(hooks.resume).not.toHaveBeenCalled();
  });

  it.each([
    [
      "hands what was typed while it was given away to an app that keeps Ctrl+C",
      false,
      { outcome: "input", input: Uint8Array.from(Buffer.from("a\u0003b")) },
    ],
    ["hands nothing on once a Ctrl+C has ended the app", true, { outcome: "eof" }],
  ])("%s, and waits for nothing", async (_, ends, read) => {
    const { hooks, terminal } = setup({ input: standardInput() });
    hooks.interrupt.mockReturnValue(ends);
    typed.unread = "a\u001b[<35;4;4M\u0003\u001b[0nb";
    // The app reads no further until the loan is over, as one does whose handler waits for it.
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    expect(hooks.interrupt).toHaveBeenCalledOnce();
    expect(loan.end()).toBe(true);
    terminal.handle.enqueue({ outcome: "eof" });
    await expect(terminal.handle.read()).resolves.toMatchObject(read);
    await terminal.handle.close(CLOSE_PLAN);
  });

  it("leaves what was typed at the process's terminal to the app that reads there", async () => {
    const { hooks, terminal } = open();
    typed.unread = "a\u0003b";
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    expect(hooks.interrupt).not.toHaveBeenCalled();
    loan.end();
    await terminal.handle.close(CLOSE_PLAN);
    expect(typed.unread).toBe("a\u0003b");
  });

  it.each([
    ["the output fails", ({ output }: ReturnType<typeof setup>) => void output.emit("error")],
    [
      "nobody asked to keep it",
      ({ terminal }: ReturnType<typeof setup>) => void terminal.handle.close(CLOSE_PLAN),
    ],
  ])("forgets what was typed when the app ends and %s", (_, end) => {
    const context = setup({ input: standardInput() });
    typed.unread = "typed";
    end(context);
    expect(typed.unread).toBe("");
  });

  it("forgets what was typed when the terminal cannot be opened", () => {
    const input = standardInput();
    input.setRawMode = () => {
      throw new Error("raw mode failed");
    };
    const terminal = createStdioTerminal({ input, output: new FakeOutput() });
    typed.unread = "typed";
    expect(terminal.handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(typed.unread).toBe("");
  });

  it("refuses a second loan and a closed terminal", async () => {
    const { hooks, terminal } = open();
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    await expect(lendStdioTerminal(terminal.handle, hooks)).rejects.toThrow("already lent");
    loan.end();
    await terminal.handle.close(CLOSE_PLAN);
    await expect(lendStdioTerminal(terminal.handle, hooks)).rejects.toThrow("not open");
  });

  it("takes everything back when giving the terminal away fails", async () => {
    const { input, hooks, terminal } = open();
    hooks.suspend.mockImplementationOnce(() => {
      throw new Error("session refused");
    });

    await expect(lendStdioTerminal(terminal.handle, hooks)).rejects.toThrow("session refused");

    expect(input.paused).toBe(false);
    expect(input.isRaw).toBe(true);
    const loan = await lendStdioTerminal(terminal.handle, hooks);
    expect(loan.end()).toBe(true);
  });
});

describe("process exit around a loan", () => {
  beforeEach(forget);

  it("writes no restore bytes during a loan and writes them once after it", async () => {
    const { output, hooks, terminal } = setup();
    const loan = await lendStdioTerminal(terminal.handle, hooks);

    expect(exitProcess(output)).toEqual([]);
    loan.end();
    expect(exitProcess(output)).toHaveLength(1);
    await terminal.handle.close(CLOSE_PLAN);
  });

  it("still restores after a loan that failed to start", async () => {
    const { output, hooks, terminal } = setup();
    hooks.suspend.mockImplementationOnce(() => {
      throw new Error("session refused");
    });

    await expect(lendStdioTerminal(terminal.handle, hooks)).rejects.toThrow("session refused");

    expect(exitProcess(output)).toHaveLength(1);
    await terminal.handle.close(CLOSE_PLAN);
  });
});
