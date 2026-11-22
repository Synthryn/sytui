import { describe, expect, it } from "vitest";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { nativeNotify, UNAVAILABLE_NOTIFY } from "../../src/terminal-services/notify.ts";
import type { SytuiNotifyOptions } from "../../src/capabilities.ts";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

function notifier(environment: Record<string, string>, failure?: string) {
  const written: string[] = [];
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
  );
  return { notify, written };
}

const message: SytuiNotifyOptions = { title: "Build", body: "done", id: "n1" };

describe("notify routes", () => {
  it("uses the Kitty protocol on Kitty", async () => {
    const { notify, written } = notifier({ KITTY_WINDOW_ID: "1" });
    expect(await notify({ ...message, urgency: "critical" })).toEqual({
      emitted: true,
      route: "osc99",
      wrap: null,
      acceptance: "unconfirmed",
    });
    expect(written).toEqual(["\x1b]99;i=n1:d=0:u=2;Build\x1b\\\x1b]99;i=n1:d=1:p=body;done\x1b\\"]);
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

  it("falls back to OSC 777 for an unidentified terminal", async () => {
    const { notify, written } = notifier({});
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc777" });
    expect(written).toEqual(["\x1b]777;notify;Build;done\x07"]);
  });

  it("wraps for tmux, doubling escapes, and reports the wrap", async () => {
    const { notify, written } = notifier({ TMUX: "x", TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" });
    expect(await notify({ title: "Build", id: "n1" })).toMatchObject({
      emitted: true,
      route: "osc99",
      wrap: "tmux",
    });
    expect(written).toEqual(["\x1bPtmux;\x1b\x1b]99;i=n1:u=1;Build\x1b\x1b\\\x1b\\"]);
  });

  it("wraps for screen and reports the wrap", async () => {
    const { notify, written } = notifier({ STY: "1", TERM_PROGRAM: "ghostty" });
    expect(await notify(message)).toMatchObject({ emitted: true, route: "osc9", wrap: "screen" });
    expect(written).toEqual(["\x1bP\x1b]9;Build: done\x07\x1b\\"]);
  });

  it("emits nothing where the terminal has no notification sequence", async () => {
    const apple = notifier({ TERM_PROGRAM: "Apple_Terminal" });
    expect(await apple.notify(message)).toMatchObject({ emitted: false, reason: "unsupported" });
    const mosh = notifier({ KITTY_WINDOW_ID: "1", MOSH_IP: "x" });
    expect(await mosh.notify(message)).toMatchObject({ emitted: false, reason: "unsupported" });
    expect([...apple.written, ...mosh.written]).toEqual([]);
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
    const none = nativeNotify({ session: null }, () => detectEnvironment({ environment: {} }));
    expect(await none(message)).toMatchObject({ emitted: false, reason: "unavailable" });
    expect(await UNAVAILABLE_NOTIFY(message)).toMatchObject({
      emitted: false,
      reason: "unavailable",
    });
  });
});
