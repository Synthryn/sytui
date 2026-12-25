import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveStyleEnvironment } from "../../src/host/facade-style-environment.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

interface Recording {
  readonly env?: Record<string, string>;
  readonly meta?: { readonly env: Record<string, string> };
}

const isRecording = (value: unknown): value is Recording =>
  typeof value === "object" && value !== null && ("env" in value || "meta" in value);

/** Variables as real terminals set them; the recordings are made with `scripts/termprobe.py`. */
function recordedVariables(name: string): Record<string, string> {
  const path = new URL(
    `../../../../crates/sytui-terminal/tests/fixtures/terminals/${name}.json`,
    import.meta.url,
  );
  // The probe recordings keep their variables under `_meta`.
  const source = readFileSync(path, "utf8").replace('"_meta":', '"meta":');
  const recording: unknown = JSON.parse(source);
  if (!isRecording(recording)) throw new Error(`${name} is not a recording`);
  const variables = recording.env ?? recording.meta?.env;
  if (variables === undefined) throw new Error(`${name} records no environment`);
  return variables;
}

function styleVariables(variables: Record<string, string>): { term: string; colorTerm?: string } {
  const term = variables["TERM"] ?? "";
  const colorTerm = variables["COLORTERM"];
  return colorTerm === undefined || colorTerm === "" ? { term } : { term, colorTerm };
}

describe("recorded terminals", () => {
  it.each([
    // recording, terminal, multiplexer, inline images before any probe, colour depth
    ["alacritty-0.13.2", "alacritty", null, "unknown", "truecolor"],
    ["foot-1.16.2", "foot", null, "unknown", "truecolor"],
    ["kitty-0.32.2", "kitty", null, "kitty", "truecolor"],
    ["konsole-23.08.5", "konsole", null, "unknown", "truecolor"],
    ["mlterm-3.9.3", "unknown", null, "unknown", "truecolor"],
    ["probe-ghostty", "ghostty", null, "kitty", "truecolor"],
    ["probe-vscodium-default", "vscode", null, "unknown", "truecolor"],
    ["probe-vscodium-images", "vscode", null, "unknown", "truecolor"],
    ["sakura-3.8.7", "vte", null, "unknown", "truecolor"],
    ["screen-4.9.1-in-kitty", "kitty", "screen", "cell", "truecolor"],
    ["tmux-3.4-in-kitty", "kitty", "tmux", "cell", "truecolor"],
    ["xfce4-terminal-1.1.3", "vte", null, "unknown", "truecolor"],
    ["xterm-390", "unknown", null, "unknown", "ansi16"],
  ])("%s", (name, terminal, multiplexer, renderer, colorDepth) => {
    const variables = recordedVariables(name);
    const detected = detectEnvironment({ environment: variables });
    expect({
      terminal: detected.terminal.value,
      multiplexer: detected.multiplexer.value,
      renderer: detected.graphics.renderer.value,
    }).toEqual({ terminal, multiplexer, renderer });
    const style = resolveStyleEnvironment({
      environment: {
        platform: "linux",
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        ...styleVariables(variables),
      },
    });
    expect(style.colorDepth).toBe(colorDepth);
  });
});
