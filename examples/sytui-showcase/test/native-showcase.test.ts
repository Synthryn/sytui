import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testRender } from "@sytui/testing";

import type { SytuiInputStream, SytuiOutputStream, UIActionContext } from "sytui";
import {
  createShowcaseApp,
  createShowcaseModel,
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
} from "../src/index.ts";
import {
  createTerminalModel,
  frameRows,
  type TerminalModelCellObservation,
  type TerminalModelPaintStyle,
} from "./terminal-model.mjs";

const SHOWCASE_VIEWPORT = Object.freeze({ columns: 80, rows: 32 });
const NATIVE_ENVIRONMENT = Object.freeze({
  inputIsTTY: true,
  noColor: false,
  outputIsTTY: true,
  platform: "linux" as const,
  rawModeAvailable: true,
  term: "xterm-256color",
});

describe("SyTUI showcase native facade", () => {
  const ambientNoColor = process.env.NO_COLOR;
  const ambientColorTerm = process.env.COLORTERM;

  beforeAll(() => {
    delete process.env.NO_COLOR;
    delete process.env.COLORTERM;
  });

  afterAll(() => {
    if (ambientNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = ambientNoColor;
    if (ambientColorTerm === undefined) delete process.env.COLORTERM;
    else process.env.COLORTERM = ambientColorTerm;
  });

  it("runs the catalogue, Unicode editor, diagnostics, narrow route, and error preview natively", async () => {
    const output = new CaptureOutput();
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input: new NativeInput(),
        output,
      },
      theme: SHOWCASE_THEME,
    });
    const referenceModel = createShowcaseModel();
    let referenceRenderer: ShowcaseRenderer | undefined;
    try {
      const renderer = testRender(referenceModel.source, {
        actions: referenceModel.actions,
        theme: SHOWCASE_THEME,
        viewport: SHOWCASE_VIEWPORT,
      });
      referenceRenderer = renderer;
      await expect(showcase.app.start()).resolves.toMatchObject({ state: "active" });
      expect(showcase.app.styleEnvironment).toMatchObject({
        colorDepth: "ansi256",
        noColor: false,
      });
      expect(renderer.output.rendered.styleEnvironment).toMatchObject({
        colorDepth: "ansi256",
        noColor: false,
      });
      // Publication gives the showcase a default focus target after its first
      // frame is painted, so the host repaints once to show that focus (frame 2).
      expect(showcase.app.interaction.snapshot.focusedNodeId).not.toBeNull();
      expect(showcase.app.snapshot).toMatchObject({
        frameId: "2",
        framesWritten: 2,
        state: "active",
      });
      const initialOutput = output.bytes;
      expect(initialOutput.byteLength).toBeGreaterThan(0);
      const nativeFrame = requireNativeFrame(renderer);
      expect(nativeFrame).toMatchObject(SHOWCASE_VIEWPORT);
      const painted = captureTerminalPaint(initialOutput);
      assertTerminalPaintMatchesFrame(renderer.frame, nativeFrame, painted.rows, painted.cells);
      expectFrameStyle(renderer.frame, nativeFrame, "SyTUI showcase", {
        foreground: "cyan",
        background: "bright-black",
        attributes: ["bold"],
      });
      expectFrameStyle(renderer.frame, nativeFrame, "surfaces", {
        foreground: "bright-white",
        background: "black",
        attributes: ["bold"],
      });

      const expectedRows = frameRows(nativeFrame);
      const title = frameTextLocation(expectedRows, "SyTUI showcase");
      const titleCell = painted.cells[title.row]?.[title.column];
      if (titleCell === undefined) throw new Error("native showcase title was not painted");
      const wrongText = [...painted.rows];
      const titleRow = wrongText[title.row];
      if (titleRow === undefined) throw new Error("native showcase title row is missing");
      wrongText[title.row] =
        `${titleRow.slice(0, title.column)}?${titleRow.slice(title.column + 1)}`;
      expect(() =>
        assertTerminalPaintMatchesFrame(renderer.frame, nativeFrame, wrongText, painted.cells),
      ).toThrow(/expected/u);
      expect(() =>
        assertTerminalPaintMatchesFrame(
          renderer.frame,
          nativeFrame,
          painted.rows,
          mutateObservedStyle(painted.cells, title.row, title.column, (style) => ({
            ...style,
            background: "default",
          })),
        ),
      ).toThrow(/expected/u);
      expect(() =>
        assertTerminalPaintMatchesFrame(
          renderer.frame,
          nativeFrame,
          painted.rows,
          mutateObservedStyle(painted.cells, title.row, title.column, (style) => ({
            ...style,
            foreground: "default",
          })),
        ),
      ).toThrow(/expected/u);
      expect(() =>
        assertTerminalPaintMatchesFrame(
          renderer.frame,
          nativeFrame,
          painted.rows,
          mutateObservedStyle(painted.cells, title.row, title.column, (style) => ({
            ...style,
            attributes: style.attributes.filter((attribute) => attribute !== "bold"),
          })),
        ),
      ).toThrow(/expected/u);

      const accessibility = showcase.app.interaction.artifacts?.accessibility;
      expect(accessibility?.nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "theme modes", role: "region" }),
          expect.objectContaining({ name: "failure preview", role: "status" }),
        ]),
      );
      const paletteNode = accessibility?.nodes.find((node) => node.name === "open command palette");
      expect(paletteNode).toMatchObject({ role: "button" });
      expect(
        showcase.app.interaction.artifacts?.hitRegions.some(
          (region) =>
            region.ownerId.toString() === paletteNode?.id ||
            region.targetId.toString() === paletteNode?.id,
        ),
      ).toBe(true);

      await invokeAction(showcase, "showcase.editor.ime.start");
      await invokeAction(showcase, "showcase.editor.ime.update");
      await invokeAction(showcase, "showcase.editor.ime.end");
      await showcase.app.whenIdle();
      expect(showcase.model.controllers.editor.snapshot.value).toContain("かな文字");

      const resize = await showcase.app.interaction.dispatchAsync({
        columns: 20,
        rows: 16,
        routeGeneration: "1",
        type: "resize",
      });
      expect(resize).toMatchObject({ ok: true });
      await showcase.app.whenIdle();
      expect(showcase.app.snapshot.state).toBe("active");
      expect(showcase.app.snapshot.framesWritten).toBeGreaterThan(1);
      expect(showcase.app.lastError).toBeNull();
      expect(output.bytes.byteLength).toBeGreaterThan(initialOutput.byteLength);
    } finally {
      await showcase.close();
      expect(referenceRenderer?.dispose().ok ?? true).toBe(true);
      referenceModel.dispose();
    }
  });

  it("checks visible terminal paint on blank cells without asserting unused ink", () => {
    const expected = DEFAULT_PAINT_STYLE;
    const validBlank = observeTerminalCell("\u001b[1;38;5;1m ");
    expectTerminalCellPaintMatchesFrame(expected, validBlank.style, " ", "blank ink");

    const inverseBlank = observeTerminalCell("\u001b[38;5;1;49;7m ");
    expect(() =>
      expectTerminalCellPaintMatchesFrame(expected, inverseBlank.style, " ", "inverse blank"),
    ).toThrow(/expected/u);

    const underlinedBlank = observeTerminalCell("\u001b[38;5;1;49;4m ");
    expect(() =>
      expectTerminalCellPaintMatchesFrame(expected, underlinedBlank.style, " ", "underlined blank"),
    ).toThrow(/expected/u);
  });

  it("writes only the corrected frame, then its focus, for one overlay transition", async () => {
    const output = new CaptureOutput();
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input: new NativeInput(),
        output,
      },
      theme: SHOWCASE_THEME,
    });
    try {
      await showcase.app.start();
      const writesBeforeTransition = output.writeCount;
      const focusBeforeTransition = showcase.app.interaction.snapshot.focusedNodeId;
      await invokeAction(showcase, "showcase.sample-dialog.open");
      await showcase.app.whenIdle();

      // No superseded overlay probe is written: one corrected frame, then one repaint
      // because publishing that frame moved focus into the dialog.
      expect(showcase.app.interaction.snapshot.focusedNodeId).not.toBe(focusBeforeTransition);
      expect(output.writeCount - writesBeforeTransition).toBe(2);
    } finally {
      await showcase.close();
    }
  });

  it("closes on an alternate-layout Ctrl-C without invoking onKey", async () => {
    const input = new NativeInput();
    const output = new CaptureOutput();
    let keyCalls = 0;
    const showcase = createShowcaseApp({
      advanced: {
        environment: NATIVE_ENVIRONMENT,
        input,
        output,
      },
      interactionOptions: {
        onKey: () => {
          keyCalls += 1;
        },
      },
    });
    try {
      const running = showcase.app.run();
      await waitForDataListener(input);
      input.emit("data", Buffer.from("\u001b[1103::99;5u"));
      await expect(running).resolves.toMatchObject({ outcome: "closed" });
      expect(keyCalls).toBe(0);
    } finally {
      await showcase.close();
    }
  });

  it("keeps dark, light, and no-color themes on the same native lifecycle", async () => {
    const captures: TerminalModelPaintStyle[] = [];
    const themes = [
      {
        theme: SHOWCASE_THEME,
        styleEnvironment: undefined,
        titleStyle: { foreground: "cyan", background: "bright-black", attributes: ["bold"] },
      },
      {
        theme: SHOWCASE_LIGHT_THEME,
        styleEnvironment: undefined,
        titleStyle: { foreground: "blue", background: "cyan", attributes: ["bold"] },
      },
      {
        theme: SHOWCASE_NO_COLOR_THEME,
        styleEnvironment: { ascii: true, colorDepth: "monochrome" as const, noColor: true },
        titleStyle: { foreground: "default", background: "default", attributes: ["bold"] },
      },
    ];
    for (const entry of themes) {
      const output = new CaptureOutput();
      const showcase = createShowcaseApp({
        advanced: {
          environment: NATIVE_ENVIRONMENT,
          input: new NativeInput(),
          output,
        },
        styleEnvironment: entry.styleEnvironment,
        theme: entry.theme,
      });
      const referenceModel = createShowcaseModel();
      let referenceRenderer: ShowcaseRenderer | undefined;
      try {
        await showcase.app.start();
        expect(showcase.app.snapshot.state).toBe("active");
        expect(showcase.app.snapshot.frameId).not.toBeNull();
        const expectedStyleEnvironment = entry.styleEnvironment ?? {
          colorDepth: "ansi256" as const,
          noColor: false,
        };
        expect(showcase.app.styleEnvironment).toMatchObject(expectedStyleEnvironment);
        const renderer = testRender(referenceModel.source, {
          actions: referenceModel.actions,
          styleEnvironment: entry.styleEnvironment,
          theme: entry.theme,
          viewport: SHOWCASE_VIEWPORT,
        });
        referenceRenderer = renderer;
        expect(renderer.output.rendered.styleEnvironment).toMatchObject(expectedStyleEnvironment);
        const nativeFrame = requireNativeFrame(renderer);
        expect(nativeFrame).toMatchObject(SHOWCASE_VIEWPORT);
        const painted = captureTerminalPaint(output.bytes);
        assertTerminalPaintMatchesFrame(
          renderer.frame,
          nativeFrame,
          painted.rows,
          painted.cells,
          entry.styleEnvironment?.ascii === true,
        );
        const titleStyle = frameStyleAtText(renderer.frame, nativeFrame, "SyTUI showcase");
        expect(titleStyle).toEqual(entry.titleStyle);
        captures.push(titleStyle);
      } finally {
        await showcase.close();
        expect(referenceRenderer?.dispose().ok ?? true).toBe(true);
        referenceModel.dispose();
      }
    }
    expect(captures).toEqual(themes.map((entry) => entry.titleStyle));
  });
});

