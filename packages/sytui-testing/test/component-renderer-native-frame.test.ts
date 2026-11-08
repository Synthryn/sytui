import { describe, expect, it } from "vitest";
import { CELL_FRAME_SCHEMA, sha256CanonicalJson, validateContractValue } from "@sytui/spec";
import type {
  NativeFrameSnapshot,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "@sytui/host-node";
import { Overlay, Portal, Text, View, type UIElement } from "@sytui/jsx";

import { prepareComponentRender } from "../src/component-renderer-commit.ts";
import { cachedNativeCellFrame } from "../src/component-renderer-native-frame-cache.ts";
import { allocateNativeLinkIds, nativeCellFrame } from "../src/component-renderer-native-frame.ts";
import { testRender } from "../src/component-renderer.ts";

describe("native component frame links", () => {
  it("uses stable decimal uint64 identities for links", () => {
    const first = testRender(linkPanel(["first", "second"]), {
      viewport: { columns: 24, rows: 2 },
    });
    const reversed = testRender(linkPanel(["second", "first"]), {
      viewport: { columns: 24, rows: 2 },
    });
    try {
      const firstIds = linkIdsByUri(first);
      const reversedIds = linkIdsByUri(reversed);
      expect(firstIds).toEqual(reversedIds);
      expect(first.frame.links).toHaveLength(2);
      for (const link of first.frame.links) {
        expect(link.id).toMatch(/^(0|[1-9][0-9]{0,19})$/u);
        expect(BigInt(link.id)).toBeLessThanOrEqual((1n << 64n) - 1n);
      }
    } finally {
      expect(first.dispose().ok).toBe(true);
      expect(reversed.dispose().ok).toBe(true);
    }
  });

  it("resolves colliding identities independent of URI order", () => {
    const uris = ["https://example.test/a", "https://example.test/b"];
    const forward = allocateNativeLinkIds(uris, collidingHash);
    const reverse = allocateNativeLinkIds(uris.toReversed(), collidingHash);

    expect(sortedEntries(forward)).toEqual(sortedEntries(reverse));
    expect(new Set(forward.values()).size).toBe(uris.length);
    expect(forward.get(uris[0])).toBe("42");
    expect(forward.get(uris[1])).toBe("43");
  });

  it("retains only links painted by the native frame", () => {
    const renderer = testRender(
      View({
        children: [
          View({
            id: 901n,
            semantics: {
              name: "empty",
              role: "link",
              value: "https://example.test/empty",
            },
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 8 },
              },
            },
          }),
          View({
            children: Text({ text: "shown" }),
            id: 902n,
            semantics: {
              name: "shown",
              role: "link",
              value: "https://example.test/shown",
            },
            style: {
              layout: {
                height: { kind: "cells", value: 1 },
                width: { kind: "cells", value: 8 },
              },
            },
          }),
        ],
      }),
      { viewport: { columns: 20, rows: 2 } },
    );
    try {
      expect(renderer.frame.links).toEqual([
        { id: "13561293053391843380", uri: "https://example.test/shown" },
      ]);
      expect([...new Set(renderer.frame.spans.map(({ linkId }) => linkId))]).toEqual([
        "13561293053391843380",
      ]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});

describe("native component frame source ownership", () => {
  it("emits a complete canonical CellFrame artifact and rejects stale identity", () => {
    const semantic = requiredSemantic(View({ id: 131n, children: Text({ id: 132n, text: "x" }) }));
    const frame = nativeCellFrame(
      semantic,
      nativeFrame("232"),
      "1",
      HASH,
      HASH,
      nativeGeometry([placement("131", "231"), placement("132", "232")]),
    );
    const { frameHash, ...payload } = frame;

    expect(frame.spec).toEqual({
      contractId: "CellFrame",
      revision: CELL_FRAME_SCHEMA.$defs.CellFrameIdentity?.properties?.revision?.const,
    });
    expect(Object.keys(frame).toSorted()).toEqual([
      "cells",
      "columns",
      "cursor",
      "frameHash",
      "frameId",
      "links",
      "rows",
      "sceneRevision",
      "spans",
      "spec",
      "styles",
      "themeProfileHash",
      "unicodeProfileHash",
    ]);
    expect(validateContractValue("CellFrame", frame).ok).toBe(true);
    expect(frameHash).toBe(sha256CanonicalJson(payload));
    expect(
      validateContractValue("CellFrame", {
        ...frame,
        spec: { ...frame.spec, revision: "0.2" },
      }).ok,
    ).toBe(false);
    expect(
      validateContractValue("CellFrame", {
        ...frame,
        spec: { ...frame.spec, revision: "99.0" },
      }).ok,
    ).toBe(false);
  });

  it("projects retained styles on empty native cells", () => {
    const semantic = requiredSemantic(View({ id: 100n, children: Text({ id: 101n, text: "x" }) }));
    const styleId = ((1n << 63n) | (272n << 17n)).toString();
    const frame = nativeCellFrame(
      semantic,
      nativeFrameWithStyledEmpty("201", styleId),
      "1",
      HASH,
      HASH,
      nativeGeometry([placement("100", "200"), placement("101", "201")]),
    );
    const emptyStyleIds = frame.cells
      .filter((cell) => cell.kind === "empty")
      .map((cell) => cell.styleId);

    expect(frame.styles).toContainEqual(
      expect.objectContaining({ background: "default", id: "0" }),
    );
    expect(frame.styles.filter((style) => emptyStyleIds.includes(style.id))).toContainEqual(
      expect.objectContaining({ background: "ansi256:255" }),
    );
  });

  it("keeps source offsets on the exact text owner through a view wrapper", () => {
    const semantic = requiredSemantic(View({ id: 101n, children: Text({ id: 102n, text: "x" }) }));
    const frame = nativeCellFrame(
      semantic,
      nativeFrame("202"),
      "1",
      HASH,
      HASH,
      nativeGeometry([placement("101", "201"), placement("102", "202")]),
    );

    expect(frame.spans[0]).toMatchObject({
      semanticOwner: "102",
      sourceStart: 0,
      sourceEnd: 1,
    });
  });

  it("redacts source offsets when a semantic wrapper wins overlap ranking", () => {
    const semantic = requiredSemantic(
      View({
        id: 111n,
        semantics: { name: "wrapper", role: "status" },
        children: Text({ id: 112n, text: "x" }),
      }),
    );
    const frame = nativeCellFrame(
      semantic,
      nativeFrame("212"),
      "1",
      HASH,
      HASH,
      nativeGeometry([placement("111", "211"), placement("112", "212")]),
    );

    expect(frame.spans[0]).toMatchObject({
      semanticOwner: "111",
      sourceStart: null,
      sourceEnd: null,
    });
  });

  it("maps portal text through its native identity instead of its public ID", () => {
    const semantic = requiredSemantic(
      View({
        id: 121n,
        children: Portal({ target: "main", children: Text({ id: 122n, text: "x" }) }),
      }),
    );
    const frame = nativeCellFrame(
      semantic,
      nativeFrame("302"),
      "1",
      HASH,
      HASH,
      nativeGeometry([placement("121", "301"), placement("122", "302")]),
    );

    expect(frame.spans[0]).toMatchObject({
      semanticOwner: "122",
      sourceStart: 0,
      sourceEnd: 1,
    });
  });

  it("keeps overlapping overlay source offsets on the painted overlay text", () => {
    const semantic = requiredSemantic(
      View({
        id: 131n,
        children: [
          Text({ id: 132n, text: "base" }),
          Overlay({ layer: "modal", children: Text({ id: 133n, text: "over" }) }),
        ],
      }),
    );
    const frame = nativeCellFrame(
      semantic,
      nativeFrame("403", "o"),
      "1",
      HASH,
      HASH,
      nativeGeometry([
        placement("131", "401"),
        placement("132", "402"),
        placement("133", "403", true, 3),
      ]),
    );

    expect(frame.spans[0]).toMatchObject({
      semanticOwner: "133",
      sourceStart: 0,
      sourceEnd: 1,
    });
  });

  it("resolves many source owners with one bounded placement pass", () => {
    const count = 64;
    let nativeNodeReads = 0;
    const sourceNodes = Array.from({ length: count }, (_, index) => String(2_000 + index));
    const placements = sourceNodes.map((nativeNode, index) => {
      const value = placement(String(1_000 + index), nativeNode, false, index, index);
      return placementWithNativeNodeRead(value, () => (nativeNodeReads += 1));
    });
    const semantic = requiredSemantic(
      View({
        id: 900n,
        children: sourceNodes.map((_, index) => Text({ id: BigInt(1_000 + index), text: "x" })),
      }),
    );
    const frame = nativeCellFrame(
      semantic,
      nativeFrameSpans(sourceNodes),
      "1",
      HASH,
      HASH,
      nativeGeometry(placements),
    );

    expect(nativeNodeReads).toBe(count);
    expect(frame.spans).toHaveLength(count);
    expect(allSourceOffsetsAreZeroToOne(frame.spans)).toBe(true);
  });

  it("rejects duplicate native source-owner placements", () => {
    const semantic = requiredSemantic(View({ id: 141n, children: Text({ id: 142n, text: "x" }) }));

    expect(() =>
      nativeCellFrame(
        semantic,
        nativeFrame("502"),
        "1",
        HASH,
        HASH,
        nativeGeometry([placement("141", "501"), placement("142", "501")]),
      ),
    ).toThrowError("native geometry contains duplicate native node 501");
  });
});

describe("applied native frame cache", () => {
  it("builds one frame for a reused applied commit", () => {
    const semantic = requiredSemantic(View({ id: 141n, children: Text({ id: 142n, text: "x" }) }));
    const geometry = nativeGeometry([placement("141", "501"), placement("142", "502")]);
    const owner = Object.freeze({});
    const native = nativeFrame("502");
    let builds = 0;
    const project = (): ReturnType<typeof nativeCellFrame> => {
      builds += 1;
      return nativeCellFrame(semantic, native, "1", HASH, HASH, geometry);
    };

    const first = cachedNativeCellFrame(
      owner,
      semantic.scene,
      native,
      "1",
      HASH,
      HASH,
      geometry,
      project,
    );
    const repeated = cachedNativeCellFrame(
      owner,
      semantic.scene,
      native,
      "1",
      HASH,
      HASH,
      geometry,
      project,
    );

    expect(repeated).toBe(first);
    expect(builds).toBe(1);
  });

  it("does not cache projections with mutable mask bytes", () => {
    const semantic = requiredSemantic(View({ id: 151n, children: Text({ id: 152n, text: "x" }) }));
    const geometry = nativeGeometry([placement("151", "601"), placement("152", "602")]);
    const maskGeometry: NativeInteractionGeometry = Object.freeze({
      ...geometry,
      hitRegions: Object.freeze([
        Object.freeze({
          target: Object.freeze({ node: "152", generation: "1", nativeNode: "602" }),
          owner: Object.freeze({ node: "152", generation: "1", nativeNode: "602" }),
          rect: Object.freeze({ column: 0, row: 0, width: 1, height: 1 }),
          clipRect: null,
          ownerSpan: null,
          scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
          visible: true,
          paintOrder: 0,
          roundedMask: Object.freeze({
            bounds: Object.freeze({ column: 0, row: 0, width: 1, height: 1 }),
            depth: 0,
            shapeGeneration: "1",
            data: new Uint8Array([1]),
          }),
        }),
      ]),
    });
    const owner = Object.freeze({});
    const native = nativeFrame("602");
    let builds = 0;
    const project = (): ReturnType<typeof nativeCellFrame> => {
      builds += 1;
      return nativeCellFrame(semantic, native, "1", HASH, HASH, maskGeometry);
    };

    cachedNativeCellFrame(owner, semantic.scene, native, "1", HASH, HASH, maskGeometry, project);
    maskGeometry.hitRegions?.[0]?.roundedMask?.data.fill(2);
    cachedNativeCellFrame(owner, semantic.scene, native, "1", HASH, HASH, maskGeometry, project);

    expect(builds).toBe(2);
  });
});

const HASH = "a".repeat(64);
const VIEWPORT = Object.freeze({ columns: 20, rows: 1 });

function requiredSemantic(element: UIElement) {
  const result = prepareComponentRender({
    baseRevision: null,
    element,
    focusedNodeId: null,
    inputSelection: undefined,
    revision: 1n,
    sessionGeneration: 1n,
    styleEnvironment: undefined,
    styleState: undefined,
    theme: undefined,
    themeProfileHash: undefined,
    unicodeProfile: undefined,
    viewport: VIEWPORT,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.semantic;
}

function nativeFrame(sourceNode: string, text = "x"): NativeFrameSnapshot {
  return Object.freeze({
    frameHash: "1",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns: VIEWPORT.columns,
    rows: VIEWPORT.rows,
    spans: Object.freeze([
      Object.freeze({
        id: "0",
        row: 0,
        column: 0,
        width: 1,
        text,
        styleId: "0",
        sourceStart: 0,
        sourceEnd: 1,
        sourceNode,
      }),
    ]),
    cells: Object.freeze([
      Object.freeze({ kind: "head" as const, spanId: "0", headOffset: null, styleId: "0" }),
      ...Array.from({ length: VIEWPORT.columns - 1 }, () =>
        Object.freeze({ kind: "empty" as const, spanId: null, headOffset: null, styleId: "0" }),
      ),
    ]),
    cursor: null,
  });
}

function nativeFrameWithStyledEmpty(sourceNode: string, styleId: string): NativeFrameSnapshot {
  const native = nativeFrame(sourceNode);
  const cells = native.cells.map((cell, index) =>
    index === 1 ? Object.freeze({ ...cell, styleId }) : cell,
  );
  return Object.freeze({ ...native, cells: Object.freeze(cells) });
}

function nativeFrameSpans(sourceNodes: readonly string[]): NativeFrameSnapshot {
  const columns = sourceNodes.length;
  return Object.freeze({
    frameHash: "1",
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    columns,
    rows: 1,
    spans: Object.freeze(
      sourceNodes.map((sourceNode, index) =>
        Object.freeze({
          id: String(index),
          row: 0,
          column: index,
          width: 1,
          text: "x",
          styleId: "0",
          sourceStart: 0,
          sourceEnd: 1,
          sourceNode,
        }),
      ),
    ),
    cells: Object.freeze(
      sourceNodes.map((_, index) =>
        Object.freeze({
          kind: "head" as const,
          spanId: String(index),
          headOffset: null,
          styleId: "0",
        }),
      ),
    ),
    cursor: null,
  });
}

function placementWithNativeNodeRead(
  value: NativeGeometryPlacement,
  onRead: () => void,
): NativeGeometryPlacement {
  return new Proxy(value, {
    get(target, property, receiver): unknown {
      if (property === "nativeNode") {
        onRead();
        return target.nativeNode;
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

function allSourceOffsetsAreZeroToOne(
  spans: readonly {
    readonly sourceStart: number | null;
    readonly sourceEnd: number | null;
  }[],
): boolean {
  return spans.every((span) => span.sourceStart === 0 && span.sourceEnd === 1);
}

function nativeGeometry(placements: readonly NativeGeometryPlacement[]): NativeInteractionGeometry {
  return Object.freeze({ geometryHash: "1", placements: Object.freeze([...placements]) });
}

function placement(
  node: string,
  nativeNode: string,
  isOverlay = false,
  sourceOrder = 0,
  column = 0,
): NativeGeometryPlacement {
  const rect = Object.freeze({ column, row: 0, width: 1, height: 1 });
  return Object.freeze({
    node,
    generation: "1",
    owner: null,
    nativeNode,
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: Object.freeze({ width: 1, height: 1 }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible: true,
    isOverlay,
    zIndex: isOverlay ? 2 : 0,
    sourceOrder,
  });
}

function collidingHash(): bigint {
  return 42n;
}

function sortedEntries(map: ReadonlyMap<string, string>): readonly (readonly [string, string])[] {
  return [...map.entries()].toSorted((left, right) => {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    return 0;
  });
}

function linkPanel(order: readonly ("first" | "second")[]): UIElement {
  const links = {
    first: { label: "first", uri: "https://example.test/first", id: 901n },
    second: { label: "second", uri: "https://example.test/second", id: 902n },
  } as const;
  return View({
    children: order.map((key) => {
      const link = links[key];
      return View({
        children: Text({ text: link.label }),
        id: link.id,
        semantics: { name: link.label, role: "link", value: link.uri },
        style: {
          interaction: { focusable: true },
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: 10 },
          },
        },
      });
    }),
    id: 900n,
  });
}

function linkIdsByUri(renderer: ReturnType<typeof testRender>): ReadonlyMap<string, string> {
  return new Map(renderer.frame.links.map((link) => [link.uri, link.id] as const));
}
