import { TextSelectionController } from "@sytui/controllers";
import { createCellSurface } from "@sytui/core";
import type { NativeFrameSnapshot } from "@sytui/host-node";
import { describe, expect, it } from "vitest";

import { TerminalSurface, TerminalSurfaceController, type TerminalSurfaceFrame } from "@sytui/ui";
import {
  captureFrameText,
  createCellSurfaceNativeAdmission,
  renderComponent,
} from "../src/index.ts";

const PROFILE = "sytui-unicode-17-narrow-v1" as const;
const SOURCE = "alpha β界";

describe("TerminalSurface public native admission", () => {
  it("admits a CellSurface through the public controller seam for exact selection and copy", async () => {
    const surfaceResult = createCellSurface({
      alt: "terminal",
      frame: terminalFrame(),
      protocol: "sytui.child-vt/0.1",
    });
    const controller = new TerminalSurfaceController({
      nativeAdmission: createCellSurfaceNativeAdmission(),
      surface: requiredSurface(surfaceResult),
    });
    const renderer = renderComponent(
      () => TerminalSurface({ controller, columns: 80, rows: 1, profile: PROFILE }),
      {
        actionPolicy: "allow-unmanaged",
        textSelection: new TextSelectionController(),
        viewport: { columns: 80, rows: 4 },
      },
    );
    try {
      expect(captureFrameText(renderer.frame)).toContain(SOURCE);
      const range = sourceRange(requiredNativeFrame(renderer.native.applied.nativeFrame));

      await expect(
        renderer.user.pointer({ ...range.start, action: "press", button: "primary" }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });
      await expect(
        renderer.user.pointer({ ...range.end, action: "move", button: "primary" }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        renderer.user.pointer({ ...range.end, action: "release", button: "primary" }),
      ).resolves.toMatchObject({ ok: true, value: { handled: true } });

      expect(renderer.textSelection.snapshot.selectedText).toBe(SOURCE);
      expect(renderer.textSelection.copy()).toBe(SOURCE);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("fails closed for an invalid frame before native admission", () => {
    const invalid = { ...terminalFrame(), cells: [] };
    expect(
      () =>
        new TerminalSurfaceController({
          frame: invalid,
          nativeAdmission: createCellSurfaceNativeAdmission(),
        }),
    ).toThrow(/terminal surface frame is invalid/u);
  });

  it("uses the terminal fallback when no native admission is available", () => {
    const renderer = renderComponent(
      () => TerminalSurface({ frame: terminalFrame(), columns: 80, rows: 1 }),
      { actionPolicy: "allow-unmanaged", viewport: { columns: 80, rows: 4 } },
    );
    try {
      expect(captureFrameText(renderer.frame)).toContain("terminal");
      expect(captureFrameText(renderer.frame)).not.toContain(SOURCE);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function sourceRange(frame: NativeFrameSnapshot): Readonly<{
  readonly start: Readonly<{ readonly column: number; readonly row: number }>;
  readonly end: Readonly<{ readonly column: number; readonly row: number }>;
}> {
  const sourceSpans = [...frame.spans]
    .filter((span) => span.text.length > 0)
    .toSorted((left, right) => left.row - right.row || left.column - right.column);
  const contiguous = sourceSpans.find((_, index) => {
    const row = sourceSpans[index]?.row;
    const candidates = sourceSpans.filter((span) => span.row === row);
    return candidates.map((span) => span.text).join("") === SOURCE;
  });
  if (contiguous === undefined) throw new Error("native frame did not contain the source row");
  const row = sourceSpans.filter((span) => span.row === contiguous.row);
  const end = row.at(-1);
  if (end === undefined) throw new Error("native frame source row was empty");
  return {
    start: { column: contiguous.column, row: contiguous.row },
    end: { column: end.column + end.width - 1, row: end.row },
  };
}

function requiredNativeFrame(frame: NativeFrameSnapshot | undefined): NativeFrameSnapshot {
  if (frame === undefined) throw new Error("component renderer did not publish a native frame");
  return frame;
}

function requiredSurface(result: ReturnType<typeof createCellSurface>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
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
    spec: { contractId: "CellFrame", revision: "0.2" },
    styles: [{ attributes: [], background: "default", foreground: "default", id: "0" }],
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
  };
}
