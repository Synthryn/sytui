import { describe, expect, it } from "vitest";
import { TEXT_WRAP_MAX_WINDOW_ROWS, type TextWrapProvider } from "../../src/jsx/index.ts";

import { loadNativeTextWrap } from "../../src/host/index.ts";
import { NativeLoaderError } from "../../src/host/native-loader-error.ts";
import { nativeTextWrapProvider } from "../../src/host/native-text-wrap.ts";

type Exports = Parameters<typeof nativeTextWrapProvider>[0];

/** A shim over scripted native exports, to prove what the shim admits and refuses. */
function shim(wrapWindow: Exports["wrapWindow"], wrapRowCount?: Exports["wrapRowCount"]) {
  const calls: unknown[] = [];
  const provider = nativeTextWrapProvider(
    {
      wrapWindow: (...args) => {
        calls.push(args[0]);
        return wrapWindow(...args);
      },
      wrapRowCount: wrapRowCount ?? (() => 0),
    },
    "/test/artifact",
  );
  return { provider, calls };
}

const goodRow = {
  text: "ab",
  sourceStart: 0,
  sourceEnd: 2,
  sourceStartUtf16: 0,
  sourceEndUtf16: 2,
  width: 2,
  hardBreak: false,
  overflow: false,
};

describe("native text wrap shim", () => {
  it("refuses requests before any string crosses the boundary", () => {
    const { provider, calls } = shim(() => ({ totalRows: 0, firstRow: 0, rows: [] }));
    const base = { text: "ab", columns: 4, firstRow: 0, rowLimit: 2 };
    expect(() => provider.window({ ...base, text: "a\ud800b" })).toThrow(TypeError);
    // 16385 four-byte scalars: 32770 UTF-16 units but 65540 UTF-8 bytes.
    expect(() => provider.window({ ...base, text: "😀".repeat(16_385) })).toThrow(RangeError);
    expect(() => provider.window({ ...base, columns: 0 })).toThrow(RangeError);
    expect(() => provider.window({ ...base, columns: 32_769 })).toThrow(RangeError);
    expect(() => provider.window({ ...base, initialColumn: 5 })).toThrow(RangeError);
    expect(() => provider.window({ ...base, rowLimit: 0 })).toThrow(RangeError);
    expect(() => provider.window({ ...base, rowLimit: TEXT_WRAP_MAX_WINDOW_ROWS + 1 })).toThrow(
      RangeError,
    );
    expect(() => provider.window({ ...base, firstRow: -1 })).toThrow(RangeError);
    expect(() => provider.rowCount({ text: "ab", columns: 1.5 })).toThrow(RangeError);
    expect(calls).toEqual([]);
  });

  it("admits a text of exactly the native byte limit", () => {
    const { provider, calls } = shim(() => ({ totalRows: 0, firstRow: 0, rows: [] }));
    provider.window({ text: "a".repeat(65_536), columns: 80, firstRow: 0, rowLimit: 1 });
    expect(calls).toHaveLength(1);
  });

  it("maps native camelCase rows onto the provider contract", () => {
    const { provider } = shim(() => ({
      totalRows: 1,
      firstRow: 0,
      rows: [{ ...goodRow, sourceStart: 0, sourceEnd: 3, sourceStartUtf16: 0, sourceEndUtf16: 2 }],
    }));
    const window = provider.window({ text: "a😀", columns: 8, firstRow: 0, rowLimit: 4 });
    expect(window.rows).toEqual([
      {
        text: "ab",
        sourceStart: 0,
        sourceEnd: 2,
        sourceByteStart: 0,
        sourceByteEnd: 3,
        width: 2,
        hardBreak: false,
        overflow: false,
      },
    ]);
  });

  it.each([
    ["a row count that disagrees with the totals", { totalRows: 5, firstRow: 0, rows: [] }],
    ["a stale first row", { totalRows: 1, firstRow: 3, rows: [goodRow] }],
    ["a non-array rows field", { totalRows: 1, firstRow: 0, rows: "ab" }],
    [
      "a source range past the requested text",
      {
        totalRows: 1,
        firstRow: 0,
        rows: [{ ...goodRow, sourceEndUtf16: 9, sourceEnd: 9 }],
      },
    ],
    ["a negative width", { totalRows: 1, firstRow: 0, rows: [{ ...goodRow, width: -1 }] }],
    ["a missing flag", { totalRows: 1, firstRow: 0, rows: [{ ...goodRow, overflow: undefined }] }],
    [
      "overlapping rows",
      {
        totalRows: 2,
        firstRow: 0,
        rows: [goodRow, { ...goodRow, sourceStart: 1, sourceStartUtf16: 1 }],
      },
    ],
  ])("fails closed on %s", (_label, output) => {
    const { provider } = shim(() => output);
    expect(() => provider.window({ text: "abcd", columns: 2, firstRow: 0, rowLimit: 2 })).toThrow(
      NativeLoaderError,
    );
  });

  it("fails closed on a malformed row count", () => {
    const { provider } = shim(
      () => undefined,
      () => -3,
    );
    expect(() => provider.rowCount({ text: "ab", columns: 2 })).toThrow(NativeLoaderError);
  });
});

