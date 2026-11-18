import { describe, expect, it } from "vitest";
import {
  DocumentEditorController,
  DocumentSource,
  MAX_DOCUMENT_READ_CHUNK,
  MAX_DOCUMENT_WINDOW_LENGTH,
  type DocumentRange,
  type DocumentLineRange,
} from "../../src/controllers/index.ts";

interface VirtualLineScenario {
  readonly name: string;
  readonly lines: readonly string[];
  readonly mutate: (controller: DocumentEditorController) => unknown;
  readonly range: DocumentLineRange;
  readonly expected: readonly { readonly index: number; readonly text: string }[];
}

function virtualLineSource(lines: readonly string[]): DocumentSource {
  const text = lines.join("\n");
  return new DocumentSource({
    length: text.length,
    lineCount: lines.length,
    maxWindowLength: 2,
    read: (range) => " ".repeat(range.end - range.start),
    readLines: (range) => lines.slice(range.start, range.end),
    countNewlines: (range) => text.slice(range.start, range.end).split("\n").length - 1,
  });
}

function fixedLazyLine(index: number): string {
  return `line-${String(index).padStart(5, "0")}`;
}

const virtualLineScenarios: readonly VirtualLineScenario[] = [
  {
    name: "inserted line break",
    lines: ["ab", "c"],
    mutate: (controller) => controller.insert(1, "\n"),
    range: { start: 1, end: 3 },
    expected: [
      { index: 1, text: "b" },
      { index: 2, text: "c" },
    ],
  },
  {
    name: "deleted line break",
    lines: ["a", "b", "c"],
    mutate: (controller) => controller.delete({ start: 1, end: 2 }),
    range: { start: 0, end: 2 },
    expected: [
      { index: 0, text: "ab" },
      { index: 1, text: "c" },
    ],
  },
  {
    name: "replaced line break",
    lines: ["a", "b", "c"],
    mutate: (controller) => controller.replace({ start: 1, end: 2 }, "\n\n"),
    range: { start: 0, end: 4 },
    expected: [
      { index: 0, text: "a" },
      { index: 1, text: "" },
      { index: 2, text: "b" },
      { index: 3, text: "c" },
    ],
  },
];

