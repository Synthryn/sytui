import { describe, expect, it } from "vitest";
import {
  lowerSemanticTree,
  normalizeNativeOverlayGeometry,
  Overlay,
  Text,
  type SliceHandle,
  type UIElement,
  type OverlayProps,
  View,
} from "@sytui/jsx";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION, type SceneSnapshot } from "@sytui/spec";
import type {
  NativeAppliedCommit,
  NativeGeometryPlacement,
  NativeInteractionGeometry,
} from "@sytui/host-node";

import {
  buildNativeOverlayPlan,
  type NativeOverlayAdmission,
  type NativeOverlayNaturalCommit,
  type NativeOverlayPlan,
} from "../src/component-renderer-native-overlay.ts";

const MAX_NATIVE_OVERLAYS = 65_536;

describe("native overlay planning", () => {
  it.each([
    { mode: "anchor", props: { anchorId: 3n }, expected: { x: 5, y: 6 } },
    { mode: "relative", props: { placementColumn: 2, placementRow: 1 }, expected: { x: 7, y: 5 } },
  ])("uses presented ancestor coordinates for nested $mode placement", ({ props, expected }) => {
    const plan = nestedOverlayPlan(props);
    expect(plan?.overlays.find((overlay) => overlay.owner === "2")).toMatchObject({ x: 5, y: 4 });
    expect(plan?.overlays.find((overlay) => overlay.owner === "4")).toMatchObject(expected);
  });

  it("uses relative placement without following an unused anchor cycle", () => {
    const plan = nestedOverlayPlan(
      { anchorId: 3n },
      { anchorId: 4n, placementColumn: 5, placementRow: 4 },
    );
    expect(plan?.overlays.find((overlay) => overlay.owner === "2")).toMatchObject({ x: 5, y: 4 });
    expect(plan?.overlays.find((overlay) => overlay.owner === "4")).toMatchObject({ x: 5, y: 6 });
  });

  it("rejects cyclic overlay placement dependencies before publishing a plan", () => {
    expect(() => nestedOverlayPlan({ anchorId: 2n }, { anchorId: 4n })).toThrow(
      "native overlay origin dependencies contain a cycle",
    );
  });

  it("orders a modal backdrop before its content without changing the semantic tree", () => {
    const plan = modalOverlayPlan();
    expect(plan.overlays.map((overlay) => overlay.owner)).toEqual(["2", "4", "3"]);
    expect(plan.overlays.map((overlay) => overlay.backdrop)).toEqual([false, true, false]);
    expect(plan.overlays.every((overlay) => overlay.zIndex === 2)).toBe(true);
  });

  it("preserves authored order when no stacking evidence is supplied", () => {
    const plan = modalOverlayPlan(false);
    expect(plan.overlays.map((overlay) => overlay.owner)).toEqual(["2", "3", "4"]);
    expect(plan.overlays.every((overlay) => !overlay.backdrop)).toBe(true);
  });

  it("rejects high-count sibling overlays within the bounded planning pass", () => {
    const siblingCount = MAX_NATIVE_OVERLAYS + 1;
    const overlays = Array.from({ length: siblingCount }, () => Overlay({}));
    const element: UIElement = Object.freeze({
      kind: "view",
      key: null,
      props: Object.freeze({}),
      children: Object.freeze(overlays),
    });
    const scene = siblingOverlayScene(siblingCount);
    const admitted = siblingOverlayAdmission(siblingCount);
    const natural = siblingOverlayNaturalCommit(siblingCount);

    expect(() =>
      buildNativeOverlayPlan(
        { nativeRoot: element, scene, viewport: { columns: 20, rows: 1 } },
        admitted,
        natural,
      ),
    ).toThrow("native overlay count exceeds the bounded overlay limit");
  });

  it("uses solved owner and overlay sizes for trailing placement, then clamps to the viewport", () => {
    const plan = relativeOverlayPlan(
      { placementRight: 2, placementBottom: 1 },
      { columns: 30, rows: 10 },
      { column: 10, row: 4, width: 20, height: 12 },
      { column: 0, row: 0, width: 8, height: 4 },
    );

    expect(plan.overlays).toHaveLength(1);
    expect(plan.overlays[0]).toMatchObject({
      x: 20,
      y: 6,
    });
  });

  it("allows either axis to omit a leading or trailing placement", () => {
    const leading = relativeOverlayPlan(
      { placementColumn: 3 },
      { columns: 30, rows: 20 },
      { column: 10, row: 4, width: 20, height: 12 },
      { column: 0, row: 0, width: 8, height: 4 },
    );
    const trailing = relativeOverlayPlan(
      { placementBottom: 1 },
      { columns: 30, rows: 20 },
      { column: 10, row: 4, width: 20, height: 12 },
      { column: 0, row: 0, width: 8, height: 4 },
    );

    expect(leading.overlays[0]).toMatchObject({ x: 13, y: 4 });
    expect(trailing.overlays[0]).toMatchObject({ x: 10, y: 11 });
  });

  it.each([
    ["horizontal", { placementColumn: 1, placementRight: 1 }, "placementColumn and placementRight"],
    ["vertical", { placementRow: 1, placementBottom: 1 }, "placementRow and placementBottom"],
  ] as const)("rejects conflicting %s leading and trailing placement", (_, props, names) => {
    expect(() =>
      relativeOverlayPlan(
        props,
        { columns: 30, rows: 20 },
        { column: 10, row: 4, width: 20, height: 12 },
        { column: 0, row: 0, width: 8, height: 4 },
      ),
    ).toThrow(names);
  });
});

