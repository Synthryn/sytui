import type { CellFrame } from "@sytui/spec";
import { DEFAULT_THEME, createStyleStateSnapshot, type StyleTheme } from "@sytui/core";
import { View, type UIElement } from "@sytui/jsx";
import { Button, Text, withUIThemeGlyphs } from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

/** One resolved terminal cell: its glyph and the style the native frame painted it with. */
export interface PaintedCell {
  readonly text: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly string[];
}

/** Expand a cell frame into a row-major grid of resolved cell paint. */
export function paintedGrid(frame: CellFrame): readonly (readonly PaintedCell[])[] {
  const styles = new Map(frame.styles.map((style) => [style.id, style]));
  const spans = new Map(frame.spans.map((span) => [span.id, span]));
  const grid: PaintedCell[][] = [];
  for (let row = 0; row < frame.rows; row += 1) {
    const cells: PaintedCell[] = [];
    for (let column = 0; column < frame.columns; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell === undefined)
        throw new Error(`missing frame cell ${String(row)},${String(column)}`);
      if (cell.kind === "empty") {
        cells.push(paint(" ", styles.get(cell.styleId)));
      } else if (cell.kind === "head") {
        const span = spans.get(cell.spanId);
        cells.push(paint(span?.text ?? " ", styles.get(span?.styleId ?? "")));
      } else {
        const span = spans.get(cell.spanId);
        cells.push(paint("", styles.get(span?.styleId ?? "")));
      }
    }
    grid.push(cells);
  }
  return grid;
}

function paint(text: string, style: CellFrame["styles"][number] | undefined): PaintedCell {
  return {
    text,
    foreground: style?.foreground ?? "default",
    background: style?.background ?? "default",
    attributes: style?.attributes ?? [],
  };
}

/** The painted cells of the first row containing `text`, starting at the text itself. */
export function paintOfText(
  grid: readonly (readonly PaintedCell[])[],
  text: string,
): readonly PaintedCell[] {
  for (const row of grid) {
    const line = row.map((cell) => cell.text).join("");
    const column = line.indexOf(text);
    if (column >= 0) return row.slice(column, column + text.length);
  }
  throw new Error(`text ${JSON.stringify(text)} is not painted`);
}

/** Distinct backgrounds of a painted cell run, in first-seen order. */
export function backgroundsOf(cells: readonly PaintedCell[]): readonly string[] {
  return [...new Set(cells.map((cell) => cell.background))];
}

/** Distinct foregrounds of the non-blank cells of a run. */
export function foregroundsOf(cells: readonly PaintedCell[]): readonly string[] {
  return [
    ...new Set(cells.filter((cell) => cell.text.trim() !== "").map((cell) => cell.foreground)),
  ];
}

/** Every distinct background in the grid. */
export function gridBackgrounds(grid: readonly (readonly PaintedCell[])[]): readonly string[] {
  return [...new Set(grid.flatMap((row) => row.map((cell) => cell.background)))];
}

/** A compact text dump: glyph rows, then a background-initial row per grid row. */
export function describeGrid(grid: readonly (readonly PaintedCell[])[]): string {
  return grid
    .map(
      (row) =>
        `${row.map((cell) => (cell.text === "" ? "" : cell.text)).join("")}|${row.map((cell) => cell.background.slice(0, 1)).join("")}`,
    )
    .join("\n");
}

/** A recipe with no paint or layout: the explicit "unstyled" replacement target. */
export const BARE_RECIPE = Object.freeze({ base: {} });

/** The first-party UI theme, plus the bare recipe and any replaced global recipes. */
export function pilotTheme(recipes: StyleTheme["recipes"] = {}): StyleTheme {
  const base = withUIThemeGlyphs(DEFAULT_THEME);
  return { ...base, recipes: { ...base.recipes, bare: BARE_RECIPE, ...recipes } };
}

export interface PilotRender extends NativeRendered {
  readonly grid: readonly (readonly PaintedCell[])[];
}

/**
 * Render `element` below a one-row focus sink so the element under test is not
 * the initially focused node; focus-state cases focus it explicitly.
 */
export function renderPilot(
  element: UIElement,
  options: { readonly theme?: StyleTheme; readonly columns?: number; readonly rows?: number } = {},
): PilotRender {
  const sink = Button({
    label: "sink",
    style: { recipe: "bare" },
    children: Text({ text: "." }),
  });
  const rendered = requireRender(
    renderNative(View({ style: { layout: { direction: "column" } }, children: [sink, element] }), {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: options.columns ?? 26, rows: options.rows ?? 12 },
      theme: options.theme ?? pilotTheme(),
    }),
  );
  return { ...rendered, grid: paintedGrid(rendered.cellFrame) };
}

/** The background token a bare `View` paints with the pilot theme (the expected resolved value). */
export function backgroundOfToken(token: string): string {
  const rendered = renderPilot(
    View({
      className: `bg-${token}`,
      style: {
        layout: { width: { kind: "cells", value: 4 }, height: { kind: "cells", value: 3 } },
      },
    }),
    { columns: 6, rows: 6 },
  );
  const cell = rendered.grid[2]?.[2];
  if (cell === undefined) throw new Error("reference cell is missing");
  return cell.background;
}

/** Explicit root geometry so every family has a root-only region to probe. */
export const PROBE_LAYOUT = Object.freeze({
  width: { kind: "cells", value: 20 },
  height: { kind: "cells", value: 6 },
} as const);

/** Render `element` with focus on the first scene node that has `role` (and `name`, when given). */
export function renderFocused(
  element: UIElement,
  target: { readonly role: string; readonly name?: string },
  options: { readonly theme?: StyleTheme; readonly columns?: number; readonly rows?: number } = {},
): PilotRender {
  const sink = Button({
    label: "sink",
    style: { recipe: "bare" },
    children: Text({ text: "." }),
  });
  const tree = View({ style: { layout: { direction: "column" } }, children: [sink, element] });
  const renderOptions = {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: options.columns ?? 26, rows: options.rows ?? 12 },
    theme: options.theme ?? pilotTheme(),
  };
  const baseline = requireRender(renderNative(tree, renderOptions));
  const node = baseline.scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === target.role &&
      (target.name === undefined || candidate.semantics.name === target.name),
  );
  if (node === undefined) throw new Error(`no ${target.role} node to focus`);
  const focused = requireRender(
    renderNative(tree, {
      ...renderOptions,
      revision: 2n,
      focusedNodeId: BigInt(node.id),
      styleState: createStyleStateSnapshot({
        interaction: baseline.interaction,
        focusedNodeId: BigInt(node.id),
      }),
    }),
  );
  return { ...focused, grid: paintedGrid(focused.cellFrame) };
}

/** The foreground a bare `Text` paints for a token (the expected resolved value). */
export function foregroundOfToken(token: string): string {
  const rendered = renderPilot(Text({ text: "x", className: `fg-${token}` }), {
    columns: 6,
    rows: 3,
  });
  const cell = rendered.grid.flat().find((candidate) => candidate.text === "x");
  if (cell === undefined) throw new Error("reference glyph is missing");
  return cell.foreground;
}