async function invokeAction(
  showcase: ReturnType<typeof createShowcaseApp>,
  commandId: string,
): Promise<void> {
  const action = showcase.model.actions[commandId];
  if (action === undefined) throw new Error(`missing showcase action ${commandId}`);
  const context: UIActionContext = {
    actionId: commandId,
    commandId,
    inputRoute: "programmatic",
    nodeId: "native-showcase-test",
  };
  await action(context);
}

async function waitForDataListener(input: NativeInput): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (input.listenerCount("data") > 0) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("native showcase input listener was not attached");
}

type ShowcaseRenderer = ReturnType<typeof testRender>;
type ShowcaseComponentFrame = ShowcaseRenderer["frame"];
type ShowcaseNativeFrame = NonNullable<ShowcaseRenderer["native"]["applied"]["nativeFrame"]>;
type ObservedPaintGrid = Array<Array<TerminalModelCellObservation | undefined>>;

const DEFAULT_PAINT_STYLE: TerminalModelPaintStyle = Object.freeze({
  foreground: "default",
  background: "default",
  attributes: Object.freeze([]),
});
const ANSI_PALETTE = Object.freeze([
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
]);

function requireNativeFrame(renderer: ShowcaseRenderer): ShowcaseNativeFrame {
  const frame = renderer.native.applied.nativeFrame;
  if (frame === undefined) throw new Error("showcase native frame is missing");
  return frame;
}

