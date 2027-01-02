import { describe, expect, it } from "vitest";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { nativeNotify, UNAVAILABLE_NOTIFY } from "../../src/terminal-services/notify.ts";
import { TerminalFocus } from "../../src/runtime/terminal-focus.ts";
import type { SytuiNotifyOptions } from "../../src/capabilities.ts";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

function notifier(environment: Record<string, string>, failure?: string) {
  const written: string[] = [];
  const focus = new TerminalFocus();
  const notify = nativeNotify(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          written.push(text(sequence));
          return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
        },
      },
    },
    () => detectEnvironment({ environment }),
    focus,
  );
  return { notify, written, focus };
}

const message: SytuiNotifyOptions = { title: "Build", body: "done", id: "n1" };

describe("notify routes", () => {
  it("uses the Kitty protocol on Kitty", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    expect(await notify({ ...message, urgency: "critical" })).toEqual({
      emitted: true,
      route: "osc99",
      wrap: null,
      bell: false,
      acceptance: "unconfirmed",
    });
    expect(written).toEqual([
      "\x1b]99;i=n1:d=0:u=2:o=unfocused;Build\x1b\\\x1b]99;i=n1:d=1:p=body;done\x1b\\",
    ]);
  });

  it.each([
    ["ghostty", { TERM_PROGRAM: "ghostty" }],
    ["wezterm", { TERM_PROGRAM: "WezTerm" }],
    ["iterm", { TERM_PROGRAM: "iTerm.app" }],
  ])("uses OSC 9 on %s", async (_name, environment) => {
    const { notify, written } = notifier(environment);
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc9" });
    expect(written).toEqual(["\x1b]9;Build: done\x07"]);
  });

  it.each([
    ["an unidentified terminal", {}],
    ["Alacritty", { TERM: "alacritty" }],
    ["xterm", { XTERM_VERSION: "XTerm(390)" }],
  ])("rings beside the OSC 777 that %s may ignore", async (_name, environment) => {
    const { notify, written } = notifier(environment);
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc777", bell: true });
    expect(written).toEqual(["\x1b]777;notify;Build;done\x07\x07"]);
  });

  it.each([
    ["foot", { TERM: "foot" }],
    ["Konsole", { KONSOLE_VERSION: "230800" }],
  ])("sends %s the OSC 777 it reads without a bell", async (_name, environment) => {
    const { notify, written } = notifier(environment);
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc777", bell: false });
    expect(written).toEqual(["\x1b]777;notify;Build;done\x07"]);
  });

  it("gives an empty id an id of its own, which joins title and body", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    await notify({ ...message, id: "" });
    expect(written.join("")).toMatch(/i=(sytui-\d+):d=0.*i=\1:d=1/u);
  });

  it("wraps for tmux, doubling escapes, and reports the wrap", async () => {
    const { notify, written } = notifier({ TMUX: "x", TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" });
    expect(await notify({ title: "Build", id: "n1" })).toMatchObject({
      emitted: true,
      route: "osc99",
      wrap: "tmux",
    });
    expect(written).toEqual([
      "\x1bPtmux;\x1b\x1b]99;i=n1:u=1:o=unfocused;Build\x1b\x1b\\\x1b\\\x07",
    ]);
  });

  it("wraps for screen and reports the wrap", async () => {
    const { notify, written } = notifier({ STY: "1", TERM_PROGRAM: "ghostty" });
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc9", wrap: "screen" });
    expect(written).toEqual(["\x1bP\x1b]9;Build: done\x07\x1b\\"]);
  });

  it("ends Kitty chunks with BEL inside screen, so none of them closes the envelope", async () => {
    const { notify, written } = notifier({ STY: "1", KITTY_WINDOW_ID: "1" });
    await notify(message);
    expect(written).toEqual([
      "\x1bP\x1b]99;i=n1:d=0:u=1:o=unfocused:e=1;QnVpbGQ=\x07\x1b]99;i=n1:d=1:p=body:e=1;ZG9uZQ==\x07\x1b\\",
    ]);
  });

  it("splits a long Kitty body at 2048 bytes and names the application", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    await notify({ title: "t", body: "é".repeat(1500), id: "n1", appName: "Sy" });
    const chunks = written.join("").split("\x1b\\").filter(Boolean);
    expect(chunks[0]).toBe("\x1b]99;i=n1:d=0:u=1:o=unfocused:f=U3k=;t");
    expect(chunks.slice(1).map((chunk) => chunk.split(";").at(-1))).toEqual([
      "é".repeat(1024),
      "é".repeat(476),
    ]);
  });

  it("keeps a leading digit from reading as a ConEmu command, and drops invisible characters", async () => {
    const { notify, written } = notifier({ TERM_PROGRAM: "ghostty" });
    await notify({ title: "4;\u202e1\u200b;50", body: "\u200d👩\u200d💻" });
    expect(written).toEqual(["\x1b]9; 4;1;50: 👩\u200d💻\x07"]);
  });

  it("rings the bell where there is no sequence, at most once a second", async () => {
    const apple = notifier({ TERM_PROGRAM: "Apple_Terminal" });
    expect(await apple.notify(message)).toMatchObject({ emitted: true, route: "bell", bell: true });
    expect(await apple.notify(message)).toMatchObject({ emitted: false, reason: "rate-limited" });
    expect(apple.written).toEqual(["\x07"]);
  });

  it("sends the bell with OSC 777 on Windows Terminal, and not when it is turned off", async () => {
    const windows = notifier({ WT_SESSION: "g" });
    expect(await windows.notify(message)).toMatchObject({ route: "osc777", bell: true });
    expect(await windows.notify({ ...message, bell: false })).toMatchObject({ bell: false });
    expect(windows.written).toEqual([
      "\x1b]777;notify;Build;done\x07\x07",
      "\x1b]777;notify;Build;done\x07",
    ]);
  });

  it("emits nothing where there is no sequence and the bell is off", async () => {
    const apple = notifier({ TERM_PROGRAM: "Apple_Terminal" });
    expect(await apple.notify({ ...message, bell: false })).toMatchObject({
      emitted: false,
      reason: "unsupported",
    });
    const mosh = notifier({ KITTY_WINDOW_ID: "1", MOSH_IP: "x" });
    expect(await mosh.notify({ ...message, bell: false })).toMatchObject({
      emitted: false,
      reason: "unsupported",
    });
    expect([...apple.written, ...mosh.written]).toEqual([]);
  });
});

