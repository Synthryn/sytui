import type * as ChildProcess from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  run,
  useApp,
  useClipboard,
  useEnvironment,
  useNotify,
  type AppControls,
  type RunOptions,
  type SytuiClipboard,
  type SytuiEnvironment,
  type SytuiNotify,
} from "../src/index.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { eventually } from "./support/eventually.ts";

/** What the process was asked for, by door: programs, signals, its streams and its variables. */
const used = vi.hoisted(() => ({
  programs: [] as string[],
  signals: [] as string[],
  streams: [] as string[],
  variables: new Set<string>(),
}));

const fakeChild = vi.hoisted(() => (program: string) => {
  used.programs.push(program);
  const stream = { on: () => undefined, once: () => undefined, end: () => undefined };
  const child = {
    stdin: stream,
    stdout: stream,
    stderr: stream,
    kill: () => true,
    unref: () => undefined,
    on: (event: string, listener: (code: number) => void) => {
      if (event === "close") queueMicrotask(() => listener(0));
      return child;
    },
    once: (event: string, listener: (code: number) => void) => child.on(event, listener),
  };
  return child;
});

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: fakeChild,
  fork: fakeChild,
  exec: fakeChild,
  execFile: fakeChild,
  execSync: (program: string) => {
    used.programs.push(program);
    return "";
  },
  execFileSync: (program: string) => {
    used.programs.push(program);
    return "";
  },
  spawnSync: (program: string) => {
    used.programs.push(program);
    return { status: 1, stdout: "", stderr: "" };
  },
}));

/**
 * Variables that set up the whole process, whoever watches it. Every other one describes the
 * terminal the process was started on, or the person in front of it.
 */
const PROCESS_WIDE: ReadonlySet<string> = new Set([
  // Development or production build, for React and the checks of this package.
  "NODE_ENV",
  // The program was started by `sytui dev`.
  "SYTUI_DEV",
  // One log file for the process, which the operator reads.
  "SYTUI_LOG",
  // Measures the program, not the person.
  "SYTUI_PROFILE",
  // A descriptor a recorder opened.
  "SYTUI_SETTLED_FD",
  // How long this program waits behind an Escape.
  "SYTUI_ESCAPE_TIMEOUT_MS",
  // Whether this program takes Shift+click from a terminal.
  "SYTUI_SHIFT_CLICK",
  // Whether the links of this program may name files.
  "SYTUI_FILE_LINKS",
]);

const SERVER_VARIABLES = {
  TMUX: "/tmp/tmux-of-the-process,1,0",
  TERM: "tmux-256color",
  TERM_PROGRAM: "tmux",
  COLORTERM: "truecolor",
  LC_ALL: "de_DE.UTF-8",
  SYTUI_REDUCED_MOTION: "1",
  SYTUI_COLOR_SCHEME: "light",
  DISPLAY: ":0",
  WAYLAND_DISPLAY: "",
  SSH_TTY: "",
  SSH_CLIENT: "",
};

const PROCESS_EVENTS = /^SIG|^uncaughtException|^unhandledRejection/u;

class ProcessInput extends TestInputStream {
  override on(event: string, listener: (...arguments_: unknown[]) => void): this {
    used.streams.push(`stdin.on ${event}`);
    return super.on(event, listener);
  }

  override pause(): this {
    used.streams.push("stdin.pause");
    return super.pause();
  }

  override resume(): this {
    used.streams.push("stdin.resume");
    return super.resume();
  }

  override setRawMode(enabled: boolean): this {
    used.streams.push("stdin.setRawMode");
    return super.setRawMode(enabled);
  }
}

class ProcessOutput extends TestOutputStream {
  override write(...arguments_: unknown[]): boolean {
    used.streams.push("stdout.write");
    return super.write(...arguments_);
  }
}

/** Counts the variables this package reads; the runtime and the test runner read their own. */
function noteVariable(name: string | symbol): void {
  if (typeof name !== "string" || PROCESS_WIDE.has(name)) return;
  // The frames: this function, the trap, and who read.
  const reader = new Error("read").stack?.split("\n")[3];
  if (reader?.includes("/sytui/src/") === true) used.variables.add(name);
}

interface WatchedProcess {
  readonly input: TestInputStream;
  readonly output: TestOutputStream;
  readonly restore: () => void;
}

