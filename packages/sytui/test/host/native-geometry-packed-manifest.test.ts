import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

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
    if (absent.includes(path.split(".")[0] ?? "")) words.fill(0, start);
  }
  return { words, expected };
}

function decode(tables: {
  placements?: readonly number[];
  hitRegions?: readonly number[];
  masks?: readonly number[];
  removedPlacements?: readonly number[];
  removedHitRegions?: readonly number[];
  shifts?: readonly number[];
  hitRegionParts?: readonly number[];
  pixelBoxes?: readonly number[];
}) {
  return unpackNativeGeometry(
    {
      delta: true,
      placements: Uint32Array.from(tables.placements ?? []),
      hitRegions: Uint32Array.from(tables.hitRegions ?? []),
      masks: Uint8Array.from(tables.masks ?? []),
      removedPlacements: Uint32Array.from(tables.removedPlacements ?? []),
      removedHitRegions: Uint32Array.from(tables.removedHitRegions ?? []),
      shifts: Uint32Array.from(tables.shifts ?? []),
      hitRegionParts: Uint32Array.from(tables.hitRegionParts ?? []),
      pixelBoxes: Uint32Array.from(tables.pixelBoxes ?? []),
    },
    "artifact",
    fail,
  );
}

const RECORDS = [
  { name: "placement", mask: "" },
  { name: "hitRegion", mask: "roundedMask" },
] as const;

function decodeRecord(name: "placement" | "hitRegion", words: readonly number[], masked: boolean) {
  const masks = masked ? MASK : [];
  return name === "placement"
    ? decode({ placements: words }).placements[0]
    : decode({ hitRegions: words, masks }).hitRegions[0];
}

function flagSet(entry: unknown, flag: string): boolean {
  if (flag === "pointerEventsNone") return at(entry, "pointerEvents") === "none";
  const value = at(entry, flag);
  return value !== undefined && value !== null && value !== false;
}

describe("native slice manifest packed geometry layout", () => {
  it.each(RECORDS)("decodes a $name written from the manifest layout", ({ name }) => {
    const { words, expected } = encode(layout(name), 0xff);
    expect(words).toHaveLength(Number(at(contract, `${name}.words`)));
    expect(expected.size).toBe(layout(name).length - 1);

    const entry = decodeRecord(name, words, true);
    for (const [path, value] of expected) expect(at(entry, path), path).toEqual(value);
    for (const [flag] of flagBits(name)) expect(flagSet(entry, flag), flag).toBe(true);
  });

  it.each(RECORDS)("reads each $name flag from its manifest bit", ({ name, mask }) => {
    const bits = flagBits(name);
    expect(bits).toHaveLength(8);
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

  it("decodes the parts of a hit region written from the manifest layout", () => {
    const region = encode(layout("hitRegion"), 0, [
      "clipRect",
      "ownerSpan",
      "modalScope",
      "roundedMask",
    ]);
    const part = encode(layout("hitRegionPart"), 0);
    expect(part.words).toHaveLength(Number(at(contract, "hitRegionPart.words")));
    const hitRegionParts = [0, ...part.words.slice(1), 0, ...part.words.slice(1)];
    const [decoded] = decode({ hitRegions: region.words, hitRegionParts }).hitRegions;
    expect(decoded?.parts).toEqual([RECT, RECT]);
  });

  it("decodes the pixel box of a placement written from the manifest layout", () => {
    const placement = encode(layout("placement"), 0, [
      "owner",
      "nativeOwner",
      "clippedRect",
      "modalScope",
      "visibleChildAnchor",
    ]);
    const { words, expected } = encode(layout("pixelBox"), 0);
    expect(words).toHaveLength(Number(at(contract, "pixelBox.words")));
    expected.delete("placementIndex");
    const pixelBoxes = [0, ...words.slice(1)];
    const [decoded] = decode({ placements: placement.words, pixelBoxes }).placements;
    expect(decoded?.pixelBox).toEqual(Object.fromEntries(expected));
  });

  it("states the host record limits", () => {
    expect(at(contract, "maximumRecords")).toEqual({
      placements: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      scrollStyles: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      hitRegions: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      hitRegionParts: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      removedPlacements: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      removedHitRegions: MAX_NATIVE_GEOMETRY_HIT_REGIONS,
      shifts: MAX_NATIVE_GEOMETRY_PLACEMENTS,
      pixelBoxes: MAX_NATIVE_GEOMETRY_PLACEMENTS,
    });
  });
});
