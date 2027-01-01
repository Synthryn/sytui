import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveStyleEnvironment } from "../../src/host/facade-style-environment.ts";
import type { SytuiTerminalReplies } from "../../src/react/index.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

interface Answer {
  readonly reply: string;
}

interface Recording {
  readonly env?: Record<string, string>;
  readonly meta?: { readonly env: Record<string, string> };
  /** `scripts/termprobe.py` lists its queries; the probe recordings name each as a key. */
  readonly queries?: readonly (Answer & { readonly name: string })[];
  readonly da1?: Answer;
  readonly da2?: Answer;
  readonly xtversion?: Answer;
  readonly kitty_keyboard?: Answer;
}

const isRecording = (value: unknown): value is Recording =>
  typeof value === "object" && value !== null && ("env" in value || "meta" in value);

function recorded(name: string): Recording {
  const path = new URL(
    `../../../../crates/sytui-terminal/tests/fixtures/terminals/${name}.json`,
    import.meta.url,
  );
  // The probe recordings keep their variables under `_meta`.
  const source = readFileSync(path, "utf8").replace('"_meta":', '"meta":');
  const recording: unknown = JSON.parse(source);
  if (!isRecording(recording)) throw new Error(`${name} is not a recording`);
  return recording;
}

/** Variables as real terminals set them; the recordings are made with `scripts/termprobe.py`. */
function recordedVariables(name: string): Record<string, string> {
  const recording = recorded(name);
  const variables = recording.env ?? recording.meta?.env;
  if (variables === undefined) throw new Error(`${name} records no environment`);
  return variables;
}

/** The terminal's answers to the start-up questions, as the native session hands them over. */
function recordedReplies(name: string): SytuiTerminalReplies {
  const recording = recorded(name);
  const answer = (query: string, key: "da1" | "da2" | "xtversion" | "kitty_keyboard"): string =>
    recording.queries?.find((entry) => entry.name === query)?.reply ?? recording[key]?.reply ?? "";
  // Each reply between its introducer (`ESC P > |`, `ESC [ ?`, `ESC [ >`) and its end.
  const version = answer("XTVERSION", "xtversion");
  const primary = answer("DA1", "da1");
  const secondary = answer("DA2", "da2");
  return {
    version: version === "" ? null : version.slice(4, -2),
    keyboardProtocol: answer("Kitty keyboard CSI ? u", "kitty_keyboard") !== "",
    primaryAttributes: primary === "" ? null : primary.slice(3, -1),
    secondaryAttributes: secondary === "" ? null : secondary.slice(3, -1),
    graphicsAttributes: null,
    colorScheme: null,
  };
}

function styleVariables(variables: Record<string, string>): { term: string; colorTerm?: string } {
  const term = variables["TERM"] ?? "";
  const colorTerm = variables["COLORTERM"];
  return colorTerm === undefined || colorTerm === "" ? { term } : { term, colorTerm };
}

function colorDepthOf(variables: Record<string, string>): string | undefined {
  return resolveStyleEnvironment({
    environment: {
      platform: "linux",
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      ...styleVariables(variables),
    },
  }).colorDepth;
}

