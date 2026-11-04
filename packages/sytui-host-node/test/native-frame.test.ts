import { describe, expect, it } from "vitest";

import { nativeFrameSnapshot } from "../src/native-frame.ts";

const ARTIFACT_PATH = "native-fixture.node";

describe("native frame validation", () => {
  it("accepts a complete span and cell bijection", () => {
    const snapshot = nativeFrameSnapshot(validFrame(), ARTIFACT_PATH);

    expect(snapshot).toMatchObject({
      unicodeProfile: "sytui-unicode-17-narrow-v1",
      columns: 3,
      rows: 1,
      spans: [{ id: "1", column: 0, row: 0, width: 2, text: "ab" }],
      cells: [
        { kind: "head", spanId: "1", headOffset: null },
        { kind: "continuation", spanId: "1", headOffset: 1 },
        { kind: "empty", spanId: null, headOffset: null },
      ],
    });
  });

  it("validates ambiguous glyph widths against the producing profile", () => {
    const narrow = validFrame();
    spans(narrow)[0] = { ...spans(narrow)[0], width: 1, text: "·" };
    cells(narrow)[1] = { kind: "empty", span_id: null, head_offset: null, style_id: "0" };
    expect(nativeFrameSnapshot(narrow, ARTIFACT_PATH)?.spans[0].width).toBe(1);

    const wide = validFrame();
    wide.unicode_profile = "sytui-unicode-17-cjk-wide-v1";
    spans(wide)[0].text = "·";
    spans(wide)[0].width = 1;
    expect(() => nativeFrameSnapshot(wide, ARTIFACT_PATH)).toThrow(/grapheme-width/);
    spans(wide)[0].width = 2;
    expect(nativeFrameSnapshot(wide, ARTIFACT_PATH)?.spans[0].width).toBe(2);
  });

  it("keeps checking width and budgets for span text it has already measured", () => {
    for (let round = 0; round < 2; round += 1) {
      expect(nativeFrameSnapshot(validFrame(), ARTIFACT_PATH)?.spans[0].width).toBe(2);

      const wrongWidth = validFrame();
      spans(wrongWidth)[0].width = 1;
      cells(wrongWidth)[1] = { kind: "empty", span_id: null, head_offset: null, style_id: "0" };
      expect(() => nativeFrameSnapshot(wrongWidth, ARTIFACT_PATH)).toThrow(/grapheme-width/);
    }

    const narrow = validFrame();
    spans(narrow)[0] = { ...spans(narrow)[0], width: 1, text: "界" };
    expect(() => nativeFrameSnapshot(narrow, ARTIFACT_PATH)).toThrow(/grapheme-width/);
  });

  it("rejects malformed UTF-16 span text on every presentation", () => {
    for (let round = 0; round < 2; round += 1) {
      const lone = validFrame();
      spans(lone)[0].text = "a\ud800";
      expect(() => nativeFrameSnapshot(lone, ARTIFACT_PATH)).toThrow(/malformed UTF-16/);
    }
  });

  it("rejects missing, unknown, and conflicting frame profiles", () => {
    const missing = validFrame();
    delete missing.unicode_profile;
    expect(() => nativeFrameSnapshot(missing, ARTIFACT_PATH)).toThrow(/profile/);

    const unknown = validFrame();
    unknown.unicode_profile = "sytui-unicode-18-narrow-v1";
    expect(() => nativeFrameSnapshot(unknown, ARTIFACT_PATH)).toThrow(/profile/);

    const conflicting = validFrame();
    conflicting.unicodeProfile = "sytui-unicode-17-cjk-wide-v1";
    expect(() => nativeFrameSnapshot(conflicting, ARTIFACT_PATH)).toThrow(/aliases disagree/);
  });

  it("enforces aggregate frame text and span budgets before publishing", () => {
    const value = validFrame();
    value.columns = 32_768;
    value.rows = 3;
    value.cells = Array.from({ length: 32_768 * 3 }, () => ({
      kind: "empty",
      span_id: null,
      head_offset: null,
      style_id: "0",
    }));
    value.spans = Array.from({ length: 65_537 }, (_, index) => ({
      id: String(index + 1),
      row: Math.floor(index / 32_768),
      column: index % 32_768,
      width: 1,
      text: "a",
      style_id: "0",
    }));
    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrow(/aggregate UTF-8/);
  });

  it("rejects cells that do not match span boundaries or empty positions", () => {
    const mutations: readonly ((value: Record<string, unknown>) => void)[] = [
      (value) => {
        cells(value)[0].kind = "continuation";
        cells(value)[0].head_offset = 1;
      },
      (value) => {
        cells(value)[2] = {
          kind: "continuation",
          span_id: "1",
          head_offset: 1,
          style_id: "0",
        };
      },
      (value) => (cells(value)[1].head_offset = 2),
      (value) => {
        spans(value)[0].width = 1;
      },
    ];

    for (const mutate of mutations) {
      const value = validFrame();
      mutate(value);
      expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
        /native frame (?:cell .* (?:does not match its span boundary|claims an unused span position)|span .* profile-aware grapheme-width)/,
      );
    }
  });

  it("rejects overlapping spans even when each cell is otherwise well-formed", () => {
    const value = validFrame();
    spans(value).push({ id: "2", row: 0, column: 1, width: 1, text: "c", style_id: "0" });

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
      "native frame span 2 overlaps another span",
    );
  });

  it("preserves paired bounded source offsets", () => {
    const value = validFrame();
    spans(value)[0] = {
      id: "1",
      row: 0,
      column: 0,
      width: 2,
      text: "ab",
      style_id: "0",
      source_start: 1,
      source_end: 3,
    };

    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans[0]).toMatchObject({
      sourceStart: 1,
      sourceEnd: 3,
    });
  });

  it("preserves the nonzero native source owner identity", () => {
    const value = validFrame();
    spans(value)[0].source_node = "42";

    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans[0].sourceNode).toBe("42");
  });

  it("preserves selectable and selected grapheme metadata across the cell bijection", () => {
    const value = validFrame();
    spans(value)[0].selectable = true;
    spans(value)[0].selected = true;
    spans(value)[0].renderer_selected = true;
    cells(value)[0].selectable = true;
    cells(value)[0].selected = true;
    cells(value)[0].renderer_selected = true;
    cells(value)[1].selectable = true;
    cells(value)[1].selected = true;
    cells(value)[1].renderer_selected = true;

    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans[0]).toMatchObject({
      selectable: true,
      selected: true,
      rendererSelected: true,
    });
    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.cells[1]).toMatchObject({
      selectable: true,
      selected: true,
      rendererSelected: true,
    });
  });

  it("rejects renderer selection without selectable and combined selected metadata", () => {
    const value = validFrame();
    spans(value)[0].renderer_selected = true;

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrow(
      "native frame span 0 selection metadata is invalid",
    );
  });

  it.each([
    { source_start: 1 },
    { source_start: 3, source_end: 1 },
    { source_start: 65_537, source_end: 65_538 },
  ])("rejects malformed source offsets %#", (offsets) => {
    const value = validFrame();
    Object.assign(spans(value)[0], offsets);

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
    );
  });

  it("rejects a zero native source owner identity", () => {
    const value = validFrame();
    spans(value)[0].source_node = "0";

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
      "native frame span 0 source node is out of range",
    );
  });
});

function validFrame(): Record<string, unknown> {
  return {
    frame_hash: "9",
    unicode_profile: "sytui-unicode-17-narrow-v1",
    columns: 3,
    rows: 1,
    spans: [{ id: "1", row: 0, column: 0, width: 2, text: "ab", style_id: "0" }],
    cells: [
      { kind: "head", span_id: "1", head_offset: null, style_id: "0" },
      { kind: "continuation", span_id: "1", head_offset: 1, style_id: "0" },
      { kind: "empty", span_id: null, head_offset: null, style_id: "0" },
    ],
    cursor: null,
  };
}

function spans(value: Record<string, unknown>): Record<string, unknown>[] {
  return records(value.spans, "spans");
}

function cells(value: Record<string, unknown>): Record<string, unknown>[] {
  return records(value.cells, "cells");
}

function records(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`fixture ${label} are not an array`);
  const entries: unknown[] = value;
  if (!isRecordArray(entries)) throw new Error(`fixture ${label} entry is not an object`);
  return entries;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRecordArray(value: readonly unknown[]): value is Record<string, unknown>[] {
  return value.every(isRecord);
}