describe("DocumentSource", () => {
  it("reads bounded range windows from a large lazy source", () => {
    const length = 10 * 1024 * 1024;
    const reads: DocumentRange[] = [];
    const source = new DocumentSource({
      length,
      read: (range) => {
        reads.push(range);
        return "x".repeat(range.end - range.start);
      },
    });
    const controller = new DocumentEditorController(source);

    const result = controller.readRange({ start: 5_000_000, end: 5_004_096 });

    expect(result).toMatchObject({ ok: true, value: { text: "x".repeat(4_096) } });
    expect(reads.length).toBe(1);
    expect(Math.max(...reads.map((range) => range.end - range.start))).toBeLessThanOrEqual(
      MAX_DOCUMENT_READ_CHUNK,
    );
  });

  it("uses a bounded virtual line reader without materializing the source", () => {
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const source = new DocumentSource({
      length: 10 * 1024 * 1024,
      lineCount: 5_000_000,
      read: () => {
        throw new Error("range reader should not be used for line windows");
      },
      readLines: (range) => {
        calls.push(range);
        return Array.from(
          { length: range.end - range.start },
          (_, index) => `line-${range.start + index}`,
        );
      },
    });

    const result = source.readLineWindow(4_000_000, 3);

    expect(result).toMatchObject({
      ok: true,
      value: {
        start: 4_000_000,
        end: 4_000_003,
        lines: [
          { index: 4_000_000, text: "line-4000000" },
          { index: 4_000_001, text: "line-4000001" },
          { index: 4_000_002, text: "line-4000002" },
        ],
      },
    });
    expect(calls).toEqual([{ start: 4_000_000, end: 4_000_003 }]);
  });

  it("keeps deep line windows source-backed after an edit", () => {
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const source = new DocumentSource({
      length: 10 * 1024 * 1024,
      lineCount: 5_000_000,
      read: () => {
        throw new Error("deep line access must not scan source ranges");
      },
      readLines: (range) => {
        calls.push(range);
        return Array.from(
          { length: range.end - range.start },
          (_, index) => `line-${range.start + index}`,
        );
      },
    });
    const controller = new DocumentEditorController(source);
    expect(controller.insert(0, "prefix")).toMatchObject({ ok: true });

    const result = controller.readLineWindow(4_000_000, 2);

    expect(result).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 4_000_000, text: "line-4000000", range: null },
          { index: 4_000_001, text: "line-4000001", range: null },
        ],
      },
    });
    expect(calls).toEqual([{ start: 4_000_000, end: 4_000_002 }]);
  });

  it("keeps source-backed lines immediately after inserted line breaks", () => {
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const source = new DocumentSource({
      length: 10 * 1024 * 1024,
      lineCount: 5_000_000,
      read: () => {
        throw new Error("line windows must not scan source ranges");
      },
      readLines: (range) => {
        calls.push(range);
        return Array.from(
          { length: range.end - range.start },
          (_, index) => `line-${range.start + index}`,
        );
      },
    });
    const controller = new DocumentEditorController(source);
    expect(controller.insert(0, "\n")).toMatchObject({ ok: true });

    const result = controller.readLineWindow(4_000_001, 2);

    expect(result).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 4_000_001, text: "line-4000000", range: null },
          { index: 4_000_002, text: "line-4000001", range: null },
        ],
      },
    });
    expect(calls).toEqual([{ start: 4_000_000, end: 4_000_002 }]);
  });

  it.each(virtualLineScenarios)("reconstructs $name", ({ lines, mutate, range, expected }) => {
    const controller = new DocumentEditorController(virtualLineSource(lines));

    expect(mutate(controller)).toMatchObject({ ok: true });
    expect(controller.readLineWindow(range.start, range.end - range.start)).toMatchObject({
      ok: true,
      value: { lines: expected },
    });
  });
});