function nestedOverlayPlan(
  props: OverlayProps,
  outer: OverlayProps = { placementColumn: 5, placementRow: 4 },
): NativeOverlayPlan | null {
  const viewport = { columns: 30, rows: 20 };
  const element = View({
    id: 1n,
    children: Overlay({
      id: 2n,
      ...outer,
      children: [
        Text({ id: 3n, text: "anchor" }),
        Overlay({
          id: 4n,
          ...props,
        }),
      ],
    }),
  });
  const projected = lowerSemanticTree(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport,
  });
  if (!projected.ok) throw new Error("nested scene projection failed");
  const handles = new Map<string, SliceHandle>([
    ["root", handle(1n)],
    ["root/index:0", handle(2n)],
    ["root/index:0/index:0", handle(3n)],
    ["root/index:0/index:1", handle(4n)],
  ]);
  const rectangles = [
    { column: 0, row: 0, width: 30, height: 20 },
    { column: 0, row: 0, width: 10, height: 8 },
    { column: 0, row: 0, width: 6, height: 1 },
    { column: 0, row: 0, width: 1, height: 1 },
  ];
  const placements = projected.value.nodes.map((node, index) =>
    placement(node.id, String(index + 1), index, rectangles[index]),
  );
  const plan = buildNativeOverlayPlan(
    { nativeRoot: element, scene: projected.value, viewport },
    { handles },
    { applied: { geometry: { geometryHash: "nested-origin", placements } } },
  );
  return plan;
}

function relativeOverlayPlan(
  props: Readonly<
    Pick<OverlayProps, "placementColumn" | "placementRow" | "placementRight" | "placementBottom">
  >,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  ownerRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
  overlayRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
): NativeOverlayPlan {
  const element = View({ children: Overlay(props) });
  const projected = lowerSemanticTree(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport,
  });
  if (!projected.ok) throw new Error("relative overlay scene projection failed");
  const ownerNode = projected.value.nodes[0];
  const overlayNode = projected.value.nodes[1];
  if (ownerNode === undefined || overlayNode === undefined) {
    throw new Error("relative overlay scene nodes are missing");
  }
  const handles = new Map<string, SliceHandle>([
    ["root", handle(1n)],
    ["root/index:0", handle(2n)],
  ]);
  const placements = [
    placement(ownerNode.id, "1", 0, ownerRect),
    placement(overlayNode.id, "2", 1, overlayRect),
  ];
  const plan = buildNativeOverlayPlan(
    { nativeRoot: element, scene: projected.value, viewport },
    { handles },
    { applied: { geometry: { geometryHash: "relative-overlay-test", placements } } },
  );
  if (plan === null) throw new Error("relative overlay plan is missing");
  return plan;
}

function modalOverlayPlan(withBackdropEvidence = true): NativeOverlayPlan {
  const element = View({
    id: 10n,
    children: Overlay({
      id: 11n,
      layer: "modal",
      children: [
        Text({ id: 12n, text: "content" }),
        View({
          id: 13n,
          ...(withBackdropEvidence ? { stacking: "backdrop" as const } : {}),
          semantics: { role: "region", name: "close modal" },
          bindings: [{ commandId: "modal.close" }],
          style: { interaction: { focusable: false, pointerEvents: "auto" } },
        }),
      ],
    }),
  });
  const projected = lowerSemanticTree(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!projected.ok) throw new Error("modal overlay scene projection failed");

  const handles = new Map<string, SliceHandle>();
  const placements: NativeGeometryPlacement[] = [];
  let nativeNode = 1;
  const admit = (current: UIElement, identity: string): void => {
    const node = projected.value.nodes[placements.length];
    if (node === undefined) throw new Error("modal overlay scene node is missing");
    handles.set(identity, handle(BigInt(nativeNode)));
    placements.push(placement(node.id, String(nativeNode), placements.length));
    nativeNode += 1;
    current.children.forEach((child, index) => {
      admit(child, `${identity}/index:${index}`);
    });
  };
  admit(element, "root");

  const plan = buildNativeOverlayPlan(
    {
      nativeRoot: element,
      scene: projected.value,
      viewport: { columns: 20, rows: 4 },
    },
    { handles },
    { applied: { geometry: { geometryHash: "modal-overlay-test", placements } } },
  );
  if (plan === null) throw new Error("modal overlay plan is missing");
  return plan;
}

