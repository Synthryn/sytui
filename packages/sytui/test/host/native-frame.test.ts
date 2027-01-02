import { at } from "../../src/runtime/indexed.ts";
import { describe, expect, it } from "vitest";

import {
  NativeFrameEvictedError,
  nativeFrameSnapshot,
  retainedNativeFrame,
} from "../../src/host/native-frame.ts";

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

  it("takes the engine's width for a glyph the runtime would measure differently", () => {
    // U+00B7 is one cell in the default profile and two in the CJK-wide one. The engine
    // measured the span; the host does not second-guess it in either direction.
    for (const profile of ["sytui-unicode-17-narrow-v1", "sytui-unicode-17-cjk-wide-v1"]) {
      const narrow = validFrame();
      narrow.unicodeProfile = profile;
      spans(narrow)[0] = { ...spans(narrow)[0], width: 1, text: "\u00b7" };
      narrow.emptyRuns = [{ start: 1, count: 2, styleId: "0" }];
      expect(nativeFrameSnapshot(narrow, ARTIFACT_PATH)?.spans[0]?.width).toBe(1);

      const wide = validFrame();
      wide.unicodeProfile = profile;
      at(spans(wide), 0).text = "\u00b7";
      expect(nativeFrameSnapshot(wide, ARTIFACT_PATH)?.spans[0]?.width).toBe(2);
    }
  });

  it("rejects a span whose width leaves a cell of the row uncovered, however often it is read", () => {
    for (let round = 0; round < 2; round += 1) {
      expect(nativeFrameSnapshot(validFrame(), ARTIFACT_PATH)?.spans[0]?.width).toBe(2);

      const short = validFrame();
      at(spans(short), 0).width = 1;
      expect(() => nativeFrameSnapshot(short, ARTIFACT_PATH)).toThrow(/cell 1 is missing/);
    }
  });

  it("rejects malformed UTF-16 span text on every presentation", () => {
    for (let round = 0; round < 2; round += 1) {
      const lone = validFrame();
      at(spans(lone), 0).text = "a\ud800";
      expect(() => nativeFrameSnapshot(lone, ARTIFACT_PATH)).toThrow(/malformed UTF-16/);
    }
  });

  it("rejects missing and unknown frame profiles", () => {
    const missing = validFrame();
    delete missing.unicodeProfile;
    expect(() => nativeFrameSnapshot(missing, ARTIFACT_PATH)).toThrow(/profile/);

    const unknown = validFrame();
    unknown.unicodeProfile = "sytui-unicode-18-narrow-v1";
    expect(() => nativeFrameSnapshot(unknown, ARTIFACT_PATH)).toThrow(/profile/);
  });

  it("takes a screen full of text, however many bytes that is", () => {
    const value = validFrame();
    value.columns = 32_768;
    value.rows = 3;
    value.emptyRuns = [{ start: 65_537, count: 32_767, styleId: "0" }];
    value.spans = Array.from({ length: 65_537 }, (_, index) => ({
      id: String(index + 1),
      row: Math.floor(index / 32_768),
      column: index % 32_768,
      width: 1,
      text: "あ",
      styleId: "0",
    }));
    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans).toHaveLength(65_537);
  });

  it("rejects empty runs that overlap spans, leave cells uncovered, or leave the viewport", () => {
    const mutations: readonly [(value: Record<string, unknown>) => void, RegExp][] = [
      [(value) => (at(emptyRuns(value), 0).start = 1), /cell 1 claims a used span position/],
      [(value) => (at(emptyRuns(value), 0).count = 2), /outside the frame viewport/],
      [(value) => (at(emptyRuns(value), 0).start = 3), /outside the frame viewport/],
      [(value) => (at(emptyRuns(value), 0).count = 0), /outside the frame viewport/],
      [(value) => (at(emptyRuns(value), 0).start = -1), /outside the frame viewport/],
      [(value) => emptyRuns(value).pop(), /cell 2 is missing/],
      [(value) => (value.emptyRuns = [1]), /empty run 0 is not an object/],
      [(value) => delete value.emptyRuns, /incomplete native frame tables/],
      [(value) => (at(spans(value), 0).width = 1), /cell 1 is missing/],
    ];

    for (const [mutate, message] of mutations) {
      const value = validFrame();
      mutate(value);
      expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(message);
    }
  });

  it("covers each cell exactly once across several empty runs", () => {
    const value = validFrame();
    value.columns = 6;
    value.emptyRuns = [
      { start: 2, count: 1, styleId: "0" },
      { start: 3, count: 2, styleId: "7" },
      { start: 5, count: 1, styleId: "0" },
    ];

    const cells = nativeFrameSnapshot(value, ARTIFACT_PATH)?.cells;
    expect(cells?.map((cell) => [cell.kind, cell.styleId])).toEqual([
      ["head", "0"],
      ["continuation", "0"],
      ["empty", "0"],
      ["empty", "7"],
      ["empty", "7"],
      ["empty", "0"],
    ]);
  });

  it("reports covered text beside the spans it lies under, and checks it the same way", () => {
    const under = { row: 0, column: 0, width: 1, text: "u", sourceStart: 0, sourceEnd: 1 };
    const value = { ...validFrame(), covered: [{ ...under, sourceNode: "4", cover: "7" }] };
    const wanted = [{ ...under, sourceNode: "4", cover: "7" }];
    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.covered).toEqual(wanted);
    expect(nativeFrameSnapshot(header(), ARTIFACT_PATH, () => value)?.covered).toEqual(wanted);

    for (const wrong of [{ column: 3 }, { width: 4 }, { text: "" }, { cover: "0" }])
      expect(() =>
        nativeFrameSnapshot({ ...value, covered: [{ ...under, ...wrong }] }, ARTIFACT_PATH),
      ).toThrow(/native/);
  });

  it("rejects overlapping spans even when each cell is otherwise well-formed", () => {
    const value = validFrame();
    spans(value).push({ id: "2", row: 0, column: 1, width: 1, text: "c", styleId: "0" });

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
      styleId: "0",
      sourceStart: 1,
      sourceEnd: 3,
    };

    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans[0]).toMatchObject({
      sourceStart: 1,
      sourceEnd: 3,
    });
  });

  it("preserves the nonzero native source owner identity", () => {
    const value = validFrame();
    at(spans(value), 0).sourceNode = "42";

    expect(nativeFrameSnapshot(value, ARTIFACT_PATH)?.spans[0]?.sourceNode).toBe("42");
  });

  it("derives selectable and selected grapheme metadata onto every cell of the span", () => {
    const value = validFrame();
    at(spans(value), 0).selectable = true;
    at(spans(value), 0).selected = true;
    at(spans(value), 0).rendererSelected = true;

    const snapshot = nativeFrameSnapshot(value, ARTIFACT_PATH);
    expect(snapshot?.spans[0]).toMatchObject({
      selectable: true,
      selected: true,
      rendererSelected: true,
    });
    for (const cell of [snapshot?.cells[0], snapshot?.cells[1]]) {
      expect(cell).toMatchObject({ selectable: true, selected: true, rendererSelected: true });
    }
    expect(snapshot?.cells[2]).toMatchObject({
      selectable: false,
      selected: false,
      rendererSelected: false,
    });
  });

  it("rejects renderer selection without selectable and combined selected metadata", () => {
    const value = validFrame();
    at(spans(value), 0).rendererSelected = true;

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrow(
      "native frame span 0 selection metadata is invalid",
    );
  });

  it.each([
    { sourceStart: 1 },
    { sourceStart: 3, sourceEnd: 1 },
    { sourceStart: 65_537, sourceEnd: 65_538 },
  ])("rejects malformed source offsets %#", (offsets) => {
    const value = validFrame();
    Object.assign(at(spans(value), 0), offsets);

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
    );
  });

  it("rejects a zero native source owner identity", () => {
    const value = validFrame();
    at(spans(value), 0).sourceNode = "0";

    expect(() => nativeFrameSnapshot(value, ARTIFACT_PATH)).toThrowError(
      "native frame span 0 source node is out of range",
    );
  });
});

