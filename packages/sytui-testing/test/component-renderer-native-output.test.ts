import { describe, expect, it } from "vitest";
import { createViewportElement, Overlay, Portal, Text, View } from "@sytui/jsx";
import type { NativeFrameSnapshot, NativeAnsiSpan } from "@sytui/host-node";

import { testRender } from "../src/component-renderer.ts";

describe("component renderer native overlay output", () => {
  it("replays the initial two-phase output into the terminal model", () => {
    const renderer = testRender(overlayScene("natural base", "initial overlay"), {
      viewport: { columns: 80, rows: 4 },
    });
    try {
      const nativeFrame = requiredNativeFrame(renderer.native.applied.nativeFrame);
      const model = new TerminalModel(nativeFrame.columns, nativeFrame.rows);
      model.replay(renderer.native.output, requiredAnsiSpans(renderer.native.applied.ansiSpans));

      expect(model.rows()).toEqual(frameRows(nativeFrame));
      expect(nativeOutputText(renderer.native.output)).toContain("natural base");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("replays rerender output from the previously returned terminal state", () => {
    const renderer = testRender(overlayScene("natural base", "initial overlay"), {
      viewport: { columns: 80, rows: 4 },
    });
    try {
      const initialFrame = requiredNativeFrame(renderer.native.applied.nativeFrame);
      const model = new TerminalModel(initialFrame.columns, initialFrame.rows);
      model.replay(renderer.native.output, requiredAnsiSpans(renderer.native.applied.ansiSpans));

      const rerendered = renderer.rerender(overlayScene("natural next", "updated overlay"));
      expect(rerendered.ok).toBe(true);
      const finalFrame = requiredNativeFrame(renderer.native.applied.nativeFrame);
      model.replay(renderer.native.output, requiredAnsiSpans(renderer.native.applied.ansiSpans));

      expect(model.rows()).toEqual(frameRows(finalFrame));
      expect(nativeOutputText(renderer.native.output)).toContain("natural next");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

function overlayScene(baseText: string, overlayText: string) {
  return createViewportElement(
    () =>
      View({
        style: {
          layout: {
            height: { kind: "cells", value: 4 },
            width: { kind: "cells", value: 60 },
          },
        },
        children: [
          Text({
            text: baseText,
            style: {
              layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 14 } },
            },
          }),
          Portal({
            target: "main",
            style: {
              layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 14 } },
            },
            children: Text({
              text: "portal content",
              style: {
                layout: {
                  height: { kind: "cells", value: 1 },
                  width: { kind: "cells", value: 14 },
                },
              },
            }),
          }),
          Overlay({
            layer: "modal",
            style: {
              layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 15 } },
            },
            children: [
              View({
                stacking: "backdrop",
                style: {
                  layout: {
                    height: { kind: "cells", value: 0 },
                    width: { kind: "cells", value: 0 },
                    overflow: "clip",
                  },
                  interaction: { focusable: false, pointerEvents: "none" },
                },
              }),
              Text({
                text: overlayText,
                style: {
                  layout: {
                    height: { kind: "cells", value: 1 },
                    width: { kind: "cells", value: 15 },
                  },
                },
              }),
            ],
          }),
        ],
      }),
    undefined,
    undefined,
    Text({ text: "fallback" }),
  );
}

function requiredNativeFrame(frame: NativeFrameSnapshot | undefined): NativeFrameSnapshot {
  if (frame === undefined) throw new Error("native overlay test frame is missing");
  return frame;
}

function requiredAnsiSpans(
  spans: readonly NativeAnsiSpan[] | undefined,
): readonly NativeAnsiSpan[] {
  if (spans === undefined) throw new Error("native overlay test ANSI spans are missing");
  return spans;
}

function nativeOutputText(output: Uint8Array): string {
  const text = new TextDecoder().decode(output);
  let plain = "";
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      index = skipEscape(text, index + 1);
      continue;
    }
    const code = text.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) plain += text[index];
    index += 1;
  }
  return plain;
}

function skipEscape(text: string, index: number): number {
  if (text[index] !== "[") return Math.min(text.length, index + 1);
  let cursor = index + 1;
  while (cursor < text.length) {
    const code = text.charCodeAt(cursor);
    cursor += 1;
    if (code >= 0x40 && code <= 0x7e) return cursor;
  }
  return cursor;
}

function frameRows(frame: NativeFrameSnapshot): readonly string[] {
  const rows = Array.from({ length: frame.rows }, () => Array<string>(frame.columns).fill(" "));
  for (const span of frame.spans) {
    const characters = Array.from(span.text);
    for (let offset = 0; offset < span.width; offset += 1) {
      const row = rows[span.row];
      if (row !== undefined) row[span.column + offset] = characters[offset] ?? " ";
    }
  }
  return rows.map((row) => row.join(""));
}

class TerminalModel {
  readonly #columns: number;
  readonly #rows: string[][];

  constructor(columns: number, rows: number) {
    this.#columns = columns;
    this.#rows = Array.from({ length: rows }, () => Array<string>(columns).fill(" "));
  }

  replay(output: Uint8Array, spans: readonly NativeAnsiSpan[]): void {
    const decoder = new TextDecoder();
    for (const span of spans) {
      if (span.start < 0 || span.end > output.byteLength || span.start >= span.end) {
        throw new Error("native overlay test ANSI span is outside output");
      }
      const row = this.#rows[span.row];
      if (row === undefined || span.column + span.width > this.#columns) {
        throw new Error("native overlay test ANSI span is outside terminal");
      }
      const characters = Array.from(decoder.decode(output.subarray(span.start, span.end)));
      for (let offset = 0; offset < span.width; offset += 1) {
        row[span.column + offset] = characters[offset] ?? " ";
      }
    }
  }

  rows(): readonly string[] {
    return this.#rows.map((row) => row.join(""));
  }
}
