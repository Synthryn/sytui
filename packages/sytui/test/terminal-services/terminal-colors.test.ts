import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirectEvents } from "../../src/direct-events.ts";
import type { NativeInputRecord } from "../../src/host/index.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import {
  acceptTerminalColorsReply,
  nativeTerminalColors,
  UNAVAILABLE_TERMINAL_COLORS,
} from "../../src/terminal-services/terminal-colors.ts";
import { createFixture } from "../direct-events-helpers.ts";

const reply = (command: string, payload: string) =>
  ({ type: "reply", kind: "osc", command, payload, routeGeneration: "native-1" }) as const;
const inputRecord = (command: string, payload: string): NativeInputRecord => ({
  sequence: "1",
  routeGeneration: "native-1",
  event: reply(command, payload),
  target: null,
});

/** The marker is entry 16 for the first question, 17 for the second. */
const PALETTE = Array.from({ length: 16 }, (_, index) => index);
const question = (marker: number) =>
  `\x1b]4;${marker};?\x1b\\\x1b]10;?\x1b\\\x1b]11;?\x1b\\` +
  PALETTE.map((index) => `\x1b]4;${index};?\x1b\\`).join("");

function asking(env: Record<string, string> = {}) {
  const written: string[] = [];
  const read = nativeTerminalColors(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          written.push(Buffer.from(sequence).toString("latin1"));
          return Promise.resolve();
        },
      },
    },
    () => detectEnvironment({ environment: { TERM: "xterm-256color", ...env } }),
  );
  const answer = (command: string, payload: string): boolean =>
    acceptTerminalColorsReply(read, reply(command, payload));
  /** A whole theme whose palette entry `n` is `#<shade>0000` plus `n` in the last byte. */
  const theme = (marker: number, shade: string): void => {
    answer("4", `${marker};rgb:00/00/00`);
    answer("10", "rgb:ff/ff/ff");
    answer("11", "rgb:00/00/00");
    for (const index of PALETTE) {
      answer("4", `${index};rgb:${shade}/00/${index.toString(16).padStart(2, "0")}`);
    }
  };
  return { read, written, answer, theme };
}

const shaded = (shade: string) =>
  PALETTE.map((index) => `#${shade}00${index.toString(16).padStart(2, "0")}`);