function watchProcess(connection: string): WatchedProcess {
  const input = new ProcessInput(60, 12);
  const output = new ProcessOutput(60, 12);
  const environment = process.env;
  for (const [name, value] of Object.entries(SERVER_VARIABLES)) vi.stubEnv(name, value);
  vi.stubEnv("SSH_CONNECTION", connection);
  const streams = Object.entries({ stdin: input, stdout: output }).map(([name, value]) => {
    const earlier = Object.getOwnPropertyDescriptor(process, name);
    Object.defineProperty(process, name, { configurable: true, value });
    return () => void Object.defineProperty(process, name, { ...earlier });
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => {
    used.streams.push("stderr.write");
    return true;
  });
  vi.spyOn(process, "kill").mockImplementation((_pid, signal) => {
    used.signals.push(`kill ${String(signal)}`);
    return true;
  });
  for (const method of ["on", "removeListener"] as const) {
    const actual = process[method];
    vi.spyOn(process, method).mockImplementation((...arguments_: unknown[]) => {
      const event = String(arguments_[0]);
      if (PROCESS_EVENTS.test(event)) used.signals.push(`${method} ${event}`);
      Reflect.apply(actual, process, arguments_);
      return process;
    });
  }
  process.env = new Proxy(environment, {
    get: (target, name) => {
      noteVariable(name);
      const value: unknown = Object.getOwnPropertyDescriptor(target, name)?.value;
      return value;
    },
    getOwnPropertyDescriptor: (target, name) => {
      noteVariable(name);
      return Object.getOwnPropertyDescriptor(target, name);
    },
  });
  return {
    input,
    output,
    restore: () => {
      process.env = environment;
      vi.restoreAllMocks();
      for (const restore of streams) restore();
      vi.unstubAllEnvs();
    },
  };
}

interface Shown {
  readonly app: AppControls;
  readonly clipboard: SytuiClipboard;
  readonly environment: SytuiEnvironment;
  readonly notify: SytuiNotify;
}
let shown: Shown | null = null;

function App() {
  shown = {
    app: useApp(),
    clipboard: useClipboard(),
    environment: useEnvironment(),
    notify: useNotify(),
  };
  return (
    <div>
      <a href="https://example.com/">open me</a>
      <p>some words</p>
    </div>
  );
}

function Broken(): never {
  throw new Error("the app broke");
}

const click = (column: number, row: number): string =>
  `\u001b[<0;${column};${row}M\u001b[<0;${column};${row}m`;
const drag = (row: number): string => `\u001b[<0;1;${row}M\u001b[<32;6;${row}M\u001b[<0;6;${row}m`;
/** The row the link is on, counted from 1; 0 while it is not drawn. */
const linkRow = (output: TestOutputStream): number =>
  output.snapshot().cells.findIndex((row) =>
    row
      .map(({ text }) => text)
      .join("")
      .includes("open me"),
  ) + 1;

/** Start, link, selection, copy, paste, notification, loan, Ctrl+Z, resize, error and end. */
async function live(
  input: TestInputStream,
  output: TestOutputStream,
  advanced: NonNullable<RunOptions["advanced"]>,
) {
  const handle = run(<App />, { advanced, copyOnSelect: true, onError: () => undefined });
  await eventually(() => expect(linkRow(output)).toBeGreaterThan(0));
  await handle.whenIdle();
  if (shown === null) throw new Error("the app did not render");
  const { app, clipboard, environment, notify } = shown;
  const row = linkRow(output);
  input.feed(click(2, row));
  input.feed(drag(row + 1));
  await handle.whenIdle();
  const copy = await clipboard.write("a copied line");
  const paste = await clipboard.receivePaste(process.execPath);
  await notify({ title: "done" });
  const read = await app.withTerminal(() =>
    clipboard.read({ localHelper: true, mimeTypes: ["text/plain"] }),
  );
  await handle.whenIdle();
  input.feed("\u001a");
  await handle.whenIdle();
  output.columns = 50;
  output.emit("resize");
  await handle.whenIdle();
  handle.rerender(<Broken />);
  await handle.waitUntilExit().catch(() => undefined);
  return { copy, paste, read, environment, locale: (await handle.config).locale };
}

function forget(): void {
  used.programs.length = 0;
  used.signals.length = 0;
  used.streams.length = 0;
  used.variables.clear();
  shown = null;
}

describe("the terminal, clipboard, browser, signals and variables of the process", () => {
  let watched: WatchedProcess | undefined;
  const watch = (connection = ""): WatchedProcess => (watched = watchProcess(connection));
  beforeEach(forget);
  afterEach(() => watched?.restore());

  it.each([
    ["with its options left out", {}, false],
    ["with the options of the guide", { remote: true }, true],
    [
      "in a split footer",
      {
        remote: true,
        screenMode: "split-footer" as const,
        footerHeight: 4,
        mouseCapture: "capture" as const,
      },
      true,
    ],
  ])("are not touched by an app on a channel, %s", async (_, options, ssh) => {
    watch();
    const input = new TestInputStream(60, 12);
    const output = new TestOutputStream(60, 12);
    const environment = { term: "xterm-256color" };
    const result = await live(input, output, { ...options, input, output, environment });
    expect(used).toEqual({ programs: [], signals: [], streams: [], variables: new Set() });
    expect(result).toMatchObject({
      copy: { ok: false, code: "SYTUI_CLIPBOARD_WRITE_FAILED" },
      read: { ok: false },
      paste: { ok: true, source: "paths", files: [{ local: false }] },
      locale: "en-US",
      environment: {
        ssh: { value: ssh },
        multiplexer: { value: null },
        evidence: { variables: { TERM: "xterm-256color" } },
      },
    });
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ["at the machine", "", { opener: true, helper: true }],
    ["over SSH", "203.0.113.5 5 203.0.113.6 22", { opener: false, helper: false }],
  ])("serve the app the process was started for, %s", async (_, connection, expected) => {
    const { input, output } = watch(connection);
    const result = await live(input, output, { input });
    process.exitCode = undefined;
    expect({
      opener: used.programs.some((program) => /^(?:open|xdg-open)$|rundll32/u.test(program)),
      helper: used.programs.some((program) => /^(?:pbpaste|xclip|wl-paste)$/u.test(program)),
    }).toEqual(expected);
    expect(used.programs).toContain("tmux");
    expect(used.signals).toEqual(
      expect.arrayContaining([
        "on SIGINT",
        "removeListener SIGINT",
        "on uncaughtException",
        "on SIGWINCH",
        "on SIGTSTP",
        "kill SIGSTOP",
      ]),
    );
    expect(used.streams).toEqual(
      expect.arrayContaining([
        "stdin.on data",
        "stdin.pause",
        "stdin.resume",
        "stdin.setRawMode",
        "stdout.write",
      ]),
    );
    expect([...used.variables]).toEqual(expect.arrayContaining(["TMUX", "TERM", "LC_ALL"]));
    expect(result).toMatchObject({
      copy: { ok: true, transport: "tmux-buffer" },
      paste: { ok: true, source: "paths", files: [{ local: true }] },
      locale: "de-DE",
      environment: { multiplexer: { value: "tmux" } },
    });
  });
});