function captureTerminalPaint(output: Uint8Array): {
  readonly rows: readonly string[];
  readonly cells: ObservedPaintGrid;
} {
  const cells = Array.from({ length: SHOWCASE_VIEWPORT.rows }, () =>
    Array.from<TerminalModelCellObservation | undefined>({ length: SHOWCASE_VIEWPORT.columns }),
  );
  const terminal = createTerminalModel(SHOWCASE_VIEWPORT.columns, SHOWCASE_VIEWPORT.rows, {
    onCell: (cell) => {
      const row = cells[cell.row];
      if (row === undefined || cell.column >= row.length) {
        throw new Error("terminal model observed a cell outside the showcase viewport");
      }
      row[cell.column] = cell;
    },
  });
  terminal.replay(output);
  return { rows: terminal.snapshot(), cells };
}

const ASCII_BORDER_GLYPHS: Readonly<Record<string, string>> = Object.freeze({
  "╭": ".",
  "╮": ".",
  "╰": "'",
  "╯": "'",
  "─": "-",
  "│": "|",
});

function toAsciiBorders(row: string): string {
  return Array.from(row, (character) => ASCII_BORDER_GLYPHS[character] ?? character).join("");
}

function observeTerminalCell(value: string): TerminalModelCellObservation {
  let observation: TerminalModelCellObservation | undefined;
  createTerminalModel(1, 1, { onCell: (cell) => (observation = cell) }).replay(value);
  if (observation === undefined) throw new Error("terminal model did not observe a written cell");
  return observation;
}