/** The first device attributes in a start-up exchange that was recorded as one stream. */
function streamAttributes(name: string): string {
  const path = new URL(
    `../../../../crates/sytui-terminal/tests/fixtures/terminals/${name}.in`,
    import.meta.url,
  );
  const attributes = /\[\?([\d;]+)c/u.exec(readFileSync(path, "latin1"))?.[1];
  if (attributes === undefined) throw new Error(`${name} holds no device attributes`);
  return attributes;
}

describe("recorded terminals", () => {
  it.each([
    // recording, terminal, multiplexer, inline images before any probe, colour depth
    ["alacritty-0.13.2", "alacritty", null, "unknown", "truecolor"],
    ["foot-1.16.2", "foot", null, "unknown", "truecolor"],
    ["kitty-0.32.2", "kitty", null, "kitty", "truecolor"],
    ["konsole-23.08.5", "konsole", null, "unknown", "truecolor"],
    ["mlterm-3.9.3", "mlterm", null, "unknown", "truecolor"],
    ["probe-ghostty", "ghostty", null, "kitty", "truecolor"],
    ["probe-vscodium-default", "vscode", null, "unknown", "truecolor"],
    ["probe-vscodium-images", "vscode", null, "unknown", "truecolor"],
    ["sakura-3.8.7", "vte", null, "unknown", "truecolor"],
    ["screen-4.9.1-in-kitty", "kitty", "screen", "cell", "truecolor"],
    ["tmux-3.4-in-kitty", "kitty", "tmux", "cell", "truecolor"],
    ["xfce4-terminal-1.1.3", "vte", null, "unknown", "truecolor"],
    ["xterm-390", "xterm", null, "unknown", "ansi16"],
  ])("%s", (name, terminal, multiplexer, renderer, colorDepth) => {
    const variables = recordedVariables(name);
    const detected = detectEnvironment({ environment: variables });
    expect({
      terminal: detected.terminal.value,
      multiplexer: detected.multiplexer.value,
      renderer: detected.graphics.renderer.value,
    }).toEqual({ terminal, multiplexer, renderer });
    expect(colorDepthOf(variables)).toBe(colorDepth);
  });

  // An SSH login carries `TERM` and no other variable of the terminal: its answers must do.
  it.each([
    // recording, terminal, how sure, multiplexer, colour depth
    ["alacritty-0.13.2", "alacritty", "inferred", null, "ansi16"],
    ["foot-1.16.2", "foot", "observed", null, "ansi16"],
    ["kitty-0.32.2", "kitty", "observed", null, "ansi16"],
    ["konsole-23.08.5", "konsole", "observed", null, "ansi256"],
    ["mlterm-3.9.3", "mlterm", "observed", null, "ansi16"],
    ["probe-ghostty", "ghostty", "observed", null, "ansi16"],
    ["probe-vscodium-default", "unknown", "unknown", null, "ansi256"],
    ["probe-vscodium-images", "unknown", "unknown", null, "ansi256"],
    ["sakura-3.8.7", "vte", "observed", null, "ansi256"],
    ["screen-4.9.1-in-kitty", "unknown", "unknown", "screen", "ansi16"],
    ["tmux-3.4-in-kitty", "unknown", "unknown", "tmux", "ansi256"],
    ["xfce4-terminal-1.1.3", "vte", "observed", null, "ansi256"],
    ["xterm-390", "xterm", "observed", null, "ansi16"],
    ["xterm-390-vt340", "xterm", "observed", null, "ansi16"],
  ])("%s by its answers over SSH", (name, terminal, confidence, multiplexer, colorDepth) => {
    const { TERM = "" } = recordedVariables(name);
    const variables = { TERM, SSH_TTY: "/dev/pts/1" };
    const detected = detectEnvironment({ environment: variables, replies: recordedReplies(name) });
    expect({
      terminal: [detected.terminal.value, detected.terminal.confidence],
      multiplexer: detected.multiplexer.value,
    }).toEqual({ terminal: [terminal, confidence], multiplexer });
    expect(colorDepthOf(variables)).toBe(colorDepth);
  });

  // Recorded from WSL through the Windows console as one stream, with no answer to the version
  // question: nothing in it names the terminal, so none may be guessed.
  it.each(["nightly-wsl", "rex-wsl"])("%s is not given a name", (name) => {
    const detected = detectEnvironment({
      environment: { TERM: "xterm-256color" },
      replies: {
        version: null,
        keyboardProtocol: false,
        primaryAttributes: streamAttributes(name),
        secondaryAttributes: null,
        graphicsAttributes: null,
        colorScheme: null,
      },
    });
    expect([detected.terminal.value, detected.multiplexer.value]).toEqual(["unknown", null]);
  });
});