function siblingOverlayScene(count: number): SceneSnapshot {
  const nodes = [
    sceneNode("0", "view"),
    ...Array.from({ length: count }, (_, index) => sceneNode(`${index + 1}`, "overlay")),
  ];
  return Object.freeze({
    spec: Object.freeze({ contractId: SYTUI_CORE_CONTRACT_ID, revision: SYTUI_CORE_REVISION }),
    sessionGeneration: "1",
    baseRevision: null,
    revision: "1",
    surfaces: Object.freeze([]),
    roots: Object.freeze([]),
    nodes: Object.freeze(nodes),
  });
}

function sceneNode(id: string, elementKind: "overlay" | "view"): SceneSnapshot["nodes"][number] {
  const props =
    elementKind === "overlay"
      ? Object.freeze({ kind: "overlay" as const, layer: "popover" as const })
      : Object.freeze({ kind: "view" as const, label: null });
  return Object.freeze({
    id,
    kind: elementKind === "overlay" ? "Overlay" : "View",
    children: Object.freeze([]),
    props,
    style: Object.freeze({
      layout: Object.freeze({
        direction: "column" as const,
        width: Object.freeze({ kind: "auto" as const }),
        height: Object.freeze({ kind: "auto" as const }),
        gap: 0,
        padding: 0,
        overflow: "visible" as const,
        overflowX: "visible" as const,
        overflowY: "visible" as const,
        scrollbarWidth: 0,
      }),
      paint: Object.freeze({
        foreground: "default",
        background: "default",
        emphasis: Object.freeze([]),
      }),
      interaction: Object.freeze({
        disabled: false,
        focusable: false,
        pointerEvents: "auto" as const,
      }),
    }),
    semantics: null,
    bindings: Object.freeze([]),
    portalTarget: null,
  });
}

function siblingOverlayAdmission(count: number): NativeOverlayAdmission {
  const handles = new Map<string, SliceHandle>();
  handles.set("root", handle(1n));
  for (let index = 0; index < count; index += 1) {
    handles.set(`root/index:${index}`, handle(BigInt(index + 2)));
  }
  return { handles };
}

function handle(node: bigint): SliceHandle {
  return Object.freeze({ session: 1n, node, generation: 1n });
}

function siblingOverlayNaturalCommit(count: number): NativeOverlayNaturalCommit {
  const placements = [placement("0", "1", 0)];
  for (let index = 0; index < count; index += 1) {
    placements.push(placement(`${index + 1}`, String(index + 2), index + 1));
  }
  const geometry: NativeInteractionGeometry = Object.freeze({
    geometryHash: "sibling-overlay-test",
    placements: Object.freeze(placements),
  });
  const applied: NativeAppliedCommit = Object.freeze({
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 20,
    rows: 1,
    geometry,
  });
  return { applied };
}

function placement(
  node: string,
  nativeNode: string,
  sourceOrder: number,
  sourceRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }> = { column: 0, row: 0, width: 1, height: 1 },
): NativeGeometryPlacement {
  const rect = Object.freeze(sourceRect);
  return Object.freeze({
    node,
    generation: "1",
    owner: null,
    nativeNode,
    nativeOwner: null,
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: Object.freeze({ width: rect.width, height: rect.height }),
    scrollOffset: Object.freeze({ columns: 0, rows: 0 }),
    visible: true,
    isOverlay: node !== "0",
    zIndex: 1,
    sourceOrder,
  });
}

function staleOwnerGeometry(includeOwner: boolean) {
  const plan: NativeOverlayPlan = {
    overlays: [],
    retainedNativeNodes: new Set(["100"]),
    bindings: new Map([
      [
        "900",
        {
          semanticNode: "10",
          semanticOwner: "20",
          nativeNode: "100",
          generation: "2",
          nativeOwner: "199",
          ownerGeneration: "128",
        },
      ],
    ]),
  };
  const currentOwner = { ...placement("20", "200", 0), isOverlay: false };
  const projectedTarget = placement("900", "900", 1);
  const rect = projectedTarget.rect;
  return normalizeNativeOverlayGeometry(
    {
      geometryHash: "current-overlay",
      placements: includeOwner ? [currentOwner, projectedTarget] : [projectedTarget],
      hitRegions: [
        {
          target: { node: "900", nativeNode: "900", generation: "1" },
          owner: { node: "199", nativeNode: "199", generation: "128" },
          rect,
          clipRect: rect,
          ownerSpan: rect,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder: includeOwner ? 1 : 0,
        },
      ],
    },
    plan,
  );
}

describe("current applied overlay ownership", () => {
  it("uses the current owner's handle and generation rather than a stale plan", () => {
    const geometry = staleOwnerGeometry(true);
    expect(geometry.hitRegions).toMatchObject([
      {
        target: { node: "10", nativeNode: "100", generation: "2" },
        owner: { node: "20", nativeNode: "200", generation: "1" },
      },
    ]);
  });

  it("drops hit geometry whose semantic owner has no current placement", () => {
    expect(staleOwnerGeometry(false).hitRegions).toEqual([]);
  });
});
