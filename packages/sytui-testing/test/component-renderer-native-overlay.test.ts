import { describe, expect, it } from "vitest";
import { Overlay, type SliceHandle, type UIElement } from "@sytui/jsx";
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
} from "../src/component-renderer-native-overlay.ts";

const MAX_NATIVE_OVERLAYS = 65_536;

describe("native overlay planning", () => {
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
