import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME } from "@sytui/core";
import type { SytuiTheme as StyleTheme } from "../src/public-types-style.ts";
import type {
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "@sytui/host-node";

import { createSytuiRenderRoot, DEFAULT_RESOURCE_PROFILE } from "../src/index.ts";

import { requireNativeFrame } from "./native-render-evidence.ts";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource, SourceAppOptions } from "../src/host-source.ts";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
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
  readonly isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

const renderContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

const redTheme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "facade-red-paint",
  tokens: { ...DEFAULT_THEME.tokens, content: "red", panel: "blue" },
};

const greenTheme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "facade-green-paint",
  tokens: { ...DEFAULT_THEME.tokens, content: "green", panel: "yellow" },
};

function source(): FrameSource<null> {
  return {
    dispose: () => undefined,
    getSnapshot: () => null,
    render: () => (
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />
    ),
    subscribe: () => () => undefined,
  };
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  theme: StyleTheme,
): SourceAppOptions<null> {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
        noColor: false,
      },
      input,
      output,
      resourceProfile: DEFAULT_RESOURCE_PROFILE,
    },
    source: source(),
    styleEnvironment: { colorDepth: "ansi256", noColor: false },
    theme,
  };
}

async function encoded(theme: StyleTheme): Promise<string> {
  const input = new TestInput();
  const output = new TestOutput();
  const app = createSourceApp(appOptions(input, output, theme));
  await app.start();
  await app.close();
  return new TextDecoder().decode(Uint8Array.from(output.bytes));
}

describe("facade theme paint output", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the public resource profile scoped to enforced terminal output budgets", () => {
    expect(Object.keys(DEFAULT_RESOURCE_PROFILE).toSorted()).toEqual([
      "outputBytes",
      "profileId",
      "revision",
      "terminalOperations",
      "writeBoundaries",
    ]);
  });

  it("changes both the resolved frame identity and encoded terminal colors", async () => {
    const redRendered = createSytuiRenderRoot({ theme: redTheme })(
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />,
      renderContext,
    );
    const greenRendered = createSytuiRenderRoot({ theme: greenTheme })(
      <text text="paint" style={{ paint: { background: "panel", foreground: "content" } }} />,
      renderContext,
    );
    const redFrame = requireNativeFrame(redRendered, { theme: redTheme });
    const greenFrame = requireNativeFrame(greenRendered, { theme: greenTheme });

    expect(redFrame.styles).toContainEqual({
      attributes: [],
      background: "blue",
      foreground: "red",
      id: "1",
    });
    expect(redFrame.themeProfileHash).not.toBe(greenFrame.themeProfileHash);
    const redOutput = await encoded(redTheme);
    const greenOutput = await encoded(greenTheme);
    expect(redOutput).toContain("\u001b[0;38;5;1;48;5;4m");
    expect(greenOutput).toContain("\u001b[0;38;5;2;48;5;3m");
    expect(redOutput).not.toBe(greenOutput);
  });

  it("projects a card background through padding and preserves its text foreground", () => {
    const rendered = createSytuiRenderRoot({ theme: redTheme })(
      <view
        id={1n}
        style={{
          layout: {
            direction: "column",
            width: { kind: "cells", value: 6 },
            height: { kind: "cells", value: 3 },
            padding: 1,
          },
          paint: { background: "panel" },
        }}
      >
        <text id={2n} text="card" style={{ paint: { foreground: "content" } }} />
      </view>,
      {
        ...renderContext,
        interaction: { ...renderContext.interaction, viewport: { columns: 6, rows: 3 } },
      },
    );
    const frame = requireNativeFrame(rendered, {
      theme: redTheme,
      viewport: { columns: 6, rows: 3 },
    });
    const styles = new Map(frame.styles.map((style) => [style.id, style] as const));
    const emptyCells = frame.cells.filter((cell) => cell.kind === "empty");

    expect(frame.cells).toHaveLength(18);
    expect(emptyCells).not.toHaveLength(0);
    expect(frame.spans.map((span) => span.text).join("")).toBe("card");
    expect(emptyCells.every((cell) => styles.get(cell.styleId)?.background === "blue")).toBe(true);
    expect(frame.spans.every((span) => styles.get(span.styleId)?.background === "blue")).toBe(true);
    const textStyles = frame.spans
      .filter((span) => span.text === "c")
      .map((span) => styles.get(span.styleId));
    expect(textStyles).toContainEqual(
      expect.objectContaining({ background: "blue", foreground: "red" }),
    );
  });
});
