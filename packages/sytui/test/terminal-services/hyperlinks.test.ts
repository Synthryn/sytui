import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeTerminalApp } from "../../src/host/index.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { hyperlinksEnabled, withHyperlinks } from "../../src/terminal-services/hyperlinks.ts";
import {
  ambientTerminalEnvironment,
  FactoryInput,
  FactoryOutput,
  factoryOptions,
} from "../host/terminal-factory-support.ts";

type Variables = Record<string, string>;

const enabled = (variables: Variables, setting: boolean | "auto" = "auto"): boolean =>
  hyperlinksEnabled(setting, detectEnvironment({ environment: variables }), variables);

describe("hyperlinksEnabled", () => {
  it.each<readonly [string, Variables]>([
    ["Kitty", { KITTY_WINDOW_ID: "1" }],
    ["Alacritty", { ALACRITTY_SOCKET: "/tmp/a.sock" }],
    ["Kitty over SSH", { TERM: "xterm-kitty", SSH_TTY: "/dev/pts/1" }],
    ["Ghostty", { TERM_PROGRAM: "ghostty" }],
    ["WezTerm", { TERM_PROGRAM: "WezTerm" }],
    ["iTerm2", { TERM_PROGRAM: "iTerm.app" }],
    ["foot", { TERM: "foot" }],
    ["Windows Terminal", { WT_SESSION: "abc" }],
    ["Konsole", { KONSOLE_VERSION: "230800" }],
    ["VTE 0.76", { VTE_VERSION: "7603" }],
    [
      "Kitty in tmux 3.4",
      {
        KITTY_WINDOW_ID: "1",
        TMUX: "/tmp/t,1,0",
        TERM_PROGRAM: "tmux",
        TERM_PROGRAM_VERSION: "3.4",
      },
    ],
    [
      "Kitty in tmux 3.5a",
      {
        KITTY_WINDOW_ID: "1",
        TMUX: "/tmp/t,1,0",
        TERM_PROGRAM: "tmux",
        TERM_PROGRAM_VERSION: "3.5a",
      },
    ],
    ["Kitty in Zellij", { KITTY_WINDOW_ID: "1", ZELLIJ: "0" }],
  ])("is on for %s", (_name, variables) => {
    expect(enabled(variables)).toBe(true);
  });

  it.each<readonly [string, Variables]>([
    ["an unknown terminal", {}],
    ["a plain xterm", { TERM: "xterm-256color" }],
    ["Apple Terminal", { TERM_PROGRAM: "Apple_Terminal" }],
    ["VTE 0.40", { VTE_VERSION: "4000" }],
    [
      "Kitty in tmux 3.3",
      {
        KITTY_WINDOW_ID: "1",
        TMUX: "/tmp/t,1,0",
        TERM_PROGRAM: "tmux",
        TERM_PROGRAM_VERSION: "3.3a",
      },
    ],
    ["Kitty in tmux of unknown version", { KITTY_WINDOW_ID: "1", TMUX: "/tmp/t,1,0" }],
    ["Kitty in GNU screen", { KITTY_WINDOW_ID: "1", STY: "1.pts" }],
    ["Kitty over Mosh", { KITTY_WINDOW_ID: "1", MOSH_CONNECTION: "1" }],
  ])("is off for %s", (_name, variables) => {
    expect(enabled(variables)).toBe(false);
  });

  it("is forced on or off whatever the terminal is", () => {
    expect(enabled({}, true)).toBe(true);
    expect(enabled({ KITTY_WINDOW_ID: "1" }, false)).toBe(false);
  });
});

describe("withHyperlinks", () => {
  it("declares hyperlinks without capability evidence, so cursor authority is untouched", () => {
    expect(withHyperlinks(undefined, true)).toEqual({ hyperlinks: true });
    const own = { capabilities: { route: "direct", mouse: true } } as const;
    expect(withHyperlinks(own, true)).toEqual({ ...own, hyperlinks: true });
  });

  it("leaves the caller's own declaration and the off setting alone", () => {
    const off = { capabilities: { route: "direct", osc8: false } } as const;
    expect(withHyperlinks(off, true)).toBe(off);
    const declined = { hyperlinks: false };
    expect(withHyperlinks(declined, true)).toBe(declined);
    expect(withHyperlinks(undefined, false)).toBeUndefined();
  });
});

const mount = (capabilityEnvironment: ReturnType<typeof withHyperlinks>) =>
  createNodeTerminalApp({
    ...factoryOptions(new FactoryInput(), new FactoryOutput()),
    environment: {
      ...capabilityEnvironment,
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-kitty",
    },
  });

describe("the host with declared hyperlink evidence", () => {
  beforeEach(() => {
    for (const key of Object.keys(ambientTerminalEnvironment))
      Reflect.deleteProperty(process.env, key);
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(ambientTerminalEnvironment)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  });

  it("records osc-8 evidence and turns the encoder option on", () => {
    const runtime = mount(withHyperlinks(undefined, true));
    expect(runtime.capabilities.get("osc-8")).toMatchObject({ state: "observed" });
    expect(runtime.selection.profile).toMatchObject({ osc8: true });
    runtime.app.dispose();
  });

  it("records nothing, and the encoder option stays off, without it", () => {
    const runtime = mount(withHyperlinks(undefined, false));
    expect(runtime.capabilities.get("osc-8")).toMatchObject({ state: "unknown" });
    expect(runtime.selection.profile).not.toHaveProperty("osc8");
    runtime.app.dispose();
  });
});
