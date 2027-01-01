import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChildSession } from "../../src/components/terminal-surface/terminal-surface-session.ts";
import type {
  ChildProcessHandle,
  ChildProcessProvider,
  ChildProcessState,
  ChildScreen,
} from "../../src/jsx/index.ts";

const SCREEN: ChildScreen = {
  columns: 40,
  rows: 1,
  cursor: null,
  alternate: false,
  applicationCursor: false,
  bracketedPaste: false,
  mouse: 0,
  mouseSgr: false,
  historyRows: 0,
  scrolledOff: 0,
  scrolledRows: 0,
  styles: [],
  lines: [[]],
};

/** A real PTY can end before the session polls it: after `end`, write and resize throw while the session still believes the child runs. */
function child(nativeState: ChildProcessState) {
  const closed = new Error("child PTY is closed");
  const state = { native: "running" as ChildProcessState, ended: false };
  const writes: Uint8Array[] = [];
  const reject = (): void => {
    if (state.ended) throw closed;
  };
  const handle: ChildProcessHandle = {
    poll: () => ({
      state: state.native,
      changed: false,
      exitCode: state.native === "exited" ? 4 : null,
      signal: null,
      error: state.native === "failed" ? "PTY read failed" : null,
      title: null,
      clipboard: null,
      bells: 0,
    }),
    screen: () => SCREEN,
    write: (bytes) => {
      reject();
      writes.push(bytes);
    },
    resize: reject,
    close: () => undefined,
  };
  const provider: ChildProcessProvider = { spawn: () => handle };
  const onExit = vi.fn<(exit: { code: number | null; signal: number | null }) => void>();
  const onError = vi.fn<(message: string) => void>();
  const session = new ChildSession({
    provider,
    executable: "x",
    args: [],
    cwd: undefined,
    onExit,
    onError,
    onTitle: () => undefined,
    onBell: () => undefined,
    onClipboardWrite: () => undefined,
  });
  session.start(40, 1);
  const end = (): void => {
    state.ended = true;
    state.native = nativeState;
  };
  return { session, onExit, onError, writes, end, closed };
}

describe("ChildSession reaching a child that has just ended", () => {
  const sessions: ChildSession[] = [];
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  it("reports the exit instead of throwing when a resize or write finds the child gone", () => {
    const t = child("exited");
    sessions.push(t.session);
    expect(t.session.write(new Uint8Array([1]))).toBe(true);
    t.end();

    expect(() => {
      t.session.resize(50, 8);
    }).not.toThrow();
    expect(t.session.getSnapshot().state).toBe("exited");
    expect(t.onExit).toHaveBeenCalledWith({ code: 4, signal: null });
    expect(t.session.write(new Uint8Array([2]))).toBe(false);
    expect(t.writes).toEqual([new Uint8Array([1])]);
  });

  it("drops a write to a child that ended between polls and says it was not delivered", () => {
    const t = child("exited");
    sessions.push(t.session);
    t.end();
    expect(t.session.write(new Uint8Array([3]))).toBe(false);
    expect(t.session.getSnapshot().state).toBe("exited");
    expect(t.onExit).toHaveBeenCalledTimes(1);
  });

  it("keeps the child when it refuses a write and still runs", () => {
    const t = child("running");
    sessions.push(t.session);
    t.end();
    expect(t.session.write(new Uint8Array([4]))).toBe(false);
    expect(t.session.getSnapshot().state).toBe("running");
    expect(t.onExit).not.toHaveBeenCalled();
  });

  it("fails only the pane when a resize throws and the child still runs", () => {
    const t = child("running");
    sessions.push(t.session);
    t.end();
    expect(() => {
      t.session.resize(50, 8);
    }).not.toThrow();
    expect(t.session.getSnapshot()).toEqual({
      state: "failed",
      screen: SCREEN,
      error: t.closed.message,
    });
    expect(t.session.write(new Uint8Array([5]))).toBe(false);
    expect(t.onExit).not.toHaveBeenCalled();
    expect(t.onError).toHaveBeenCalledExactlyOnceWith(t.closed.message);
  });

  it("reports a terminal that failed as an error, not as an exit", () => {
    const t = child("failed");
    sessions.push(t.session);
    t.end();
    t.session.write(new Uint8Array([6]));
    expect(t.onError).toHaveBeenCalledExactlyOnceWith("PTY read failed");
    expect(t.onExit).not.toHaveBeenCalled();
  });
});

describe("ChildSession history", () => {
  it("keeps the rows in view while output arrives and the history is full", () => {
    vi.useFakeTimers();
    const historyRows = 1_024;
    // The child printed its line numbers, one a row; `last` is the row on the screen.
    let last = 2_000;
    const handle: ChildProcessHandle = {
      poll: () => ({
        state: "running",
        changed: true,
        exitCode: null,
        signal: null,
        error: null,
        title: null,
        clipboard: null,
        bells: 0,
      }),
      screen: (back = 0) => {
        const scrolledRows = Math.min(back, historyRows);
        const text = String(last - scrolledRows);
        return {
          ...SCREEN,
          historyRows,
          scrolledOff: last,
          scrolledRows,
          lines: [[{ text, style: 0 }]],
        };
      },
      write: () => undefined,
      resize: () => undefined,
      close: () => undefined,
    };
    const session = new ChildSession({
      provider: { spawn: () => handle },
      executable: "x",
      args: [],
      cwd: undefined,
      onExit: () => undefined,
      onError: () => undefined,
      onTitle: () => undefined,
      onBell: () => undefined,
      onClipboardWrite: () => undefined,
    });
    const shown = () => session.getSnapshot().screen?.lines[0]?.[0]?.text;
    try {
      session.start(40, 1);
      session.scrollBy(-10);
      expect(shown()).toBe("1990");
      last += 25;
      vi.advanceTimersByTime(20);
      expect(shown()).toBe("1990");
      expect(session.getSnapshot().screen?.scrolledRows).toBe(35);
      session.scrollBy(35);
      expect(shown()).toBe("2025");
      last += 1;
      vi.advanceTimersByTime(20);
      expect(shown()).toBe("2026");
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });
});

describe("ChildSession notices", () => {
  it("records a clipboard text the child's terminal refused", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-child-log-"));
    const file = join(directory, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    const handle: ChildProcessHandle = {
      poll: () => ({
        state: "running",
        changed: false,
        exitCode: null,
        signal: null,
        error: null,
        title: null,
        clipboard: null,
        clipboardRefused: true,
        bells: 0,
      }),
      screen: () => SCREEN,
      write: () => undefined,
      resize: () => undefined,
      close: () => undefined,
    };
    const session = new ChildSession({
      provider: { spawn: () => handle },
      executable: "x",
      args: [],
      cwd: undefined,
      onExit: () => undefined,
      onError: () => undefined,
      onTitle: () => undefined,
      onBell: () => undefined,
      onClipboardWrite: () => undefined,
    });
    try {
      session.start(40, 1);
      await vi.waitFor(() =>
        expect(readFileSync(file, "utf8")).toContain("sytui.terminal-surface.clipboard-refused"),
      );
    } finally {
      session.dispose();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
