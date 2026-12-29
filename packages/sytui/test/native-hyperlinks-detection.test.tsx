/** @jsxImportSource @synthryn/sytui */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeTerminalApp, type NativeCommitContext } from "../src/host/index.ts";
import { detectEnvironment } from "../src/terminal-services/environment.ts";
import { hyperlinksEnabled, withHyperlinks } from "../src/terminal-services/hyperlinks.ts";
import { createNativeTestHarness } from "./support/conformance/native-harness.ts";
import { createHarness } from "./react/direct-helpers.ts";
import {
  ambientTerminalEnvironment,
  FactoryInput,
  FactoryOutput,
  factoryOptions,
} from "./host/terminal-factory-support.ts";

const OPEN = /\u001b\]8;(?:id=\d+)?;https:\/\/example\.test\/\u001b\\/u;

/** What a terminal with these variables receives for a link: the host's own profile and evidence, the engine's bytes. */
async function linkOutput(
  variables: Record<string, string>,
  setting: boolean | "auto" = "auto",
): Promise<string> {
  const on = hyperlinksEnabled(setting, detectEnvironment({ environment: variables }), variables);
  const runtime = createNodeTerminalApp({
    ...factoryOptions(new FactoryInput(), new FactoryOutput()),
    environment: {
      ...withHyperlinks(undefined, on),
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: variables["TERM"] ?? "xterm-256color",
    },
  });
  const h = createHarness();
  const native = createNativeTestHarness({ viewport: { columns: 40, rows: 2 } });
  try {
    h.root.render(<a href="https://example.test/">docs</a>);
    const commit = h.take();
    if (commit === null) throw new Error("the render produced no commit");
    const snapshot = runtime.capabilities.snapshot;
    const context: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: String(commit.revision),
      rootEpoch: "1",
      columns: 40,
      rows: 2,
      frame: "link",
      colorDepth: "truecolor",
      noColor: false,
      profile: runtime.selection.profile,
      capabilitySnapshot: {
        route: snapshot.route,
        routeGeneration: snapshot.routeGeneration,
        evidence: snapshot.capabilities.evidence,
      },
    };
    expect(native.commit({ bytes: commit.encoded, context }).accepted).toBe(true);
    // Every drained byte: flush() alone returns only the last drain's output.
    return (await native.capture()).outputText;
  } finally {
    h.root.unmount();
    native.dispose();
    runtime.app.dispose();
  }
}

describe("hyperlinks by terminal", () => {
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

  it("writes OSC 8 for Kitty and Ghostty", async () => {
    expect(await linkOutput({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" })).toMatch(OPEN);
    expect(await linkOutput({ TERM_PROGRAM: "ghostty", TERM: "xterm-ghostty" })).toMatch(OPEN);
  });

  it("writes only the label for a plain or unknown terminal", async () => {
    const plain = await linkOutput({ TERM: "xterm-256color" });
    expect(plain).toContain("docs");
    expect(plain).not.toContain("\u001b]8;");
    const unknown = await linkOutput({});
    expect(unknown).toContain("docs");
    expect(unknown).not.toContain("\u001b]8;");
  });

  it("obeys the force setting in both directions", async () => {
    expect(await linkOutput({ TERM: "xterm-256color" }, true)).toMatch(OPEN);
    const forcedOff = await linkOutput({ KITTY_WINDOW_ID: "1", TERM: "xterm-kitty" }, false);
    expect(forcedOff).toContain("docs");
    expect(forcedOff).not.toContain("\u001b]8;");
  });
});