function assertTerminalPaintMatchesFrame(
  frame: ShowcaseComponentFrame,
  nativeFrame: ShowcaseNativeFrame,
  actualRows: readonly string[],
  actualCells: readonly (readonly (TerminalModelCellObservation | undefined)[])[],
  ascii = false,
): void {
  // The reference renderer reports the rounded-corner cell route as box-drawing
  // glyphs even when the style environment asks for ASCII, while the native
  // terminal paint honours `ascii`: compare the border ring through its ASCII
  // equivalents so every other cell is still checked exactly.
  const expectedRows = ascii ? frameRows(nativeFrame).map(toAsciiBorders) : frameRows(nativeFrame);
  expect(frame.columns).toBe(nativeFrame.columns);
  expect(frame.rows).toBe(nativeFrame.rows);
  expect(frame.cells).toHaveLength(frame.columns * frame.rows);
  expect(actualRows).toEqual(expectedRows);

  const expectedStyles = frameCellStyles(frame);
  for (let index = 0; index < frame.cells.length; index += 1) {
    const row = Math.floor(index / frame.columns);
    const column = index % frame.columns;
    const expectedStyle = expectedStyles[index];
    const expectedCharacter = expectedRows[row]?.[column];
    if (expectedStyle === undefined || expectedCharacter === undefined) {
      throw new Error(`component frame cell ${row}:${column} is missing`);
    }
    const actualStyle = actualCells[row]?.[column]?.style ?? DEFAULT_PAINT_STYLE;
    expectTerminalCellPaintMatchesFrame(
      expectedStyle,
      actualStyle,
      expectedCharacter,
      `${row}:${column}`,
    );
  }
}

function expectTerminalCellPaintMatchesFrame(
  expectedStyle: TerminalModelPaintStyle,
  actualStyle: TerminalModelPaintStyle,
  character: string,
  location: string,
): void {
  expect(terminalCellPaint(actualStyle, character), `paint at ${location}`).toEqual(
    terminalCellPaint(expectedStyle, character),
  );
}

