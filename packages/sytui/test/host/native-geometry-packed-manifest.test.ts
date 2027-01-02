import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { paintOrderOf } from "../../src/host/geometry-frames.ts";
import { unpackNativeGeometry } from "../../src/host/native-geometry-packed.ts";
import {
  MAX_NATIVE_GEOMETRY_HIT_REGIONS,
  MAX_NATIVE_GEOMETRY_PLACEMENTS,
} from "../../src/host/native-geometry.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

const manifest: unknown = JSON.parse(
  readFileSync(
    new URL("../../../../spec/sytui/native-slice-manifest.json", import.meta.url),
    "utf8",
  ),
);

function at(value: unknown, path: string): unknown {
  let current = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object" || !(key in current)) return undefined;
    current = Object.entries(current).find(([name]) => name === key)?.[1];
  }
  return current;
}

const contract = at(manifest, "deltaContract.geometry.packed");

function layout(record: string): string[] {
  const fields = at(contract, `${record}.layout`);
  if (!Array.isArray(fields)) throw new Error(`manifest layout absent: ${record}`);
  return fields.map(String);
}

function flagBits(record: string): [string, number][] {
  const flags = at(contract, `${record}.flags`);
  if (flags === null || typeof flags !== "object") throw new Error(`manifest flags absent`);
  return Object.entries(flags).map(([name, bit]) => [name, Number(bit)]);
}

const RECT = { column: -2, row: -3, width: 2, height: 3 };
const MASK = [1, 2, 3, 4, 5, 6];

/** A flag name ending so says that a clip lets nothing through, and names no field. */
const NOTHING = "Nothing";

/** All flags of a record but those that another one rules out. */
const allFlags = (name: string): number =>
  flagBits(name).reduce((all, [flag, bit]) => all | (flag.endsWith(NOTHING) ? 0 : 1 << bit), 0);

/** Writes one record from the manifest layout alone; `absent` fields are zero words. */
function encode(fields: readonly string[], flags: number, absent: readonly string[] = []) {
  const words: number[] = [];
  const expected = new Map<string, unknown>();
  const id = (): string => {
    words.push(words.length + 1, 1);
    return String(2 ** 32 + words.length - 1);
  };
  for (const field of fields) {
    const [path = "", type] = field.split(":");
    const start = words.length;
    if (type === "flags") words.push(flags);
    else if (type === "zero") words.push(0);
    else if (type === "u64") expected.set(path, id());
    else if (type === "u32") expected.set(path, words.push(words.length + 1));
    else if (type === "i32") {
      expected.set(path, -(words.length + 1));
      words.push(-(words.length + 1) >>> 0);
    } else if (type === "rect") {
      words.push(RECT.column >>> 0, RECT.row >>> 0, RECT.width, RECT.height);
      expected.set(path, RECT);
    } else if (type === "target") {
      expected.set(path, { node: id(), generation: id(), nativeNode: id() });
    } else if (type === "maskByteCount") {
      words.push(MASK.length);
      expected.set(path, Uint8Array.from(MASK));
    } else throw new Error(`manifest field type is unknown: ${field}`);
    if (absent.includes(path) || absent.includes(path.split(".")[0] ?? "")) words.fill(0, start);
  }
  return { words, expected };
}

type Tables = Partial<
  Record<
    | "placements"
    | "frames"
    | "hitRegions"
    | "hitRegionParts"
    | "halfRows"
    | "inView"
    | "scrollStyles"
    | "masks"
    | "removedPlacements"
    | "removedHitRegions"
    | "shifts",
    readonly number[]
  >
>;

/** The numbers of frames a record can hold are all below this one. */
const FRAME_COUNT = 1000;
const HEADER = [3, 1, 1, 1, 10, 20, FRAME_COUNT];

function decode(tables: Tables, header: readonly number[] = HEADER) {
  const words = (name: keyof Tables): Uint32Array => Uint32Array.from(tables[name] ?? []);
  return unpackNativeGeometry(
    {
      header: Uint32Array.from(header),
      placements: words("placements"),
      frames: words("frames"),
      hitRegions: words("hitRegions"),
      hitRegionParts: words("hitRegionParts"),
      halfRows: words("halfRows"),
      inView: words("inView"),
      scrollStyles: words("scrollStyles"),
      masks: Uint8Array.from(tables.masks ?? []),
      removedPlacements: words("removedPlacements"),
      removedHitRegions: words("removedHitRegions"),
      shifts: words("shifts"),
    },
    "artifact",
    fail,
  );
}

const RECORDS = [
  { name: "placement", mask: "", flags: 8 },
  { name: "frame", mask: "", flags: 3 },
  { name: "hitRegion", mask: "roundedMask", flags: 5 },
] as const;

function decodeRecord(
  name: (typeof RECORDS)[number]["name"],
  words: readonly number[],
  masked: boolean,
): unknown {
  if (name === "placement") return decode({ placements: words }).placements[0];
  if (name === "frame") return decode({ frames: words }).frames.changed.get(words[0] ?? 0);
  return decode({ hitRegions: words, masks: masked ? MASK : [] }).hitRegions[0];
}

function flagSet(entry: unknown, flag: string): boolean {
  if (flag === "pointerEventsNone") return at(entry, "pointerEvents") === "none";
  if (flag.endsWith(NOTHING)) return at(entry, flag.slice(0, -NOTHING.length)) === null;
  const value = at(entry, flag);
  if (flag === "portFrame") return value !== 0;
  return value !== undefined && value !== null && value !== false && value !== "everywhere";
}

/** How many fields of a layout are found again in what the decoder returns. */
const fieldsOf = (name: string): number =>
  layout(name).filter((field) => !/:(?:flags|zero)$/u.test(field)).length;

