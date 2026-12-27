import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptProgramStatusReply,
  nativeProgramStatusSupport,
  UNAVAILABLE_PROGRAM_STATUS_SUPPORT,
} from "../../src/terminal-services/program-status.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

const QUERY = "\x1b]7501;?\x1b\\";
const ANSWER = {
  type: "reply",
  kind: "osc",
  command: "7501",
  payload: "?",
  routeGeneration: "native-1",
} as const;

function asking(env: Record<string, string> = {}) {
  const written: string[] = [];
  const link = { up: true };
  const support = nativeProgramStatusSupport(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          if (!link.up) return Promise.reject(new Error("closed"));
          written.push(Buffer.from(sequence).toString("latin1"));
          return Promise.resolve();
        },
      },
    },
    () => detectEnvironment({ environment: { TERM: "xterm-256color", ...env } }),
  );
  return { support, written, link };
}

describe("program status support", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is true once the terminal answers, and asks only once", async () => {
    const { support, written } = asking();
    const both = Promise.all([support(), support()]);
    await vi.advanceTimersByTimeAsync(10);
    expect(acceptProgramStatusReply(support, ANSWER)).toBe(true);
    expect(await both).toEqual([true, true]);
    expect(await support()).toBe(true);
    expect(written).toEqual([QUERY]);
  });

  it("is true when the answer also lists the states and kinds the terminal accepts", async () => {
    const { support } = asking();
    const answered = support();
    await vi.advanceTimersByTimeAsync(10);
    const payload = "?:states=idle,working,done,blocked,error:kinds=permission,question,auth";
    expect(acceptProgramStatusReply(support, { ...ANSWER, payload })).toBe(true);
    expect(await answered).toBe(true);
  });

  it("is false when nothing answers, and true on the next call after a late answer", async () => {
    const { support, written } = asking();
    const first = support();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await first).toBe(false);
    expect(await support()).toBe(false);
    expect(acceptProgramStatusReply(support, ANSWER)).toBe(true);
    expect(await support()).toBe(true);
    expect(written).toEqual([QUERY]);
  });

  it("asks tmux itself, without passthrough", async () => {
    const { support, written } = asking({ TMUX: "/tmp/tmux-1/default,1,0" });
    const answered = support();
    await vi.advanceTimersByTimeAsync(5000);
    await answered;
    expect(written).toEqual([QUERY]);
  });

  it("never asks inside screen", async () => {
    const { support, written } = asking({ STY: "1.pts-0.host", TERM: "screen" });
    expect(await support()).toBe(false);
    expect(written).toEqual([]);
  });

  it("asks again after a write that failed", async () => {
    const { support, written, link } = asking();
    link.up = false;
    expect(await support()).toBe(false);
    link.up = true;
    const second = support();
    await vi.advanceTimersByTimeAsync(10);
    acceptProgramStatusReply(support, ANSWER);
    expect(await second).toBe(true);
    expect(written).toEqual([QUERY]);
  });

  it("leaves other replies alone", () => {
    const { support } = asking();
    expect(acceptProgramStatusReply(support, { ...ANSWER, command: "11" })).toBe(false);
    expect(acceptProgramStatusReply(support, { ...ANSWER, payload: "state=working" })).toBe(false);
  });

  it("is false without a physical terminal", async () => {
    expect(await UNAVAILABLE_PROGRAM_STATUS_SUPPORT()).toBe(false);
  });
});
