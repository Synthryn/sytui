import { describe, expect, it } from "vitest";
import {
  lowerSemanticTree,
  Overlay,
  Text,
  type SliceHandle,
  type UIElement,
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
});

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

function placement(node: string, nativeNode: string, sourceOrder: number): NativeGeometryPlacement {
  const rect = Object.freeze({ column: 0, row: 0, width: 1, height: 1 });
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
    isOverlay: node !== "0",
    zIndex: 1,
    sourceOrder,
  });
}