/** The two words of a region's paint order are one number for the host. */
function joinPaintOrder(expected: Map<string, unknown>): void {
  const rank = expected.get("paintOrder.rank");
  if (rank === undefined) return;
  const order = paintOrderOf(Number(rank), Number(expected.get("paintOrder.position")));
  expected.delete("paintOrder.rank");
  expected.delete("paintOrder.position");
  expected.set("paintOrder", order);
}

describe("native slice manifest packed geometry layout", () => {
  it.each(RECORDS)("decodes a $name written from the manifest layout", ({ name }) => {
    const { words, expected } = encode(layout(name), allFlags(name));
    expect(words).toHaveLength(Number(at(contract, `${name}.words`)));
    expect(expected.size).toBe(fieldsOf(name));
    // The number a frame is kept under is no part of it.
    expected.delete("index");
    joinPaintOrder(expected);

    const entry = decodeRecord(name, words, true);
    for (const [path, value] of expected) expect(at(entry, path), path).toEqual(value);
    for (const [flag] of flagBits(name)) {
      expect(flagSet(entry, flag), flag).toBe(!flag.endsWith(NOTHING));
    }
  });

  it.each(RECORDS)("reads each $name flag from its manifest bit", ({ name, mask, flags }) => {
    const bits = flagBits(name);
    expect(bits).toHaveLength(flags);
    for (const [flag, bit] of bits) {
      const absent = bits.map(([other]) => other).filter((other) => other !== flag);
      const { words } = encode(layout(name), 1 << bit, absent);
      const entry = decodeRecord(name, words, flag === mask);
      expect(
        bits.filter(([other]) => flagSet(entry, other)).map(([other]) => other),
        flag,
      ).toEqual([flag]);
    }
  });

  it("decodes removed keys written from the manifest layout", () => {
    const placement = encode(layout("removedPlacement"), 0);
    const region = encode(layout("removedHitRegion"), 0);
    expect(placement.words).toHaveLength(Number(at(contract, "removedPlacement.words")));
    expect(region.words).toHaveLength(Number(at(contract, "removedHitRegion.words")));

    const decoded = decode({
      removedPlacements: placement.words,
      removedHitRegions: region.words,
    });
    expect(decoded.removedPlacements).toEqual([placement.expected.get("nativeNode")]);
    expect(decoded.removedHitRegions).toEqual([
      `${String(region.expected.get("target.nativeNode"))}/${String(region.expected.get("owner.nativeNode"))}`,
    ]);
  });

  it("decodes a shift written from the manifest layout", () => {
    const shift = encode(layout("shift"), 0);
    expect(shift.words).toHaveLength(Number(at(contract, "shift.words")));
    const [start = 0, count = 0, columns = 0, rows = 0] = shift.words;
    expect(decode({ shifts: [start, count, columns, rows] }).shifts).toEqual([
      { start, count, columns: columns | 0, rows: rows | 0 },
    ]);
  });

  it("decodes a header written from the manifest layout", () => {
    const { words, expected } = encode(layout("header"), 0);
    expect(words).toHaveLength(Number(at(contract, "header.words")));
    const { frames } = decode({}, [3, 1, ...words.slice(2)]);
    for (const path of ["units.columns", "units.rows", "cell.width", "cell.height", "frameCount"]) {
      expect(at(frames, path), path).toBe(expected.get(path));
    }
    expect([...expected.keys()].slice(0, 2)).toEqual(["version", "delta"]);
  });

  it("decodes what the manifest says of placements in view", () => {
    const part = encode(layout("hitRegionPart"), 0);
    const half = encode(layout("halfRow"), 0);
    const shown = encode(layout("inView"), 0);
    expect(part.words).toHaveLength(Number(at(contract, "hitRegionPart.words")));
    expect(half.words).toHaveLength(Number(at(contract, "halfRow.words")));
    expect(shown.words).toHaveLength(Number(at(contract, "inView.words")));
    const { view } = decode({
      hitRegionParts: [...part.words, ...part.words],
      halfRows: half.words,
      inView: shown.words,
    }).frames;
    expect([...view.parts]).toEqual([[part.expected.get("nativeNode"), [RECT, RECT]]]);
    expect([...view.halfRows]).toEqual([
      [half.expected.get("nativeNode"), half.expected.get("pixels")],
    ]);
    expect(view.inView).toEqual([shown.expected.get("nativeNode")]);
  });

  it("decodes the scroll style of a placement written from the manifest layout", () => {
    const placement = encode(layout("placement"), allFlags("placement"));
    const style = encode(layout("scrollStyle"), 1);
    expect(style.words).toHaveLength(Number(at(contract, "scrollStyle.words")));
    const scrollStyles = [...placement.words.slice(7, 9), ...style.words.slice(2)];
    const [decoded] = decode({ placements: placement.words, scrollStyles }).placements;
    style.expected.delete("nativeNode");
    // Four sides of the margin and of the padding.
    expect(style.expected.size).toBe(8);
    for (const [path, value] of style.expected) expect(at(decoded, path), path).toBe(value);
    expect(decoded?.scrollLocked).toEqual({ columns: true, rows: false });
  });

  it("states the host record limits", () => {
    expect(at(contract, "maximumRecords")).toEqual({
      header: 1,
      placements: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      // The viewport's, and two at most for each placement.
      frames: 2 * MAX_NATIVE_GEOMETRY_PLACEMENTS + 1,
      hitRegions: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      hitRegionParts: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      halfRows: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      inView: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      scrollStyles: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      removedPlacements: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      removedHitRegions: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      shifts: MAX_NATIVE_GEOMETRY_PLACEMENTS,
    });
  });
});
