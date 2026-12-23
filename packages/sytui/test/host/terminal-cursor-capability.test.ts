import { EventEmitter } from "node:events";

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { compiledTerminfo } from "./terminfo-fixture.ts";

import {
  createNodeTerminalApp,
  type NodeTerminalEnvironment,
  type StdioInputStream,
  type StdioOutputStream,
} from "../../src/host/index.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;

  write(): boolean {
    return true;
  }
}

function app(
  capabilities: NodeTerminalEnvironment["capabilities"],
  terminalOwnership: "host" | "native" = "host",
  term = "xterm-256color",
) {
  return createNodeTerminalApp({
    terminalOwnership,
    environment: omitUndefined({
      capabilities,
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "direct",
      term,
    }),
    input: new TestInput(),
    output: new TestOutput(),
    remote: false,
    renderRoot: () => {
      throw new Error("terminal factory test never starts the app");
    },
    resourceProfile: {
      profileId: "cursor-capability-test",
      revision: "0.1",
      outputBytes: 1_024,
      terminalOperations: 32,
      writeBoundaries: 32,
    },
    source: {
      getSnapshot: () => "root",
      render: (state: string) => state,
      subscribe: () => () => undefined,
    },
  });
}

describe("physical cursor capability configuration", () => {
  it("seeds observed evidence only for an explicit matching route", () => {
    const runtime = app({ cursor: true, route: "direct" });

    expect(runtime.capabilities.get("cursor")).toMatchObject({
      conflict: false,
      recognition: "confirmed",
      route: runtime.host.snapshot.capabilities.route,
      routeGeneration: runtime.host.snapshot.capabilities.routeGeneration,
      source: "environment",
      state: "observed",
    });
    runtime.app.dispose();
  });

  it.each([
    ["route-less", { cursor: true }],
    ["mismatched route", { cursor: true, route: "tmux" }],
    ["TERM only", undefined],
  ] as const)("keeps %s cursor evidence unknown", (_name, capabilities) => {
    const runtime = app(capabilities);

    expect(runtime.capabilities.get("cursor")).toMatchObject({
      conflict: false,
      recognition: "unknown",
      source: "fallback",
      state: "unknown",
    });
    runtime.app.dispose();
  });

  it("seeds cursor evidence for native-owned output on the same interactive selection", () => {
    const runtime = app(undefined, "native");

    expect(runtime.capabilities.get("cursor")).toMatchObject({
      conflict: false,
      recognition: "confirmed",
      route: runtime.host.snapshot.capabilities.route,
      source: "environment",
      state: "observed",
    });
    runtime.app.dispose();
  });

  it("does not seed native cursor evidence when cursor mode is configured off", () => {
    const runtime = app({ cursor: false, route: "direct" }, "native");

    expect(runtime.capabilities.get("cursor")).toMatchObject({ state: "unknown" });
    runtime.app.dispose();
  });

  it("keeps cursor mode disabled when explicitly configured false", () => {
    const runtime = app({ cursor: false, route: "direct" });

    expect(runtime.selection.modes.cursor).toBe(false);
    expect(runtime.capabilities.get("cursor")).toMatchObject({
      recognition: "unknown",
      source: "fallback",
      state: "unknown",
    });
    runtime.app.dispose();
  });

  describe("unrecognized TERM names", () => {
    const home = mkdtempSync(join(tmpdir(), "sytui-terminfo-"));
    afterEach(() => vi.unstubAllEnvs());
    afterAll(() => rmSync(home, { recursive: true, force: true }));

    it("seeds native cursor evidence when ~/.terminfo resolves cursor addressing", () => {
      mkdirSync(join(home, ".terminfo", "77"), { recursive: true });
      writeFileSync(join(home, ".terminfo", "77", "wezterm-fixture"), compiledTerminfo(true));
      vi.stubEnv("HOME", home);
      // homedir() reads USERPROFILE, not HOME, on Windows.
      vi.stubEnv("USERPROFILE", home);
      vi.stubEnv("TERMINFO", "");
      vi.stubEnv("TERMINFO_DIRS", "");
      const runtime = app(undefined, "native", "wezterm-fixture");

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.capabilities.get("cursor")).toMatchObject({ state: "observed" });
      runtime.app.dispose();
    });

    it("leaves cursor evidence to the position probe without a terminfo entry", () => {
      vi.stubEnv("HOME", home);
      // homedir() reads USERPROFILE, not HOME, on Windows.
      vi.stubEnv("USERPROFILE", home);
      vi.stubEnv("TERMINFO", "");
      vi.stubEnv("TERMINFO_DIRS", "");
      const runtime = app(undefined, "native", "no-such-terminal");

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.modes.cursor).toBe(true);
      expect(runtime.capabilities.get("cursor")).toMatchObject({ state: "unknown" });
      runtime.app.dispose();
    });
  });
});
