import { describe, expect, it } from "vitest";

import { nativeFrameSnapshot } from "../src/native-frame.ts";

const ARTIFACT_PATH = "native-fixture.node";

describe("native frame validation", () => {
  it("accepts a complete span and cell bijection", () => {
    const snapshot = nativeFrameSnapshot(validFrame(), ARTIFACT_PATH);

    expect(snapshot).toMatchObject({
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

  it("rejects cells that do not match span boundaries or empty positions", () => {
    const mutations: readonly ((value: Record<string, unknown>) => void)[] = [
      (value) => {
        cells(value)[0].kind = "continuation";
        cells(value)[0].head_offset = 1;
      },
      (value) => {
        cells(value)[2] = { kind: "continuation", span_id: "1", head_offset: 1 };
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
        /native frame cell .* (does not match its span boundary|claims an unused span position)/,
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
});

function validFrame(): Record<string, unknown> {
  return {
    frame_hash: "9",
    columns: 3,
    rows: 1,
    spans: [{ id: "1", row: 0, column: 0, width: 2, text: "ab", style_id: "0" }],
    cells: [
      { kind: "head", span_id: "1", head_offset: null },
      { kind: "continuation", span_id: "1", head_offset: 1 },
      { kind: "empty", span_id: null, head_offset: null },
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
