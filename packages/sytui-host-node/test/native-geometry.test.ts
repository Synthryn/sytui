import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { NATIVE_WIRE_LIMITS } from "@sytui/spec";
import { parseNativeGeometry } from "../src/native-geometry.ts";

const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

function geometry(
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return { geometry_hash: "1", placements: [], ...extra };
}

describe("native geometry validation", () => {
  it("preserves measured cell extent and anchored row from committed placements", () => {
    const parsed = parseNativeGeometry(
      geometry({
        placements: [
          {
            node: "1",
            generation: "1",
            owner: null,
            native_node: "1",
            native_owner: null,
            rect: { column: 0, row: 0, width: 20, height: 10 },
            content_rect: { column: 0, row: 0, width: 20, height: 10 },
            clipped_rect: null,
            scroll_extent: { width: 20, height: 120 },
            scroll_offset: { columns: 0, rows: 47 },
            visible: true,
            is_overlay: false,
            z_index: 0,
            source_order: 0,
          },
        ],
      }),
      "fixture",
      fail,
    );

    expect(parsed?.placements[0]).toMatchObject({
      contentRect: { height: 10 },
      scrollExtent: { height: 120 },
      scrollOffset: { rows: 47 },
    });
  });

  it("bounds hit regions and active conditions before reading entries", () => {
    expect(() =>
      parseNativeGeometry(
        geometry({ hit_regions: Array.from({ length: 65_537 }) }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native geometry hit regions/u);
    expect(() =>
      parseNativeGeometry(
        geometry({ active_conditions: Array.from({ length: NATIVE_WIRE_LIMITS.maxRecords + 1 }) }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout conditions/u);
  });

  it("bounds aggregate active-condition UTF-8 bytes before copying", () => {
    expect(() =>
      parseNativeGeometry(
        geometry({
          active_conditions: ["😀".repeat(Math.floor(NATIVE_WIRE_LIMITS.maxTextBytes / 4) + 1)],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout condition bytes/u);
    expect(() =>
      parseNativeGeometry(
        geometry({
          active_conditions: ["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes), "b"],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout condition bytes/u);

    const parsed = parseNativeGeometry(
      geometry({ active_conditions: ["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes)] }),
      "fixture",
      fail,
    );
    expect(parsed?.activeConditions).toEqual(["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes)]);
  });

  it("rejects an oversized dense table before enumerating own keys", () => {
    const ownKeys = vi.spyOn(Reflect, "ownKeys");
    const hitRegions = Array.from({ length: 65_537 }, () => null);
    try {
      expect(() =>
        parseNativeGeometry(geometry({ hit_regions: hitRegions }), "fixture", fail),
      ).toThrow(/too many native geometry hit regions/u);
      expect(ownKeys.mock.calls.some(([value]) => value === hitRegions)).toBe(false);
    } finally {
      ownKeys.mockRestore();
    }
  });

  it("rejects sparse and accessor-backed geometry tables without invoking getters", () => {
    for (const field of ["placements", "hit_regions", "active_conditions"] as const) {
      expect(() =>
        parseNativeGeometry(
          geometry({ [field]: Object.assign([], { length: 1 }) }),
          "fixture",
          fail,
        ),
      ).toThrow(/sparse or accessor-backed/u);

      let reads = 0;
      const accessor: unknown[] = [];
      Object.defineProperty(accessor, "0", {
        configurable: true,
        enumerable: true,
        get() {
          reads += 1;
          throw new Error("accessor should not run");
        },
      });
      expect(() => parseNativeGeometry(geometry({ [field]: accessor }), "fixture", fail)).toThrow(
        /sparse or accessor-backed/u,
      );
      expect(reads).toBe(0);
    }
  });

  it("rejects proxied geometry tables before any bounded read", () => {
    for (const field of ["placements", "hit_regions", "active_conditions"] as const) {
      let reads = 0;
      const proxy = new Proxy([], {
        getOwnPropertyDescriptor() {
          reads += 1;
          throw new Error("proxy descriptor should not run");
        },
      });
      expect(() => parseNativeGeometry(geometry({ [field]: proxy }), "fixture", fail)).toThrow(
        /as a proxy/u,
      );
      expect(reads).toBe(0);
    }
  });

  it("accepts a cross-realm geometry table", () => {
    const activeConditions: unknown = runInNewContext('["wide"]');
    const parsed = parseNativeGeometry(
      geometry({ active_conditions: activeConditions }),
      "fixture",
      fail,
    );
    expect(parsed?.activeConditions).toEqual(["wide"]);
  });
});
