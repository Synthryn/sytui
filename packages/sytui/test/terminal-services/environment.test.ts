import { describe, expect, it } from "vitest";
import { detectEnvironment, stableReader } from "../../src/terminal-services/environment.ts";
import type { SytuiCapabilityRecord } from "../../src/capabilities.ts";

const detect = (environment: Record<string, string>) => detectEnvironment({ environment });

function record(state: SytuiCapabilityRecord["state"]): SytuiCapabilityRecord {
  return {
    feature: "x",
    state,
    route: "direct",
    routeGeneration: "1",
    epoch: "1",
    source: "probe",
    observedAt: "0",
    recognition: "confirmed",
    modeState: "enabled",
    immediatePeer: null,
    presentationObservation: false,
    conflict: false,
    contactPolicy: null,
  };
}

describe("ssh and mosh", () => {
  it.each([
    [{ SSH_TTY: "/dev/pts/3" }, "declared", "SSH_TTY"],
    [{ SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" }, "inferred", "SSH_CONNECTION"],
    [{ SSH_CLIENT: "1.2.3.4 5 22" }, "inferred", "SSH_CLIENT"],
  ])("detects %j", (environment, confidence, source) => {
    expect(detect(environment).ssh).toEqual({ value: true, confidence, source });
  });

  it("is not ssh without a marker, or with an empty one", () => {
    expect(detect({}).ssh.value).toBe(false);
    expect(detect({ SSH_TTY: "" }).ssh.value).toBe(false);
  });

  it("detects Mosh from any of its variables", () => {
    expect(detect({ MOSH_IP: "1.2.3.4" }).mosh).toEqual({
      value: true,
      confidence: "declared",
      source: "MOSH_IP",
    });
    expect(detect({ SSH_TTY: "x" }).mosh.value).toBe(false);
  });
});

describe("multiplexer", () => {
  it.each([
    [{ TMUX: "/tmp/tmux-1/default,1,0" }, "tmux", "declared"],
    [{ STY: "12.pts-0" }, "screen", "declared"],
    [{ ZELLIJ: "0" }, "zellij", "declared"],
    [{ ZELLIJ_SESSION_NAME: "work" }, "zellij", "declared"],
    [{ HERDR_PANE_ID: "p1" }, "herdr", "declared"],
    [{ HERDR_WORKSPACE_ID: "w1" }, "herdr", "declared"],
    [{ CMUX_SURFACE_ID: "s1" }, "cmux", "declared"],
    [{ CMUX_WORKSPACE_ID: "w1" }, "cmux", "declared"],
    [{ REX_BLOCK: "block:1" }, "rex", "declared"],
    [{ REX_SESSION: "session:1" }, "rex", "declared"],
    [{ REX_SERVER: "unix:///tmp/rex.sock" }, "rex", "declared"],
    [{ TERM_PROGRAM: "tmux" }, "tmux", "inferred"],
    [{ TERM: "tmux-256color" }, "tmux", "inferred"],
    [{ TERM: "screen-256color" }, "screen", "inferred"],
  ])("detects %j as %s", (environment, value, confidence) => {
    expect(detect(environment).multiplexer).toMatchObject({ value, confidence });
  });

  it("is none without a marker, for a plain TERM, and for empty markers", () => {
    expect(detect({}).multiplexer).toMatchObject({ value: null, confidence: "inferred" });
    expect(detect({ TERM: "xterm-256color" }).multiplexer.value).toBeNull();
    expect(detect({ TMUX: "", STY: "" }).multiplexer.value).toBeNull();
  });

  it("prefers the multiplexer that rewrites the stream when markers nest", () => {
    expect(detect({ TMUX: "x", REX_SESSION: "s" }).multiplexer.value).toBe("tmux");
    expect(detect({ REX_SESSION: "s", HERDR_PANE_ID: "p" }).multiplexer.value).toBe("herdr");
  });
});

describe("terminal", () => {
  it.each([
    [{ TERM_PROGRAM: "ghostty" }, "ghostty"],
    [{ TERM_PROGRAM: "WezTerm" }, "wezterm"],
    [{ TERM_PROGRAM: "iTerm.app" }, "iterm"],
    [{ TERM_PROGRAM: "Apple_Terminal" }, "apple"],
    [{ TERM_PROGRAM: "vscode" }, "vscode"],
    [{ KITTY_WINDOW_ID: "1" }, "kitty"],
    [{ GHOSTTY_RESOURCES_DIR: "/x" }, "ghostty"],
    [{ WEZTERM_PANE: "0" }, "wezterm"],
    [{ ITERM_SESSION_ID: "w0t0p0" }, "iterm"],
    [{ ALACRITTY_SOCKET: "/tmp/a" }, "alacritty"],
    [{ WT_SESSION: "guid" }, "windows-terminal"],
    [{ KONSOLE_VERSION: "230800" }, "konsole"],
    [{ VTE_VERSION: "7200" }, "vte"],
    [{ LC_TERMINAL: "iTerm2" }, "iterm"],
    [{ TERM: "xterm-kitty" }, "kitty"],
    [{ TERM: "xterm-ghostty" }, "ghostty"],
    [{ TERM: "foot-extra" }, "foot"],
    [{ TERM: "alacritty" }, "alacritty"],
    [{ TERM_PROGRAM: "rex" }, "rex"],
    [{ REX_BLOCK: "block:1" }, "rex"],
    [{ REX_SESSION: "session:1" }, "rex"],
    [{ REX_SERVER: "unix:///tmp/rex.sock" }, "rex"],
    [{ TERM: "wezterm" }, "wezterm"],
  ])("identifies %j as %s", (environment, value) => {
    expect(detect(environment).terminal.value).toBe(value);
  });

  it("does not identify a plain xterm or an empty environment", () => {
    expect(detect({ TERM: "xterm-256color" }).terminal).toMatchObject({
      value: "unknown",
      confidence: "unknown",
    });
    expect(detect({}).terminal.value).toBe("unknown");
    expect(detect({ TERM_PROGRAM: "SomethingElse" }).terminal.value).toBe("unknown");
  });

  it("declares what a direct terminal names and only infers what may be carried over", () => {
    expect(detect({ TERM_PROGRAM: "ghostty" }).terminal.confidence).toBe("declared");
    expect(detect({ TERM_PROGRAM: "ghostty", SSH_TTY: "x" }).terminal.confidence).toBe("inferred");
    expect(detect({ KITTY_WINDOW_ID: "1", TMUX: "x" }).terminal.confidence).toBe("inferred");
    expect(detect({ TERM: "xterm-kitty" }).terminal.confidence).toBe("inferred");
  });

  it("looks past tmux's own TERM_PROGRAM to the terminal that started it", () => {
    expect(detect({ TERM_PROGRAM: "tmux", KITTY_WINDOW_ID: "1" }).terminal.value).toBe("kitty");
  });
});

describe("graphics", () => {
  it.each([
    [{ SYTUI_RENDERER: "cell" }, "cell-override"],
    [{ MOSH_IP: "x", TMUX: "x" }, "mosh"],
    [{ TMUX: "x", SYTUI_GRAPHICS: "kitty" }, "tmux-kitty"],
    [{ TMUX: "x", SYTUI_RENDERER: "kitty" }, "tmux-kitty"],
    [{ TMUX: "x" }, "multiplexer"],
    [{ STY: "x" }, "multiplexer"],
    [{ ZELLIJ: "0" }, "multiplexer"],
    [{ REX_BLOCK: "b" }, "multiplexer"],
    [{ REX_SESSION: "s" }, "multiplexer"],
    [{ REX_BLOCK: "b", SYTUI_GRAPHICS: "kitty" }, "direct"],
    [{ REX_SESSION: "s", SYTUI_RENDERER: "kitty" }, "direct"],
    [{ REX_SERVER: "unix://x", SSH_TTY: "x", SYTUI_GRAPHICS: "kitty" }, "ssh"],
    [{ SSH_TTY: "x" }, "ssh"],
    [{}, "direct"],
  ])("routes %j as %s", (environment, route) => {
    expect(detect(environment).graphics.route.value).toBe(route);
  });

  it("stays on cells on routes that need proof, and trusts a kitty-capable terminal on a direct one", () => {
    expect(detect({ TMUX: "x", KITTY_WINDOW_ID: "1" }).graphics.renderer).toMatchObject({
      value: "cell",
      confidence: "inferred",
    });
    expect(detect({ KITTY_WINDOW_ID: "1" }).graphics.renderer).toMatchObject({
      value: "kitty",
      confidence: "inferred",
    });
    expect(detect({ TMUX: "x", SYTUI_GRAPHICS: "kitty" }).graphics.renderer).toMatchObject({
      value: "kitty",
      confidence: "declared",
    });
    expect(detect({ TERM: "xterm-256color" }).graphics.renderer.value).toBe("unknown");
  });

  it.each([
    [{ TERM_PROGRAM_VERSION: "1.0.1" }, null, "rex", "direct", "kitty"],
    [{ TERM_PROGRAM_VERSION: "1.1.0-preview.1" }, null, "rex", "direct", "kitty"],
    [{ TERM_PROGRAM_VERSION: "1.0.0" }, null, "rex", "multiplexer", "cell"],
    [{ TERM_PROGRAM_VERSION: "0.12.3" }, null, "rex", "multiplexer", "cell"],
    [{}, null, "rex", "multiplexer", "cell"],
    [{}, "rex 1.0.1", "rex", "direct", "kitty"],
    [{ TERM_PROGRAM_VERSION: "1.0.1" }, "rex 0.9.0", "rex", "multiplexer", "cell"],
    [{ TERM_PROGRAM_VERSION: "1.0.1" }, "kitty(0.51.1)", null, "direct", "kitty"],
  ])("reads Rex with %j answering %s", (variables, version, multiplexer, route, renderer) => {
    const rex = detectEnvironment({
      environment: { REX_BLOCK: "b1", TERM_PROGRAM: "rex", ...variables },
      replies: {
        version,
        keyboardProtocol: true,
        primaryAttributes: null,
        secondaryAttributes: null,
        graphicsAttributes: null,
        colorScheme: null,
      },
    });
    expect(rex.graphics.route.value).toBe(route);
    expect(rex.graphics.renderer.value).toBe(renderer);
    expect(rex.multiplexer.value).toBe(multiplexer);
  });

  it("keeps cells in Rex when they are asked for, and in a tmux inside it", () => {
    const pane = { REX_BLOCK: "b1", TERM_PROGRAM: "rex", TERM_PROGRAM_VERSION: "1.0.1" };
    expect(detect({ ...pane, SYTUI_RENDERER: "cell" }).graphics).toMatchObject({
      route: { value: "cell-override" },
      renderer: { value: "cell" },
    });
    expect(detect({ ...pane, TMUX: "x", TERM_PROGRAM: "tmux" }).graphics.renderer.value).toBe(
      "cell",
    );
    expect(detect({ ...pane, SSH_TTY: "x" }).graphics.route.value).toBe("ssh");
  });

  it("keeps a Rex without a version on cells and probes Kitty when opted in", () => {
    const rex = detectEnvironment({
      environment: { REX_SESSION: "s", REX_SERVER: "unix://x", TERM: "xterm-256color" },
      capabilities: { get: () => record("unknown") },
    });
    expect(rex.terminal).toMatchObject({ value: "rex", confidence: "declared" });
    expect(rex.graphics.renderer).toMatchObject({ value: "cell", confidence: "inferred" });
    expect(rex.keyboardProtocol.value).toBe("kitty");

    const optedIn = detectEnvironment({
      environment: { REX_BLOCK: "b1", SYTUI_GRAPHICS: "kitty" },
      capabilities: { get: () => record("unknown") },
    });
    expect(optedIn.graphics.route).toMatchObject({ value: "direct", confidence: "declared" });
    expect(optedIn.graphics.renderer).toMatchObject({ value: "kitty", confidence: "inferred" });
  });

  it("takes probe evidence over every table", () => {
    const observed = detectEnvironment({
      environment: { TMUX: "x" },
      capabilities: { get: () => record("observed") },
    });
    expect(observed.graphics.renderer).toEqual({
      value: "kitty",
      confidence: "observed",
      source: "capability: images",
    });
    const unsupported = detectEnvironment({
      environment: { KITTY_WINDOW_ID: "1" },
      capabilities: { get: () => record("unsupported") },
    });
    expect(unsupported.graphics.renderer).toMatchObject({ value: "cell", confidence: "observed" });
    const unknown = detectEnvironment({
      environment: { KITTY_WINDOW_ID: "1" },
      capabilities: { get: () => record("unknown") },
    });
    expect(unknown.graphics.renderer.confidence).toBe("inferred");
  });
});

describe("keyboard protocol and Super", () => {
  it.each([
    ["kitty", { KITTY_WINDOW_ID: "1" }, "kitty", "unbound-only"],
    ["ghostty", { TERM_PROGRAM: "ghostty" }, "kitty", "unbound-only"],
    ["iterm", { TERM_PROGRAM: "iTerm.app" }, "kitty", "unbound-only"],
    ["wezterm", { TERM_PROGRAM: "WezTerm" }, "unknown", "unknown"],
    ["apple", { TERM_PROGRAM: "Apple_Terminal" }, "legacy", "unavailable"],
    ["tmux", { TMUX: "x", KITTY_WINDOW_ID: "1" }, "legacy", "unavailable"],
    ["screen", { STY: "x", KITTY_WINDOW_ID: "1" }, "legacy", "unavailable"],
    ["mosh", { MOSH_IP: "x", KITTY_WINDOW_ID: "1" }, "legacy", "unavailable"],
    ["zellij", { ZELLIJ: "0", KITTY_WINDOW_ID: "1" }, "kitty", "unbound-only"],
    ["rex", { REX_BLOCK: "b1" }, "kitty", "unbound-only"],
    ["unidentified", {}, "unknown", "unknown"],
  ])("%s", (_name, environment, protocol, superKey) => {
    const detected = detect(environment);
    expect(detected.keyboardProtocol.value).toBe(protocol);
    expect(detected.superKey.value).toBe(superKey);
  });
});

const clipboardWith = (state: SytuiCapabilityRecord["state"]) =>
  detectEnvironment({ environment: {}, capabilities: { get: () => record(state) } }).clipboard;

describe("clipboard", () => {
  it.each([
    [{ KITTY_WINDOW_ID: "1" }, "osc52"],
    [{ TERM_PROGRAM: "ghostty" }, "osc52"],
    [{ TERM_PROGRAM: "WezTerm" }, "osc52"],
    [{ TERM_PROGRAM: "Apple_Terminal" }, "unavailable"],
    [{ VTE_VERSION: "7200" }, "unavailable"],
    [{ MOSH_IP: "x", KITTY_WINDOW_ID: "1" }, "unavailable"],
    [{ TERM_PROGRAM: "iTerm.app" }, "unknown"],
    [{}, "unknown"],
  ])("expects %j to be %s", (environment, value) => {
    expect(detect(environment).clipboard.value).toBe(value);
  });

  it("takes probe evidence over the tables", () => {
    expect(clipboardWith("observed")).toMatchObject({ value: "osc52", confidence: "observed" });
    expect(clipboardWith("unsupported")).toMatchObject({
      value: "unavailable",
      confidence: "observed",
    });
    expect(clipboardWith("unknown")).toMatchObject({ value: "unknown" });
  });
});

describe("notifications", () => {
  it.each([
    [{ KITTY_WINDOW_ID: "1" }, "osc99"],
    [{ TERM_PROGRAM: "ghostty" }, "osc9"],
    [{ TERM_PROGRAM: "WezTerm" }, "osc9"],
    [{ TERM_PROGRAM: "iTerm.app" }, "osc9"],
    [{ TERM: "foot" }, "osc777"],
    [{ TERM_PROGRAM: "Apple_Terminal" }, "none"],
    [{ TERM_PROGRAM: "vscode" }, "none"],
    [{ WT_SESSION: "g" }, "osc777"],
    [{ MOSH_IP: "x", KITTY_WINDOW_ID: "1" }, "none"],
    [{}, "osc777"],
  ])("uses %j -> %s", (environment, value) => {
    expect(detect(environment).notifications.value).toBe(value);
  });

  it("marks the unknown-terminal fallback as unknown", () => {
    expect(detect({}).notifications.confidence).toBe("unknown");
  });
});

describe("stableReader", () => {
  it("returns the same object until a detected field changes", () => {
    let environment: Record<string, string> = { KITTY_WINDOW_ID: "1" };
    const read = stableReader(() => detectEnvironment({ environment }));
    const first = read();
    expect(read()).toBe(first);
    environment = { TERM_PROGRAM: "ghostty" };
    expect(read()).not.toBe(first);
    expect(read().terminal.value).toBe("ghostty");
  });
});

describe("detectEnvironment with the terminal's answers", () => {
  const replies = {
    version: null,
    keyboardProtocol: false,
    primaryAttributes: "62;4",
    secondaryAttributes: null,
    graphicsAttributes: null,
    colorScheme: null,
  };

  it("takes the terminal from its version answer over the variables", () => {
    const environment = detectEnvironment({
      environment: { TERM: "xterm-256color", SSH_TTY: "/dev/pts/1" },
      replies: { ...replies, version: "foot(1.22.3)" },
    });
    expect(environment.terminal).toMatchObject({ value: "foot", confidence: "observed" });
  });

  const inherited = {
    TERM: "xterm-kitty",
    TERM_PROGRAM: "tmux",
    TMUX: "/tmp/tmux-1/default,1,0",
    SYTUI_GRAPHICS: "kitty",
  };
  const overSsh = { TERM: "xterm-256color", SSH_TTY: "/dev/pts/1", SYTUI_GRAPHICS: "kitty" };
  it.each([
    ["another terminal", inherited, "kitty(0.49.2)", null, "direct"],
    [
      "a terminal in Zellij",
      { ...inherited, ZELLIJ: "0" },
      "Zellij(0.44)",
      "zellij",
      "multiplexer",
    ],
    ["tmux", inherited, "tmux 3.8a", "tmux", "tmux-kitty"],
    ["no answer", inherited, null, "tmux", "tmux-kitty"],
    ["tmux over SSH", overSsh, "tmux 3.8a", "tmux", "multiplexer"],
    ["a terminal over SSH", overSsh, "kitty(0.49.2)", null, "ssh"],
  ])("lets the version answer decide on tmux: %s", (_, variables, version, multiplexer, route) => {
    const detected = detectEnvironment({
      environment: variables,
      replies: { ...replies, version },
    });
    expect(detected.multiplexer.value).toBe(multiplexer);
    expect(detected.graphics.route.value).toBe(route);
  });

  it.each([
    ["another terminal", "1;95;0", null, "direct"],
    ["tmux", "84;0;0", "tmux", "tmux-kitty"],
  ])("tells %s without a version by its secondary attributes", (_, attributes, name, route) => {
    const detected = detectEnvironment({
      environment: inherited,
      replies: { ...replies, version: null, secondaryAttributes: attributes },
    });
    expect(detected.multiplexer.value).toBe(name);
    expect(detected.graphics.route.value).toBe(route);
  });

  it("reports the keyboard protocol VS Code confirms, and unknown before it answers", () => {
    const variables = { TERM_PROGRAM: "vscode" };
    expect(detectEnvironment({ environment: variables }).keyboardProtocol.confidence).toBe(
      "unknown",
    );
    const answered = detectEnvironment({
      environment: variables,
      replies: { ...replies, keyboardProtocol: true },
    });
    expect(answered.keyboardProtocol).toMatchObject({ value: "kitty", confidence: "observed" });
    expect(answered.evidence.variables).toEqual(variables);
  });
});