function validFrame(): Record<string, unknown> {
  return {
    frameHash: "9",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: 3,
    rows: 1,
    spans: [{ id: "1", row: 0, column: 0, width: 2, text: "ab", styleId: "0" }],
    emptyRuns: [{ start: 2, count: 1, styleId: "0" }],
    cursor: null,
  };
}

function spans(value: Record<string, unknown>): Record<string, unknown>[] {
  return records(value.spans, "spans");
}

function emptyRuns(value: Record<string, unknown>): Record<string, unknown>[] {
  return records(value.emptyRuns, "emptyRuns");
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

const header = (): Record<string, unknown> => {
  const { spans: _spans, emptyRuns: _runs, ...rest } = validFrame();
  return rest;
};

describe("header-only native frames", () => {
  it("reads and validates the tables once, on first access", () => {
    const fetched: string[] = [];
    const snapshot = nativeFrameSnapshot(header(), ARTIFACT_PATH, (hash) => {
      fetched.push(hash);
      return validFrame();
    });

    expect(fetched).toEqual([]);
    expect(snapshot?.columns).toBe(3);
    expect(snapshot?.spans[0]?.text).toBe("ab");
    expect(snapshot?.cells).toHaveLength(3);
    expect(fetched).toHaveLength(1);
  });

  it("reports a frame native no longer retains as gone, after asking native once", () => {
    let fetches = 0;
    const snapshot = nativeFrameSnapshot(header(), ARTIFACT_PATH, () => {
      fetches += 1;
      return null;
    });

    expect(retainedNativeFrame(snapshot)).toBeNull();
    expect(() => snapshot?.spans).toThrow(NativeFrameEvictedError);
    expect(() => snapshot?.cells).toThrow(NativeFrameEvictedError);
    expect(fetches).toBe(1);
  });

  it("keeps a frame whose tables can be read", () => {
    let fetches = 0;
    const lazy = nativeFrameSnapshot(header(), ARTIFACT_PATH, () => {
      fetches += 1;
      return validFrame();
    });
    const complete = nativeFrameSnapshot(validFrame(), ARTIFACT_PATH);

    expect(retainedNativeFrame(lazy)).toBe(lazy);
    expect(lazy?.spans[0]?.text).toBe("ab");
    expect(fetches).toBe(1);
    expect(retainedNativeFrame(complete)).toBe(complete);
    expect(retainedNativeFrame(null)).toBeNull();
  });

  it("rejects a header without a fetcher and tables of another frame", () => {
    expect(() => nativeFrameSnapshot(header(), ARTIFACT_PATH)).toThrow(/incomplete native frame/);
    const other = nativeFrameSnapshot(header(), ARTIFACT_PATH, () => ({
      ...validFrame(),
      frameHash: "10",
    }));
    expect(() => retainedNativeFrame(other)).toThrow(/replaced before its tables were read/);
  });
});
