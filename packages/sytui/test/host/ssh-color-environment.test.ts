import { describe, expect, it } from "vitest";

import { registerLoadedNativeSession } from "../../src/host/native.ts";
import {
  resolveStyleEnvironment,
  type TerminalAppHostEnvironment,
} from "../../src/host/facade-style-environment.ts";

const base: TerminalAppHostEnvironment = {
  inputIsTTY: true,
  outputIsTTY: true,
  platform: "linux",
  rawModeAvailable: true,
  route: "ssh",
};

function resolve(environment: TerminalAppHostEnvironment) {
  return resolveStyleEnvironment({ environment: { ...base, ...environment } });
}

function terminalEnv(term: string, colorTerm: string | undefined) {
  return { term, ...(colorTerm === undefined ? {} : { colorTerm }) };
}

describe("colour over SSH", () => {
  it.each([
    { term: "xterm-256color", colorTerm: undefined, depth: "ansi256" },
    { term: "xterm-ghostty", colorTerm: "truecolor", depth: "truecolor" },
    { term: "xterm-kitty", colorTerm: "24bit", depth: "truecolor" },
    { term: "xterm-ghostty", colorTerm: undefined, depth: "ansi16" },
    { term: "dumb", colorTerm: "truecolor", depth: "monochrome" },
    { term: "unknown", colorTerm: "truecolor", depth: "monochrome" },
    { term: "", colorTerm: "truecolor", depth: "monochrome" },
  ] as const)("takes TERM=$term COLORTERM=$colorTerm as $depth", ({ term, colorTerm, depth }) => {
    const style = resolve(terminalEnv(term, colorTerm));
    expect(style.colorDepth).toBe(depth);
    expect(style.noColor).toBe(depth === "monochrome");
  });

  it("keeps NO_COLOR absolute", () => {
    expect(
      resolve({ term: "xterm-256color", colorTerm: "truecolor", noColor: true }),
    ).toMatchObject({ colorDepth: "monochrome", noColor: true });
  });

  it("trusts a coherent native observation for a terminal that is not Kitty", () => {
    const witness = { route: "sytui-node-terminal", routeGeneration: "1", epoch: "0" } as const;
    const observation = {
      route: "posix",
      columns: 80,
      rows: 24,
      colorDepth: "truecolor",
      inputIsTerminal: true,
      outputIsTerminal: true,
      headless: false,
      hostRoute: witness.route,
      hostRouteGeneration: witness.routeGeneration,
      hostRouteEpoch: witness.epoch,
      nativeSessionGeneration: "1",
      nativeRouteGeneration: "direct",
      resizeGeneration: "0",
      graphicsReuploadGeneration: "0",
      renderBackend: "cell",
      graphicsProof: "open",
      graphicsLossReason: null,
    } as const;
    const session = { terminalObservation: () => observation };
    registerLoadedNativeSession(session);
    const style = resolveStyleEnvironment(
      {
        environment: {
          ...base,
          term: "xterm-256color",
          dimensions: { columns: 80, rows: 24 },
          nativeObservation: observation,
        },
      },
      { session, ...witness },
    );
    expect(style).toMatchObject({ colorDepth: "truecolor", noColor: false });
  });
});