/** One transcript record of 64000 bytes, within the native 65536-byte admission limit. */
const record = (index: number): string =>
  `record ${String(index)}: ${"the quick brown fox jumps over the lazy dog ".repeat(1_500)}`.slice(
    0,
    64_000,
  );

describe("Rust wrap window through the loaded native artifact", () => {
  const native = loadNativeTextWrap();
  if (native === undefined) throw new Error("the native artifact must export text wrapping");
  const wrap: TextWrapProvider = native;

  it("returns Rust word-first rows with UTF-8 and UTF-16 source ranges", () => {
    // "ab" fills 2 of 3 columns, so 😀 (2 cells, 2 UTF-16 units, 4 bytes) opens the next row.
    const window = wrap.window({ text: "ab😀 bb\r\ncc", columns: 3, firstRow: 1, rowLimit: 8 });
    expect(window.totalRows).toBe(4);
    expect(window.firstRow).toBe(1);
    expect(
      window.rows.map((row) => [row.text, row.sourceStart, row.sourceEnd, row.hardBreak]),
    ).toEqual([
      ["😀 ", 2, 5, false],
      ["bb", 5, 7, true],
      ["cc", 9, 11, false],
    ]);
    expect(window.rows.map((row) => [row.sourceByteStart, row.sourceByteEnd])).toEqual([
      [2, 7],
      [7, 9],
      [11, 13],
    ]);
  });

  it("agrees with its own row count and never splits a cluster", () => {
    const text = "e\u0301 👨‍👩‍👧 🇺🇸 x";
    const count = wrap.rowCount({ text, columns: 1 });
    const window = wrap.window({ text, columns: 1, firstRow: 0, rowLimit: 64 });
    expect(window.totalRows).toBe(count);
    expect(window.rows.map((row) => row.text).join("")).toBe(text);
    const family = window.rows.filter((row) => row.text.includes("👩"));
    expect(family).toHaveLength(1);
    expect(family[0]?.text).toContain("👨‍👩‍👧");
    expect(family[0]?.overflow).toBe(true);
    expect(window.rows.filter((row) => row.text.includes("🇺"))).toHaveLength(1);
  });

  it("refuses requests the native contract does not admit", () => {
    expect(() => wrap.rowCount({ text: "ab", columns: 0 })).toThrow(RangeError);
  });

  it("keeps JavaScript-held rows bounded to the window across a long transcript", () => {
    // 64 records of 64000 bytes each (4 MB), about 1100 wrapped rows apiece at 60 columns.
    const records = 64;
    const columns = 60;
    const visible = 30;
    const overscan = 30;

    // Cost of the unbounded alternative, measured on one record by paging every row.
    const sample = record(0);
    const sampleRows = wrap.rowCount({ text: sample, columns });
    const everyRow = [];
    for (let first = 0; first < sampleRows; first += TEXT_WRAP_MAX_WINDOW_ROWS) {
      everyRow.push(
        ...wrap.window({
          text: sample,
          columns,
          firstRow: first,
          rowLimit: TEXT_WRAP_MAX_WINDOW_ROWS,
        }).rows,
      );
    }
    expect(everyRow).toHaveLength(sampleRows);
    expect(sampleRows).toBeGreaterThan(1_000);
    const unboundedBytes = Buffer.byteLength(JSON.stringify(everyRow)) * records;

    let totalRows = 0;
    const held: unknown[] = [];
    for (let index = 0; index < records; index += 1) {
      const text = record(index);
      const rows = wrap.rowCount({ text, columns });
      totalRows += rows;
      const first = Math.max(0, Math.floor(rows / 2) - overscan);
      const window = wrap.window({
        text,
        columns,
        firstRow: first,
        rowLimit: visible + 2 * overscan,
      });
      expect(window.totalRows).toBe(rows);
      expect(window.rows).toHaveLength(visible + 2 * overscan);
      held.push(window);
    }
    expect(totalRows).toBeGreaterThan((64_000 / columns / 2) * records);
    const heldBytes = Buffer.byteLength(JSON.stringify(held));
    // Windows of 90 rows out of >1000 keep under a tenth of the unbounded cost.
    expect(heldBytes).toBeLessThan(unboundedBytes / 10);
  });
});