describe("terminal colors", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks in one write and resolves as soon as all is answered", async () => {
    const { read, written, theme } = asking();
    const both = Promise.all([read(), read()]);
    await vi.advanceTimersByTimeAsync(10);
    theme(16, "aa");
    const colors = { foreground: "#ffffff", background: "#000000", palette: shaded("aa") };
    expect(await both).toEqual([colors, colors]);
    expect(written).toEqual([question(16)]);
  });

  it.each([
    ["rgb:f/8/0", "#ff8800"],
    ["rgb:1c/7F/e0", "#1c7fe0"],
    ["rgb:800/fff/000", "#80ff00"],
    ["rgb:1c1c/8080/ffff", "#1c80ff"],
    ["rgba:1111/2222/3333/4444", "#112233"],
    ["rgb:00000/00/00", null],
    ["rgb:00/00", null],
    ["rgb:00/00/00/00", null],
    ["rgba:00/00/00", null],
    ["rgb:gg/00/00", null],
    ["#112233", null],
  ])("reads %s as %s", async (spec, hex) => {
    const { read, answer } = asking();
    const colors = read();
    answer("11", "rgb:00/00/00");
    answer("10", spec);
    await vi.advanceTimersByTimeAsync(750);
    expect(await colors).toEqual({ foreground: hex, background: "#000000", palette: null });
  });

  it("reads several pairs in one reply and ignores bad entries", async () => {
    const { read, answer } = asking();
    const colors = read();
    answer("10", "rgb:ff/ff/ff");
    answer("11", "rgb:00/00/00");
    const pairs = PALETTE.map(
      (index) => `${index};rgb:aa/00/${index.toString(16).padStart(2, "0")}`,
    );
    answer(
      "4",
      ["16;rgb:00/00/00", "300;rgb:11/11/11", "x;y", "-1;rgb:11/11/11", ...pairs].join(";"),
    );
    expect(await colors).toEqual({
      foreground: "#ffffff",
      background: "#000000",
      palette: shaded("aa"),
    });
  });

  it("gives what arrived after 750 ms, without a partial palette", async () => {
    const { read, answer } = asking();
    const settled = vi.fn<(colors: unknown) => void>();
    void read().then(settled);
    answer("4", "16;rgb:00/00/00");
    answer("4", "0;rgb:11/11/11");
    answer("10", "rgb:ff/ff/ff");
    await vi.advanceTimersByTimeAsync(749);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({
      foreground: "#ffffff",
      background: null,
      palette: null,
    });
  });

  it("is null when the terminal is silent", async () => {
    const { read } = asking();
    const colors = read();
    await vi.advanceTimersByTimeAsync(750);
    expect(await colors).toBeNull();
  });

  it("asks again and returns the new colours after a theme change", async () => {
    const { read, written, theme } = asking();
    const first = read();
    theme(16, "aa");
    await first;
    const second = read();
    theme(17, "bb");
    expect((await second)?.palette).toEqual(shaded("bb"));
    expect(written).toEqual([question(16), question(17)]);
  });

  it("takes no palette entry from answers to an earlier question", async () => {
    const { read, answer, theme } = asking();
    const first = read();
    await vi.advanceTimersByTimeAsync(750);
    await first;
    const second = read();
    theme(16, "aa");
    theme(17, "bb");
    expect((await second)?.palette).toEqual(shaded("bb"));
    expect(answer("4", "0;rgb:aa/00/00")).toBe(true);
  });

  it("drops default colours that arrived before its own answers began", async () => {
    const { read, answer } = asking();
    const colors = read();
    answer("10", "rgb:11/11/11");
    answer("11", "rgb:22/22/22");
    answer("4", "16;rgb:00/00/00");
    answer("11", "rgb:33/33/33");
    await vi.advanceTimersByTimeAsync(750);
    expect(await colors).toEqual({ foreground: null, background: "#333333", palette: null });
  });

  it.each<[string, Record<string, string>]>([
    ["screen", { STY: "1.pts-0.host", TERM: "screen" }],
    ["Mosh", { MOSH_CONNECTION: "1" }],
  ])("never asks inside %s", async (_name, env) => {
    const { read, written } = asking(env);
    expect(await read()).toBeNull();
    expect(written).toEqual([]);
  });

  it("asks tmux itself, without passthrough", async () => {
    const { read, written } = asking({ TMUX: "/tmp/tmux-1/default,1,0" });
    const colors = read();
    await vi.advanceTimersByTimeAsync(750);
    await colors;
    expect(written).toEqual([question(16)]);
  });

  it("claims colour replies, so they reach no input handler", () => {
    const { read } = asking();
    const events = createDirectEvents({
      graph: createFixture().graph,
      onReply: (record) => acceptTerminalColorsReply(read, record),
    });
    expect(events.preRouteRecord(inputRecord("4", "1;rgb:00/00/00"))).toBe(true);
    expect(events.preRouteRecord(inputRecord("10", "rgb:00/00/00"))).toBe(true);
    expect(events.preRouteRecord(inputRecord("11", "rgb:00/00/00"))).toBe(true);
    expect(events.preRouteRecord(inputRecord("52", "c;aGk="))).toBe(false);
  });

  it("is null and claims nothing without a physical terminal", async () => {
    expect(await UNAVAILABLE_TERMINAL_COLORS()).toBeNull();
    expect(acceptTerminalColorsReply(UNAVAILABLE_TERMINAL_COLORS, reply("10", "x"))).toBe(false);
  });
});
