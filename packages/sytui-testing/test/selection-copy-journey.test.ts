import { describe, expect, it } from "vitest";

import { TextSelectionController } from "@sytui/controllers";
import { createCellSurface } from "@sytui/core";
import type { UIElement } from "@sytui/jsx";
import type { NativeFrameSnapshot } from "@sytui/host-node";
import {
  CodeBlock,
  DataGrid,
  RichText,
  SecretInput,
  Table,
  TerminalSurface,
  type TerminalSurfaceFrame,
} from "@sytui/ui";

import { captureFrameText, renderComponent } from "../src/index.ts";

const UNICODE_PROFILE = "sytui-unicode-17-narrow-v1" as const;
const SOURCE = "alpha β界";
const SECRET = "do-not-copy";
const VIEWPORT = Object.freeze({ columns: 80, rows: 4 });

type JourneyFixture = Readonly<{
  readonly name: string;
  readonly render: () => UIElement;
}>;

const JOURNEY_FIXTURES: readonly JourneyFixture[] = [
  { name: "CodeBlock", render: () => CodeBlock({ code: SOURCE, columns: 80 }) },
  {
    name: "RichText",
    render: () => RichText({ runs: [{ text: SOURCE }], columns: 80 }),
  },
  {
    name: "TerminalSurface",
    render: () => TerminalSurface({ frame: terminalFrame(), columns: 80, rows: 1 }),
  },
  {
    name: "Table",
    render: () =>
      Table({
        columns: [{ id: "value", label: "value" }],
        rows: [{ id: "one", cells: [SOURCE] }],
        viewportColumns: 80,
        viewportRows: 3,
      }),
  },
  {
    name: "DataGrid",
    render: () =>
      DataGrid({
        columns: [{ id: "value", label: "value" }],
        rows: [{ id: "one", cells: [SOURCE] }],
        viewportColumns: 80,
      }),
  },
];