describe("notify while the person is here", () => {
  it("counts a recent key press as focus where the terminal reports none", async () => {
    const { notify, written, focus } = notifier({ KITTY_WINDOW_ID: "1" });
    focus.noteInput();
    await expect(notify(message)).resolves.toMatchObject({ emitted: false, reason: "focused" });
    await expect(notify({ ...message, always: true })).resolves.toMatchObject({ emitted: true });
    expect(written[0]).not.toContain("o=unfocused");
    focus.report(false);
    await expect(notify(message)).resolves.toMatchObject({ emitted: true });
  });
});

describe("notify settings", () => {
  it("a forced route overrides the detected terminal", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    expect(await notify({ ...message, route: "osc777" })).toMatchObject({ route: "osc777" });
    expect(written).toEqual(["\x1b]777;notify;Build;done\x07"]);
  });

  it("a forced route is honoured where auto finds none", async () => {
    const { notify, written } = notifier({ TERM_PROGRAM: "Apple_Terminal" });
    expect(await notify({ ...message, route: "osc9" })).toMatchObject({
      emitted: true,
      route: "osc9",
    });
    expect(written).toEqual(["\x1b]9;Build: done\x07"]);
  });

  it("off emits nothing", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    expect(await notify({ ...message, route: "off" })).toMatchObject({
      emitted: false,
      reason: "disabled",
    });
    expect(written).toEqual([]);
  });

  it("numbers notifications that name no id, so chunks of different ones never join", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    await notify({ title: "a" });
    await notify({ title: "b" });
    const ids = written.map((sequence) => /i=(sytui-\d+)/u.exec(sequence)?.[1]);
    expect(ids[0]).toMatch(/^sytui-\d+$/u);
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe("notify failures", () => {
  it("rejects empty or oversized fields without writing", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    expect(await notify({ title: "  " })).toMatchObject({ emitted: false, reason: "invalid" });
    expect(await notify({ title: "x".repeat(257) })).toMatchObject({
      emitted: false,
      reason: "invalid",
    });
    expect(await notify({ title: "x", body: "y".repeat(4097) })).toMatchObject({
      emitted: false,
      reason: "invalid",
    });
    expect(written).toEqual([]);
  });

  it("reports a refused write as failed, and a missing session as unavailable", async () => {
    const failing = notifier({ KITTY_WINDOW_ID: "1" }, "SYTUI_NAPI_INVALID_STATE: disposed");
    expect(await failing.notify(message)).toMatchObject({ emitted: false, reason: "failed" });
    const none = nativeNotify(
      { session: null },
      () => detectEnvironment({ environment: {} }),
      new TerminalFocus(),
    );
    expect(await none(message)).toMatchObject({ emitted: false, reason: "unavailable" });
    expect(await UNAVAILABLE_NOTIFY(message)).toMatchObject({
      emitted: false,
      reason: "unavailable",
    });
  });
});