describe("DocumentEditorController", () => {
  it("applies a batch atomically and publishes one revision", () => {
    const controller = new DocumentEditorController(
      new DocumentSource({ text: "abcdef", generation: 7n }),
    );
    const revisions: bigint[] = [];
    controller.subscribe((snapshot) => revisions.push(snapshot.revision));

    const result = controller.applyEdits(
      [
        { range: { start: 0, end: 1 }, text: "A" },
        { range: { start: 5, end: 6 }, text: "F" },
      ],
      { generation: 7n, revision: 0n },
    );

    expect(result).toMatchObject({ ok: true, value: { revision: 1n, length: 6 } });
    expect(controller.readText({ start: 0, end: 6 })).toMatchObject({
      ok: true,
      value: "AbcdeF",
    });
    expect(revisions).toEqual([1n]);
  });

  it("rejects stale revisions and overlapping batches without changing state", () => {
    const controller = new DocumentEditorController("abc");
    expect(controller.insert(1, "x")).toMatchObject({ ok: true, value: { revision: 1n } });

    const stale = controller.replace({ start: 0, end: 1 }, "A", 0n);
    const overlapping = controller.applyEdits([
      { range: { start: 0, end: 2 }, text: "A" },
      { range: { start: 1, end: 3 }, text: "B" },
    ]);

    expect(stale).toMatchObject({ ok: false, error: { code: "stale-revision" } });
    expect(overlapping).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(controller.snapshot.revision).toBe(1n);
    expect(controller.readText({ start: 0, end: 4 })).toMatchObject({ ok: true, value: "axbc" });
  });

  it("rejects stale generations and is idempotently disposable", () => {
    const controller = new DocumentEditorController(
      new DocumentSource({ text: "abc", generation: 3n }),
    );

    expect(controller.readRange({ start: 0, end: 1 }, { expectedGeneration: 2n })).toMatchObject({
      ok: false,
      error: { code: "stale-generation" },
    });
    expect(controller.dispose()).toMatchObject({ ok: true, value: null });
    expect(controller.dispose()).toMatchObject({ ok: true, value: null });
    expect(controller.insert(0, "x")).toMatchObject({ ok: false, error: { code: "disposed" } });
  });

  it("keeps line windows virtual for an ordinary text source", () => {
    const controller = new DocumentEditorController("a\nb\nc");

    const result = controller.readLineWindow(1, 2);

    expect(result).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 1, text: "b", range: { start: 2, end: 3 } },
          { index: 2, text: "c", range: { start: 4, end: 5 } },
        ],
      },
    });
  });

  it("does not reuse source lines when deleting a newline merges lines", () => {
    const controller = new DocumentEditorController("a\nb\nc");

    expect(controller.delete({ start: 1, end: 2 })).toMatchObject({ ok: true });
    expect(controller.lineWindow({ start: 0, end: 2 })).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 0, text: "ab", range: { start: 0, end: 2 } },
          { index: 1, text: "c", range: { start: 3, end: 4 } },
        ],
        totalLines: 2,
      },
    });
  });

  it("keeps replacement line checkpoints conservative around newlines", () => {
    const controller = new DocumentEditorController("a\nb\nc");

    expect(controller.replace({ start: 1, end: 2 }, "\n\n")).toMatchObject({ ok: true });
    expect(controller.lineWindow({ start: 0, end: 4 })).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 0, text: "a" },
          { index: 1, text: "" },
          { index: 2, text: "b" },
          { index: 3, text: "c" },
        ],
        totalLines: 4,
      },
    });
  });

  it("does not reuse legacy source lines for isolated newline edits", () => {
    const inserted = new DocumentEditorController("ab\nc");
    expect(inserted.insert(1, "\n")).toMatchObject({ ok: true });
    expect(inserted.readLineWindow(1, 1)).toMatchObject({
      ok: true,
      value: { lines: [{ index: 1, text: "b" }] },
    });

    const replaced = new DocumentEditorController("a\nb\nc");
    expect(replaced.replace({ start: 1, end: 2 }, "X\nY")).toMatchObject({ ok: true });
    expect(replaced.readLineWindow(1, 1)).toMatchObject({
      ok: true,
      value: { lines: [{ index: 1, text: "Yb" }] },
    });
  });

  it("bounds inserted text by UTF-8 bytes and rejects broken Unicode boundaries", () => {
    const emojiController = new DocumentEditorController({
      source: "",
      maxInsertedBytes: 4,
    });
    expect(emojiController.insert(0, "😀")).toMatchObject({
      ok: true,
      value: { insertedBytes: 4 },
    });
    expect(emojiController.insert(2, "x")).toMatchObject({
      ok: false,
      error: { code: "limit-exceeded" },
    });
    expect(emojiController.snapshot).toMatchObject({ revision: 1n, insertedBytes: 4 });

    const cjkController = new DocumentEditorController({
      source: "",
      maxInsertedBytes: 3,
    });
    expect(cjkController.insert(0, "界")).toMatchObject({
      ok: true,
      value: { insertedBytes: 3 },
    });
    const invalidReplacement = cjkController.insert(1, String.fromCharCode(0xd800));
    expect(invalidReplacement).toMatchObject({ ok: false, error: { code: "invalid-input" } });

    const pair = new DocumentEditorController("😀");
    expect(pair.replace({ start: 0, end: 1 }, "x")).toMatchObject({
      ok: false,
      error: { code: "invalid-input" },
    });
    expect(pair.replace({ start: 1, end: 2 }, "x")).toMatchObject({
      ok: false,
      error: { code: "invalid-input" },
    });

    for (const grapheme of ["e\u0301", "👨‍👩‍👧‍👦", "🇺🇸"]) {
      const graphemeController = new DocumentEditorController(`a${grapheme}b`);
      expect(graphemeController.replace({ start: 2, end: 2 }, "x")).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
      expect(graphemeController.replace({ start: 1, end: 2 }, "x")).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
    }
  });

  it("fails closed for family grapheme boundaries across bounded windows", () => {
    const source = "x👨‍👩‍👧‍👦y";
    for (const offset of [4, 7, 10]) {
      const controller = new DocumentEditorController({ source, maxWindowLength: 4 });
      expect(controller.insert(offset, "x")).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
    }
    for (const offset of [1, 12]) {
      const controller = new DocumentEditorController({ source, maxWindowLength: 4 });
      expect(controller.insert(offset, "x")).toMatchObject({ ok: true });
    }
  });

  it("fails closed when regional-indicator parity exceeds the bounded window", () => {
    const source = "x🇦🇧🇨🇩🇪🇫y";
    for (const offset of [15, 19]) {
      const controller = new DocumentEditorController({ source, maxWindowLength: 8 });
      expect(controller.insert(offset, "x")).toMatchObject({
        ok: false,
        error: { code: "invalid-input" },
      });
    }
  });

  it("keeps grapheme validation usable for deep ASCII sources", () => {
    const reads: DocumentRange[] = [];
    const controller = new DocumentEditorController({
      length: MAX_DOCUMENT_WINDOW_LENGTH * 2,
      readRange: (range) => {
        reads.push(range);
        return "x".repeat(range.end - range.start);
      },
    });

    expect(controller.insert(MAX_DOCUMENT_WINDOW_LENGTH, "y")).toMatchObject({ ok: true });
    expect(Math.max(...reads.map((range) => range.end - range.start))).toBeLessThanOrEqual(
      MAX_DOCUMENT_WINDOW_LENGTH,
    );
  });

  it("opens an endpoint validation with a request of at most 256 UTF-16 units", () => {
    const reads: DocumentRange[] = [];
    const controller = new DocumentEditorController({
      length: MAX_DOCUMENT_WINDOW_LENGTH,
      readRange: (range) => {
        reads.push(range);
        return "x".repeat(range.end - range.start);
      },
    });

    expect(controller.insert(MAX_DOCUMENT_WINDOW_LENGTH / 2, "y")).toMatchObject({ ok: true });
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.some((range) => range.end - range.start === 256)).toBe(true);
    expect(Math.max(...reads.map((range) => range.end - range.start))).toBeLessThanOrEqual(256);
  });

  describe("endpoint validation against whole-document grapheme boundaries", () => {
    const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
    const clusters: readonly (readonly [string, string])[] = [
      ["a long combining run", `e${"\u0301".repeat(400)}`],
      ["a CRLF pair", "\r\n"],
      ["a ZWJ family chain", "👨‍👩‍👧‍👦".repeat(60)],
      ["an even regional-indicator run", "🇦".repeat(300)],
      ["an odd regional-indicator run", "🇦".repeat(301)],
      ["a Devanagari conjunct", "क्ष"],
      ["a surrogate pair", "😀"],
    ];
    const pad = "x".repeat(3000);

    it.each(clusters)("matches the segmenter around %s", (_name, cluster) => {
      for (const maxWindowLength of [MAX_DOCUMENT_WINDOW_LENGTH, 1024]) {
        const text = `${pad}${cluster}${pad}`;
        const boundaries = new Set<number>([0]);
        for (const segment of segmenter.segment(text)) {
          boundaries.add(segment.index + segment.segment.length);
        }
        const from = pad.length;
        const to = pad.length + cluster.length;
        const offsets = new Set<number>();
        for (let delta = -3; delta <= 3; delta += 1) {
          offsets.add(from + delta).add(to + delta);
        }
        for (let offset = from + 1; offset < Math.min(to, from + 40); offset += 1) {
          offsets.add(offset);
        }
        offsets.add(from + Math.floor(cluster.length / 2));
        offsets.add(to - 1);
        expect(offsets.size).toBeGreaterThan(0);
        for (const offset of offsets) {
          const controller = new DocumentEditorController({
            length: text.length,
            readRange: (range) => text.slice(range.start, range.end),
            maxWindowLength,
          });
          const outcomes = {
            false: { ok: false, error: { code: "invalid-input" } },
            true: { ok: true },
          } as const;
          expect(
            controller.insert(offset, "y"),
            `offset ${offset - from} of ${cluster.length}`,
          ).toMatchObject(outcomes[`${boundaries.has(offset)}`]);
        }
      }
    });
  });

  it("keeps deep virtual lines source-backed after history truncation", () => {
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const controller = new DocumentEditorController({
      source: new DocumentSource({
        length: 10 * 1024 * 1024,
        lineCount: 5_000_000,
        read: () => {
          throw new Error("deep line access must not scan source ranges");
        },
        readLines: (range) => {
          calls.push(range);
          return Array.from(
            { length: range.end - range.start },
            (_, index) => `line-${range.start + index}`,
          );
        },
      }),
    });
    for (let index = 0; index < 4_097; index += 1) {
      expect(controller.insert(0, "x")).toMatchObject({ ok: true });
    }

    expect(controller.readLineWindow(300_000, 1)).toMatchObject({
      ok: true,
      value: {
        lines: [{ index: 300_000, text: "line-300000", range: null }],
      },
    });
    expect(calls.at(-1)).toEqual({ start: 300_000, end: 300_001 });
  }, 15_000);

  it("fails closed when an edit skips beyond the bounded lazy-line scan", () => {
    const sourceLineCount = 10_000;
    const sourceLineLength = 10;
    const sourceStride = sourceLineLength + 1;
    const sourceLength = sourceLineCount * sourceLineLength + sourceLineCount - 1;
    const sourceText = Array.from({ length: sourceLineCount }, (_, index) =>
      fixedLazyLine(index),
    ).join("\n");
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const source = new DocumentSource({
      length: sourceLength,
      lineCount: sourceLineCount,
      maxWindowLength: MAX_DOCUMENT_WINDOW_LENGTH - 1,
      read: (range) => sourceText.slice(range.start, range.end),
      readLines: (range) => {
        calls.push(range);
        return Array.from({ length: range.end - range.start }, (_, offset) =>
          fixedLazyLine(range.start + offset),
        );
      },
      countNewlines: (range) => {
        const first = Math.max(0, Math.ceil((range.start - sourceLineLength) / sourceStride));
        const last = Math.min(
          sourceLineCount - 2,
          Math.floor((range.end - 1 - sourceLineLength) / sourceStride),
        );
        return Math.max(0, last - first + 1);
      },
    });
    const controller = new DocumentEditorController(source);
    const prefixEnd = 9_000 * sourceStride;

    expect(controller.delete({ start: 0, end: prefixEnd })).toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      length: 1_000 * sourceStride - 1,
      lineCount: 1_000,
    });

    expect(controller.readLineWindow(0, 1)).toMatchObject({
      ok: false,
      error: { code: "limit-exceeded", operation: "editor.lineWindow" },
    });
    expect(calls.at(-1)).toEqual({ start: 4_096, end: 4_097 });

    expect(controller.readLineWindow(500, 1)).toMatchObject({
      ok: true,
      value: { lines: [{ index: 500, text: "line-09500", range: null }] },
    });
  });

  it("does not return a truncated partial line from a bounded fallback scan", () => {
    const controller = new DocumentEditorController("x".repeat(MAX_DOCUMENT_WINDOW_LENGTH + 1));
    expect(controller.insert(0, "y")).toMatchObject({ ok: true });

    expect(controller.readLineWindow(0, 1)).toMatchObject({
      ok: false,
      error: { code: "limit-exceeded" },
    });
  });

  it("returns empty line windows without scanning after edits", () => {
    const source = new DocumentSource({
      length: 10 * 1024 * 1024,
      lineCount: 5_000_000,
      read: () => {
        throw new Error("empty line windows must not scan source ranges");
      },
      readLines: () => {
        throw new Error("empty line windows must not call the line reader");
      },
    });
    const controller = new DocumentEditorController(source);
    expect(controller.insert(0, "prefix")).toMatchObject({ ok: true });

    expect(controller.readLineWindow(4_000_000, 0)).toMatchObject({
      ok: true,
      value: { start: 4_000_000, end: 4_000_000, lines: [] },
    });
  });
});
