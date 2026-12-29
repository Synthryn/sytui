import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { NATIVE_WIRE_LIMITS } from "../../src/spec/index.ts";
import { parseNativeGeometry } from "../../src/host/native-geometry.ts";

const WITNESS = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};
const fail = (message: string, artifactPath: string): Error =>
  new Error(`${message} (${artifactPath})`);

function geometry(
  extra: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return { geometryHash: "1", witness: WITNESS, placements: [], hitRegions: [], ...extra };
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
            nativeNode: "1",
            nativeOwner: null,
            rect: { column: 0, row: 0, width: 20, height: 10 },
            contentRect: { column: 0, row: 0, width: 20, height: 10 },
            clippedRect: null,
            scrollExtent: { width: 20, height: 120 },
            scrollOffset: { columns: 0, rows: 47 },
            visible: true,
            isOverlay: false,
            zIndex: 0,
            sourceOrder: 0,
            scrollMargin: { top: 1, right: 0, bottom: -1, left: 0 },
            scrollPadding: { top: 2, right: 0, bottom: 0, left: 0 },
            scrollLocked: { columns: true, rows: false },
          },
        ],
      }),
      "fixture",
      fail,
    );

    expect(parsed?.placements[0]).toMatchObject({
      scrollMargin: { top: 1, right: 0, bottom: -1, left: 0 },
      scrollPadding: { top: 2, right: 0, bottom: 0, left: 0 },
      scrollLocked: { columns: true, rows: false },
      contentRect: { height: 10 },
      scrollExtent: { height: 120 },
      scrollOffset: { rows: 47 },
    });
  });

  it("preserves the exact visible child target and rejects foreign anchors", () => {
    const owner = {
      node: "101",
      generation: "2",
      owner: null,
      nativeNode: "11",
      nativeOwner: null,
      rect: { column: 0, row: 0, width: 20, height: 20 },
      contentRect: { column: 0, row: 0, width: 20, height: 20 },
      clippedRect: null,
      scrollExtent: { width: 20, height: 120 },
      scrollOffset: { columns: 0, rows: 80 },
      visible: true,
      isOverlay: false,
      zIndex: 0,
      sourceOrder: 0,
      visibleChildAnchor: {
        child: { node: "202", generation: "3", nativeNode: "22" },
        intraChildRow: 4,
        viewportRow: 7,
      },
    };
    const child = {
      node: "202",
      generation: "3",
      owner: "101",
      nativeNode: "22",
      nativeOwner: "11",
      rect: { column: 0, row: 3, width: 20, height: 10 },
      contentRect: { column: 0, row: 3, width: 20, height: 10 },
      clippedRect: null,
      scrollExtent: { width: 20, height: 10 },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: false,
      zIndex: 0,
      sourceOrder: 1,
    };
    const parsed = parseNativeGeometry(geometry({ placements: [owner, child] }), "fixture", fail);
    const projected = parseNativeGeometry(
      geometry({
        placements: [
          { ...owner, isOverlay: true },
          { ...child, isOverlay: true },
        ],
      }),
      "fixture",
      fail,
    );
    expect(projected?.placements[0]?.visibleChildAnchor).toEqual({
      child: { node: "202", generation: "3", nativeNode: "22" },
      intraChildRow: 4,
      viewportRow: 7,
    });

    expect(parsed?.placements[0]?.visibleChildAnchor).toEqual({
      child: { node: "202", generation: "3", nativeNode: "22" },
      intraChildRow: 4,
      viewportRow: 7,
    });
    expect(
      parseNativeGeometry(
        geometry({ placements: [{ ...owner, visibleChildAnchor: null }] }),
        "fixture",
        fail,
      )?.placements[0]?.visibleChildAnchor,
    ).toBeNull();
    expect(() =>
      parseNativeGeometry(
        geometry({
          placements: [
            {
              ...owner,
              visibleChildAnchor: {
                ...owner.visibleChildAnchor,
                child: { ...owner.visibleChildAnchor.child, nativeNode: "23" },
              },
            },
            child,
          ],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/stale native visible child anchor/u);
    expect(() =>
      parseNativeGeometry(
        geometry({
          placements: [
            {
              ...owner,
              visibleChildAnchor: { ...owner.visibleChildAnchor, viewportRow: 6 },
            },
            child,
          ],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/stale native visible child anchor/u);
    expect(() =>
      parseNativeGeometry(
        geometry({ placements: [owner, { ...child, isOverlay: true }] }),
        "fixture",
        fail,
      ),
    ).toThrow(/stale native visible child anchor/u);
    expect(() =>
      parseNativeGeometry(
        geometry({ placements: [{ ...owner, isOverlay: true }, child] }),
        "fixture",
        fail,
      ),
    ).toThrow(/stale native visible child anchor/u);
  });

  it("bounds active conditions before reading entries", () => {
    expect(() =>
      parseNativeGeometry(
        geometry({ activeConditions: Array.from({ length: NATIVE_WIRE_LIMITS.maxRecords + 1 }) }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout conditions/u);
  });

  it("bounds aggregate active-condition UTF-8 bytes before copying", () => {
    expect(() =>
      parseNativeGeometry(
        geometry({
          activeConditions: ["😀".repeat(Math.floor(NATIVE_WIRE_LIMITS.maxTextBytes / 4) + 1)],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout condition bytes/u);
    expect(() =>
      parseNativeGeometry(
        geometry({
          activeConditions: ["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes), "b"],
        }),
        "fixture",
        fail,
      ),
    ).toThrow(/too many native layout condition bytes/u);

    const parsed = parseNativeGeometry(
      geometry({ activeConditions: ["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes)] }),
      "fixture",
      fail,
    );
    expect(parsed?.activeConditions).toEqual(["a".repeat(NATIVE_WIRE_LIMITS.maxTextBytes)]);
  });

  it("rejects an oversized hit region table before enumerating own keys", () => {
    const ownKeys = vi.spyOn(Reflect, "ownKeys");
    const hitRegions = Array.from({ length: 65_537 }, () => null);
    expect(() =>
      parseNativeGeometry(geometry({ hitRegions: hitRegions }), "fixture", fail),
    ).toThrow(/too many native geometry hit regions/u);
    expect(ownKeys.mock.calls.some(([value]) => value === hitRegions)).toBe(false);
  });

  it("rejects sparse and accessor-backed geometry tables without invoking getters", () => {
    for (const field of ["placements", "hitRegions", "activeConditions"] as const) {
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
    for (const field of ["placements", "hitRegions", "activeConditions"] as const) {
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
      geometry({ activeConditions: activeConditions }),
      "fixture",
      fail,
    );
    expect(parsed?.activeConditions).toEqual(["wide"]);
  });
});
