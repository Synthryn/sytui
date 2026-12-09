import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeTerminalApp } from "../../src/host/index.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import { textSizingEnabled, withTextSizing } from "../../src/terminal-services/text-sizing.ts";
import {
  ambientTerminalEnvironment,
  FactoryInput,
  FactoryOutput,
  factoryOptions,
} from "../host/terminal-factory-support.ts";

type Variables = Record<string, string>;

const enabled = (variables: Variables, setting: boolean | null = true): boolean =>
  textSizingEnabled(setting ?? undefined, detectEnvironment({ environment: variables }));

describe("textSizingEnabled", () => {
  it.each<readonly [string, Variables]>([
    ["Kitty", { KITTY_WINDOW_ID: "1" }],
    ["Kitty over SSH", { TERM: "xterm-kitty", SSH_TTY: "/dev/pts/1" }],
  ])("is on for %s", (_name, variables) => {
    expect(enabled(variables)).toBe(true);
  });

  it.each<readonly [string, Variables]>([
    ["Kitty in tmux", { KITTY_WINDOW_ID: "1", TMUX: "/tmp/t,1,0", TERM_PROGRAM: "tmux" }],
    ["Kitty in GNU screen", { KITTY_WINDOW_ID: "1", STY: "1.pts" }],
    ["Kitty over Mosh", { KITTY_WINDOW_ID: "1", MOSH_CONNECTION: "1" }],
    ["Ghostty", { TERM_PROGRAM: "ghostty" }],
    ["WezTerm", { TERM_PROGRAM: "WezTerm" }],
    ["an unknown terminal", {}],
  ])("is off for %s", (_name, variables) => {
    expect(enabled(variables)).toBe(false);
  });

  it("is off in Kitty unless the option is true", () => {
    expect(enabled({ KITTY_WINDOW_ID: "1" }, null)).toBe(false);
    expect(enabled({ KITTY_WINDOW_ID: "1" }, false)).toBe(false);
  });
});

describe("withTextSizing", () => {
  it("declares the flag without capability evidence", () => {
    expect(withTextSizing(undefined, true)).toEqual({ textSizing: true });
    const own = { capabilities: { route: "direct", mouse: true } } as const;
    expect(withTextSizing(own, true)).toEqual({ ...own, textSizing: true });
  });

  it("leaves the caller's own declaration and the off setting alone", () => {
    const declined = { textSizing: false };
    expect(withTextSizing(declined, true)).toBe(declined);
    expect(withTextSizing(undefined, false)).toBeUndefined();
  });
});

const mount = (
  environment: ReturnType<typeof withTextSizing>,
  extra: Record<string, unknown> = {},
) =>
  createNodeTerminalApp({
    ...factoryOptions(new FactoryInput(), new FactoryOutput()),
    ...extra,
    environment: {
      ...environment,
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-kitty",
    },
  });

describe("the host with declared text sizing", () => {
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

  it("records text-sizing evidence and turns the encoder option on", () => {
    const runtime = mount(withTextSizing(undefined, true));
    expect(runtime.capabilities.get("text-sizing")).toMatchObject({ state: "observed" });
    expect(runtime.selection.profile).toMatchObject({ textSizing: true });
    runtime.app.dispose();
  });

  it("records nothing, and the encoder option stays off, without it", () => {
    const runtime = mount(withTextSizing(undefined, false));
    expect(runtime.capabilities.get("text-sizing")).toMatchObject({ state: "unknown" });
    expect(runtime.selection.profile).not.toHaveProperty("textSizing");
    runtime.app.dispose();
  });

  it("rejects a non-boolean textSizing encoder option", () => {
    expect(() =>
      mount(undefined, {
        profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, textSizing: "yes" },
      }),
    ).toThrow(/textSizing/);
  });
});
