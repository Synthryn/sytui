import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveStyleEnvironment } from "../../src/host/facade-style-environment.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

/** Variables as real terminals set them; the recordings are made with `scripts/termprobe.py`. */
function recordedVariables(name: string): Record<string, string> {
  const path = new URL(
    `../../../../crates/sytui-terminal/tests/fixtures/terminals/${name}.json`,
    import.meta.url,
  );
  const recording = JSON.parse(readFileSync(path, "utf8"));
  return recording.env ?? recording._meta.env;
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
        term: variables["TERM"] ?? "",
        ...(variables["COLORTERM"] ? { colorTerm: variables["COLORTERM"] } : {}),
      },
    });
    expect(style.colorDepth).toBe(colorDepth);
  });
});
