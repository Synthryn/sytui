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
  styles: [],
  lines: [[]],
};

/**
 * A child whose native side can end before the session has polled it, as a real PTY does: once
 * `end` runs, write and resize throw the native error while the session still believes it runs.
 */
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
      error: null,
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
  const session = new ChildSession({ provider, executable: "x", args: [], cwd: undefined, onExit });
  session.start(40, 1);
  const end = (): void => {
    state.ended = true;
    state.native = nativeState;
  };
  return { session, onExit, writes, end, closed };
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
    // A keystroke after the exit is not delivered and says so.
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

  it("rethrows the failure unchanged when a fresh poll says the child still runs", () => {
    const t = child("running");
    sessions.push(t.session);
    t.end();
    expect(() => t.session.write(new Uint8Array([4]))).toThrow(t.closed);
    expect(() => {
      t.session.resize(50, 8);
    }).toThrow(t.closed);
    expect(t.session.getSnapshot().state).toBe("running");
    expect(t.onExit).not.toHaveBeenCalled();
  });
});