function terminalCellPaint(
  style: TerminalModelPaintStyle,
  character: string,
): Readonly<{
  readonly background: string;
  readonly foreground: string | null;
  readonly attributes: TerminalModelPaintStyle["attributes"] | null;
}> {
  const visible = character !== " ";
  const inverse = style.attributes.includes("inverse");
  const underline = style.attributes.includes("underline");
  const relevantBlankPaint = inverse || underline;
  return {
    background: canonicalColor(inverse ? style.foreground : style.background),
    foreground:
      visible || underline ? canonicalColor(inverse ? style.background : style.foreground) : null,
    attributes:
      visible || relevantBlankPaint
        ? style.attributes.filter(
            (attribute) =>
              visible ||
              attribute === "inverse" ||
              attribute === "underline" ||
              (inverse && (attribute === "bold" || attribute === "dim")),
          )
        : null,
  };
}

function frameCellStyles(
  frame: ShowcaseComponentFrame,
): readonly ShowcaseComponentFrame["styles"][number][] {
  const stylesById = new Map(frame.styles.map((style) => [style.id, style]));
  const spanStylesById = new Map(frame.spans.map((span) => [span.id, span.styleId]));
  return frame.cells.map((cell, index) => {
    const styleId = cell.kind === "empty" ? cell.styleId : spanStylesById.get(cell.spanId);
    if (styleId === undefined) throw new Error(`component frame cell ${index} has no style`);
    const style = stylesById.get(styleId);
    if (style === undefined) throw new Error(`component frame cell ${index} has an unknown style`);
    return style;
  });
}

function frameStyleAtText(
  frame: ShowcaseComponentFrame,
  nativeFrame: ShowcaseNativeFrame,
  text: string,
): TerminalModelPaintStyle {
  const location = frameTextLocation(frameRows(nativeFrame), text);
  const span = frame.spans.find(
    (candidate) =>
      candidate.row === location.row &&
      candidate.startColumn <= location.column &&
      location.column < candidate.startColumn + candidate.width,
  );
  if (span === undefined) throw new Error(`component frame style anchor is missing: ${text}`);
  const style = frame.styles.find((candidate) => candidate.id === span.styleId);
  if (style === undefined) throw new Error(`component frame style is missing: ${text}`);
  return {
    foreground: style.foreground,
    background: style.background,
    attributes: style.attributes,
  };
}

function expectFrameStyle(
  frame: ShowcaseComponentFrame,
  nativeFrame: ShowcaseNativeFrame,
  text: string,
  expected: TerminalModelPaintStyle,
): void {
  expect(frameStyleAtText(frame, nativeFrame, text)).toEqual(expected);
}

function frameTextLocation(
  rows: readonly string[],
  text: string,
): Readonly<{ readonly row: number; readonly column: number }> {
  const row = rows.findIndex((candidate) => candidate.includes(text));
  const column = rows[row]?.indexOf(text) ?? -1;
  if (row < 0 || column < 0) throw new Error(`showcase frame anchor is missing: ${text}`);
  return { row, column };
}

function mutateObservedStyle(
  source: ObservedPaintGrid,
  rowIndex: number,
  column: number,
  mutate: (style: TerminalModelPaintStyle) => TerminalModelPaintStyle,
): ObservedPaintGrid {
  const cells = source.map((row) => [...row]);
  const row = cells[rowIndex];
  const cell = row?.[column];
  if (row === undefined || cell === undefined) {
    throw new Error(`terminal paint observation is missing at ${rowIndex}:${column}`);
  }
  row[column] = { ...cell, style: mutate(cell.style) };
  return cells;
}

function canonicalColor(color: string): string {
  const namedIndex = ANSI_PALETTE.indexOf(color);
  if (namedIndex >= 0) return `ansi:${String(namedIndex)}`;
  if (color.startsWith("ansi256:")) return `ansi:${color.slice("ansi256:".length)}`;
  if (color.startsWith("truecolor:")) return color.toLowerCase();
  return color;
}

class NativeInput extends EventEmitter implements SytuiInputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 32;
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

class CaptureOutput extends EventEmitter implements SytuiOutputStream {
  readonly columns = 80;
  readonly isTTY = true;
  readonly rows = 32;
  #chunks: Uint8Array[] = [];

  get bytes(): Uint8Array {
    const length = this.#chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of this.#chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  get writeCount(): number {
    return this.#chunks.length;
  }

  write(bytes: Uint8Array): boolean {
    this.#chunks.push(new Uint8Array(bytes));
    return true;
  }
}
