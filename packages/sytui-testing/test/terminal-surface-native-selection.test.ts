import { TextSelectionController } from "@sytui/controllers";
import { describe, expect, it } from "vitest";

import { TerminalSurface, type TerminalSurfaceFrame, type TerminalSurfaceProps } from "@sytui/ui";

import { ComponentTestRendererException, captureFrameText, renderComponent } from "../src/index.ts";

const SOURCE = "alpha β界";
const PROFILE = "sytui-unicode-17-narrow-v1" as const;

describe("TerminalSurface renderer-owned admission", () => {
  it("admits valid frames and keeps native source selection exact", async () => {
    const renderer = renderComponent(
      () => TerminalSurface({ frame: terminalFrame(), columns: 80, rows: 1, profile: PROFILE }),
      {
        actionPolicy: "allow-unmanaged",
        textSelection: new TextSelectionController(),
        viewport: { columns: 80, rows: 4 },
      },
    );
    try {
      expect(captureFrameText(renderer.frame)).toContain(SOURCE);
      const frame = requiredNativeFrame(renderer.native.applied.nativeFrame);
      const sourceSpans = frame.spans.filter((span) => span.text.length > 0);
      expect(sourceSpans.map((span) => span.text).join("")).toBe(SOURCE);
      expect(sourceSpans.every((span) => span.selectable === true)).toBe(true);
      expect(sourceSpans.every(hasSourceRange)).toBe(true);

      const [first, last] = requiredSpanPair(sourceSpans);
      await renderer.user.pointer({
        action: "press",
        button: "primary",
        column: first.column,
        row: first.row,
      });
      expect(renderer.textSelection.snapshot.dragging, "after press").toBe(true);
      await renderer.user.pointer({
        action: "move",
        button: "primary",
        column: last.column + last.width - 1,
        row: last.row,
      });
      expect(renderer.textSelection.snapshot.dragging, "after move").toBe(true);
      await renderer.user.pointer({
        action: "release",
        button: "primary",
        column: last.column + last.width - 1,
        row: last.row,
      });

      expect(renderer.textSelection.copy()).toBe(SOURCE);
      expect(
        requiredNativeFrame(renderer.native.applied.nativeFrame)
          .spans.filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe(SOURCE);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("rejects app admission when renderer authority is present", () => {
    let calls = 0;
    const conflictingAdmission: NonNullable<
      TerminalSurfaceProps["nativeAdmission"]
    > = (): never => {
      calls += 1;
      throw new Error("app admission must not run");
    };
    expect(() =>
      renderComponent(
        () =>
          TerminalSurface({
            frame: terminalFrame(),
            columns: 80,
            rows: 1,
            nativeAdmission: conflictingAdmission,
          }),
        { actionPolicy: "allow-unmanaged", viewport: { columns: 80, rows: 4 } },
      ),
    ).toThrow(ComponentTestRendererException);
    expect(calls).toBe(0);
  });

  it("fails closed for invalid frame cells", () => {
    const invalid = { ...terminalFrame(), cells: [] };
    expect(() =>
      renderComponent(() => TerminalSurface({ frame: invalid, columns: 80, rows: 1 }), {
        actionPolicy: "allow-unmanaged",
        viewport: { columns: 80, rows: 4 },
      }),
    ).toThrow(ComponentTestRendererException);
  });

  it("rejects a surface profile that differs from renderer authority", () => {
    const renderer = renderComponent(
      () =>
        TerminalSurface({
          frame: terminalFrame(),
          columns: 80,
          rows: 1,
          profile: "sytui-unicode-17-cjk-wide-v1",
        }),
      {
        actionPolicy: "allow-unmanaged",
        unicodeProfile: PROFILE,
        viewport: { columns: 80, rows: 4 },
      },
    );
    try {
      expect(captureFrameText(renderer.frame)).toContain("terminal");
      expect(captureFrameText(renderer.frame)).not.toContain(SOURCE);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function requiredNativeFrame(
  frame: ReturnType<typeof renderComponent>["native"]["applied"]["nativeFrame"],
) {
  if (frame === undefined) throw new Error("component renderer did not publish a native frame");
  return frame;
}

function hasSourceRange(span: {
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}): boolean {
  return span.sourceStart !== null && span.sourceEnd !== null;
}

function requiredSpanPair<Span>(spans: readonly Span[]): readonly [Span, Span] {
  const first = spans[0];
  const last = spans.at(-1);
  if (first === undefined || last === undefined) throw new Error("source spans are missing");
  return [first, last];
}

function terminalFrame(): TerminalSurfaceFrame {
  const entries = [
    { text: "alpha", width: 5 },
    { text: " ", width: 1 },
    { text: "β", width: 1 },
    { text: "界", width: 2 },
  ];
  let column = 0;
  const spans = entries.map(({ text, width }, index) => {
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
    cells: spans.flatMap((span) =>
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
    spans,
    spec: { contractId: "CellFrame", revision: "0.4" },
    styles: [{ attributes: [], background: "default", foreground: "default", id: "0" }],
    themeProfileHash: "0".repeat(64),
    unicodeProfileHash: "0".repeat(64),
  };
}