describe("public selection and copy journeys", () => {
  it("keeps the terminal fixture within the public CellSurface contract", () => {
    expect(() => validateTerminalFrame(terminalFrame())).not.toThrow();
  });

  it.each(JOURNEY_FIXTURES)(
    "$name keeps pointer and keyboard selection/copy exact across resize",
    async ({ render }) => {
      const renderer = renderComponent(render, {
        textSelection: new TextSelectionController(),
        viewport: VIEWPORT,
        actionPolicy: "allow-unmanaged",
      });
      try {
        const source = sourceRange(requiredNativeFrame(renderer.native.applied.nativeFrame));
        expect(source.end.column - source.start.column + 1).toBe(9);
        expect(renderer.textSelection.snapshot.frame?.unicodeProfile).toBe(UNICODE_PROFILE);
        expect(renderer.native.applied.nativeFrame?.unicodeProfile).toBe(UNICODE_PROFILE);
        expect(captureFrameText(renderer.frame)).toContain(SOURCE);

        await selectPointer(renderer, source);
        expect(renderer.textSelection.snapshot.selectedText).toBe(SOURCE);
        expect(renderer.textSelection.copy()).toBe(SOURCE);
        expect(
          requiredNativeFrame(renderer.native.applied.nativeFrame)
            .spans.filter((span) => span.rendererSelected)
            .map((span) => span.text)
            .join(""),
        ).toBe(SOURCE);
        const pointerSelection = renderer.textSelection.snapshot.selection;

        renderer.textSelection.clear();
        await selectKeyboard(renderer, source);
        expect(renderer.textSelection.snapshot.selectedText).toBe(SOURCE);
        expect(renderer.textSelection.copy()).toBe(SOURCE);
        await expect(renderer.user.keyboard("Control+C")).resolves.toMatchObject({
          ok: true,
          value: { handled: true },
        });
        expect(renderer.textSelection.snapshot.selection).toEqual(pointerSelection);

        await expect(renderer.user.resize({ columns: 40, rows: 4 })).resolves.toMatchObject({
          ok: true,
        });
        expect(renderer.frame.columns).toBe(40);
        const resized = sourceRange(requiredNativeFrame(renderer.native.applied.nativeFrame));
        expect(resized.end.column - resized.start.column + 1).toBe(9);
        expect(
          requiredNativeFrame(renderer.native.applied.nativeFrame)
            .spans.filter((span) => span.rendererSelected)
            .map((span) => span.text)
            .join(""),
        ).toBe(SOURCE);
        expect(renderer.textSelection.snapshot.frame?.unicodeProfile).toBe(UNICODE_PROFILE);
        expect(renderer.textSelection.copy()).toBe(SOURCE);
      } finally {
        expect(renderer.dispose().ok).toBe(true);
      }
    },
  );

  it("keeps copy consistent when a selected viewport shrinks in both dimensions", async () => {
    const surface = (): UIElement =>
      TerminalSurface({ frame: shrinkingTerminalFrame(), columns: 80, rows: 40 });
    const renderer = renderComponent(surface, {
      textSelection: new TextSelectionController(),
      viewport: { columns: 80, rows: 40 },
      actionPolicy: "allow-unmanaged",
    });
    try {
      renderer.textSelection.setSelection({
        anchor: { column: 50, row: 5 },
        extent: { column: 60, row: 6 },
      });
      expect(renderer.rerender(surface())).toMatchObject({ ok: true });
      expect(renderer.textSelection.copy().length).toBeGreaterThan(1);

      await expect(renderer.user.resize({ columns: 20, rows: 4 })).resolves.toMatchObject({
        ok: true,
      });

      expect(renderer.frame).toMatchObject({ columns: 20, rows: 4 });
      expect(renderer.textSelection.snapshot.selection).toEqual({
        anchor: { column: 19, row: 3 },
        extent: { column: 19, row: 3 },
      });
      expect(renderer.textSelection.snapshot.selectedText).toBe("x");
      expect(renderer.textSelection.copy()).toBe("x");
      expect(
        requiredNativeFrame(renderer.native.applied.nativeFrame)
          .spans.filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe("x");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("denies SecretInput plaintext to renderer selection and copy", async () => {
    const renderer = renderComponent(
      () => SecretInput({ id: "secret", label: "secret", value: SECRET, columns: 80 }),
      { viewport: VIEWPORT, actionPolicy: "allow-unmanaged" },
    );
    try {
      expect(renderer.frame.spans.map((span) => span.text).join("")).not.toContain(SECRET);
      expect(
        renderer.semantic.nodes
          .map((node) => node.semantics.value)
          .filter((value): value is string => value !== undefined)
          .join("\n"),
      ).not.toContain(SECRET);
      renderer.textSelection.activate();
      const visible = requiredMaskedSpan(renderer.frame);
      expect(
        requiredNativeFrame(renderer.native.applied.nativeFrame).spans.some(
          (span) => span.rendererSelected,
        ),
      ).toBe(false);

      const pressed = await renderer.user.pointer({
        action: "press",
        button: "primary",
        column: visible.startColumn,
        row: visible.row,
      });
      const released = await renderer.user.pointer({
        action: "release",
        button: "primary",
        column: visible.startColumn + visible.width - 1,
        row: visible.row,
      });
      expect(pressed).toMatchObject({
        ok: true,
        value: {
          command: null,
          event: { action: "press", button: "primary", type: "mouse" },
          handled: false,
          route: "pointer",
        },
      });
      expect(released).toMatchObject({
        ok: true,
        value: {
          command: {
            commandId: "input.focus",
            gesture: "activate",
            inputRoute: "pointer",
          },
          event: { action: "release", button: "primary", type: "mouse" },
          handled: true,
          route: "pointer",
        },
      });
      await expect(renderer.user.keyboard("Control+C")).resolves.toMatchObject({
        ok: true,
        value: {
          command: null,
          event: { key: "C", modifiers: ["ctrl"], type: "key" },
          handled: false,
          route: "keyboard",
        },
      });

      expect(renderer.textSelection.snapshot.hasSelection).toBe(false);
      expect(renderer.textSelection.copy()).toBe("");
      expect(renderer.textSelection.snapshot.selectedText).toBe("");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

async function selectPointer(
  renderer: ReturnType<typeof renderComponent>,
  source: Readonly<{ readonly start: Point; readonly end: Point }>,
): Promise<void> {
  const pressed = await renderer.user.pointer({
    ...source.start,
    action: "press",
    button: "primary",
  });
  expect(pressed).toMatchObject({
    ok: true,
    value: {
      event: { action: "press", button: "primary", type: "mouse" },
      handled: true,
      route: "pointer",
    },
  });
  const moved = await renderer.user.pointer({
    ...source.end,
    action: "move",
    button: "primary",
  });
  expect(moved).toMatchObject({
    ok: true,
    value: {
      event: { action: "move", button: "primary", type: "mouse" },
      handled: true,
      route: "pointer",
    },
  });
  const released = await renderer.user.pointer({
    ...source.end,
    action: "release",
    button: "primary",
  });
  expect(released).toMatchObject({
    ok: true,
    value: {
      event: { action: "release", button: "primary", type: "mouse" },
      handled: true,
      route: "pointer",
    },
  });
}

async function selectKeyboard(
  renderer: ReturnType<typeof renderComponent>,
  source: Readonly<{ readonly start: Point; readonly end: Point }>,
): Promise<void> {
  const pressed = await renderer.user.pointer({
    ...source.start,
    action: "press",
    button: "primary",
  });
  expect(pressed).toMatchObject({
    ok: true,
    value: {
      event: { action: "press", button: "primary", type: "mouse" },
      handled: true,
      route: "pointer",
    },
  });
  const released = await renderer.user.pointer({
    ...source.start,
    action: "release",
    button: "primary",
  });
  expect(released).toMatchObject({
    ok: true,
    value: {
      event: { action: "release", button: "primary", type: "mouse" },
      handled: true,
      route: "pointer",
    },
  });
  const steps = source.end.column - source.start.column;
  for (let index = 0; index < steps; index += 1) {
    await expect(
      renderer.user.keyboard({ key: "ArrowRight", modifiers: ["shift"] }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        command: null,
        event: { key: "ArrowRight", modifiers: ["shift"], type: "key" },
        handled: index < steps - 1,
        route: "keyboard",
      },
    });
  }
}

interface Point {
  readonly column: number;
  readonly row: number;
}

function sourceRange(frame: NativeFrameSnapshot): Readonly<{
  readonly start: Point;
  readonly end: Point;
}> {
  const rows = new Map<number, NativeFrameSnapshot["spans"][number][]>();
  for (const span of frame.spans) {
    if (span.text.length === 0) continue;
    const row = rows.get(span.row) ?? [];
    row.push(span);
    rows.set(span.row, row);
  }
  const sourceSpans = [...rows.values()]
    .map((row) => row.toSorted((left, right) => left.column - right.column))
    .find((row) => row.map((span) => span.text).join("") === SOURCE);
  const start = sourceSpans?.[0];
  const end = sourceSpans?.at(-1);
  if (start === undefined || end === undefined) {
    throw new Error(`selection source ${JSON.stringify(SOURCE)} is not a contiguous frame row`);
  }
  return Object.freeze({
    start: Object.freeze({ column: start.column, row: start.row }),
    end: Object.freeze({ column: end.column + end.width - 1, row: end.row }),
  });
}

function requiredNativeFrame(frame: NativeFrameSnapshot | undefined): NativeFrameSnapshot {
  if (frame === undefined) throw new Error("component renderer did not publish a native frame");
  return frame;
}

function requiredMaskedSpan(
  frame: ReturnType<typeof renderComponent>["frame"],
): ReturnType<typeof renderComponent>["frame"]["spans"][number] {
  const span = frame.spans.find((candidate) => candidate.text.includes("*"));
  if (span === undefined) throw new Error("SecretInput has no visible mask span");
  return span;
}

function terminalFrame(): TerminalSurfaceFrame {
  const spans = [
    { text: "alpha", width: 5 },
    { text: " ", width: 1 },
    { text: "β", width: 1 },
    { text: "界", width: 2 },
  ];
  let column = 0;
  const sourceSpans = spans.map(({ text, width }, index) => {
    const span = {
      id: String(index + 10),
      linkId: null,
      row: 0,
      semanticOwner: "2",
      sourceEnd: null,
      sourceStart: null,
      startColumn: column,
      styleId: "0",
      text,
      width,
      hitOwner: null,
    };
    column += width;
    return span;
  });
  return {
    cells: sourceSpans.flatMap((span) =>
      Array.from({ length: span.width }, (_, offset) =>
        offset === 0
          ? { kind: "head" as const, spanId: span.id }
          : { kind: "continuation" as const, spanId: span.id, headOffset: offset },
      ),
    ),
    columns: column,
    cursor: null,
    frameHash: "0".repeat(64),
    frameId: "1",
    links: [],
    rows: 1,
    sceneRevision: "1",
    spans: sourceSpans,
    spec: { contractId: "CellFrame", revision: "0.3" },
    styles: [{ attributes: [], background: "default", foreground: "default", id: "0" }],
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
  };
}

function shrinkingTerminalFrame(): TerminalSurfaceFrame {
  const columns = 80;
  const rows = 40;
  const text = "x".repeat(columns);
  const spans = Array.from({ length: rows }, (_, row) => ({
    id: String(row + 10),
    linkId: null,
    row,
    semanticOwner: "2",
    sourceEnd: null,
    sourceStart: null,
    startColumn: 0,
    styleId: "0",
    text,
    width: columns,
    hitOwner: null,
  }));
  return {
    cells: spans.flatMap((span) =>
      Array.from({ length: columns }, (_, offset) =>
        offset === 0
          ? { kind: "head" as const, spanId: span.id }
          : { kind: "continuation" as const, spanId: span.id, headOffset: offset },
      ),
    ),
    columns,
    cursor: null,
    frameHash: "0".repeat(64),
    frameId: "1",
    links: [],
    rows,
    sceneRevision: "1",
    spans,
    spec: { contractId: "CellFrame", revision: "0.3" },
    styles: [{ attributes: [], background: "default", foreground: "default", id: "0" }],
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
  };
}

function validateTerminalFrame(frame: TerminalSurfaceFrame): void {
  const result = createCellSurface({
    alt: "terminal",
    frame,
    protocol: "sytui.child-vt/0.1",
  });
  if (!result.ok) throw new Error(result.error.code);
  const disposed = result.value.dispose();
  if (!disposed.ok) throw new Error(disposed.error.code);
}
