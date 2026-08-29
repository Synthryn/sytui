import {
  type NativeAppliedCommit,
  type NativeInteractionGeometry,
  type NativeOverlay,
} from "@sytui/host-node";
import type { SceneSnapshot } from "@sytui/spec";
import type { SliceHandle, UIElement } from "@sytui/jsx";

const MAX_NATIVE_OVERLAYS = 65_536;
const NATIVE_SYNTHETIC_ROOT = (1n << 64n) - 1n;

export interface NativeOverlayRequest {
  readonly nativeRoot?: UIElement;
  readonly element?: UIElement;
  readonly scene?: SceneSnapshot;
  readonly rendered?: Readonly<{ readonly element: UIElement; readonly scene: SceneSnapshot }>;
  readonly syntheticNodeIds?: ReadonlySet<string>;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export interface NativeOverlayAdmission {
  readonly handles: ReadonlyMap<string, SliceHandle>;
}

export interface NativeOverlayNaturalCommit {
  readonly applied: NativeAppliedCommit;
}

interface NativeOverlayEntry {
  readonly element: UIElement;
  readonly identity: string;
  readonly handle: SliceHandle;
  readonly node: SceneSnapshot["nodes"][number];
  readonly overlayRootIdentity: string | null;
}

interface NativeOverlayBinding {
  readonly semanticNode: string;
  readonly semanticOwner: string | null;
  readonly nativeNode: string;
  readonly generation: string;
  readonly nativeOwner: string | null;
  readonly ownerGeneration: string;
}

export interface NativeOverlayPlan {
  readonly overlays: readonly NativeOverlay[];
  readonly bindings: ReadonlyMap<string, NativeOverlayBinding>;
  readonly retainedNativeNodes: ReadonlySet<string>;
}

type NativeGeometryHitRegion = NonNullable<NativeInteractionGeometry["hitRegions"]>[number];

export function resolveNativeElement(request: NativeOverlayRequest): UIElement {
  const element = request.nativeRoot ?? request.element ?? request.rendered?.element;
  if (element === undefined) {
    throw new Error("native component renderer requires a semantic element and scene");
  }
  return element;
}

export function buildNativeOverlayPlan(
  request: NativeOverlayRequest,
  admitted: NativeOverlayAdmission,
  natural: NativeOverlayNaturalCommit,
): NativeOverlayPlan | null {
  const scene = request.scene ?? request.rendered?.scene;
  if (scene === undefined) {
    throw new Error("native component renderer requires a semantic element and scene");
  }
  const element = resolveNativeElement(request);
  // Native-only mutations may add paint nodes that are intentionally absent
  // from the semantic scene.  They do not need overlay normalization.
  if (!containsNativeOverlay(element)) return null;
  const geometry = natural.applied.geometry;
  if (geometry === undefined) {
    throw new Error("native component renderer requires natural overlay geometry evidence");
  }
  const syntheticNodeIds = request.syntheticNodeIds ?? new Set<string>();
  const entries = collectNativeOverlayEntries(element, scene, syntheticNodeIds, admitted.handles);
  const roots = entries.filter((entry) => entry.element.kind === "overlay");
  if (roots.length === 0) return null;
  const entriesByOverlayRoot = groupOverlayEntries(entries);

  const placementsByNative = new Map(
    geometry.placements.map((placement) => [placement.nativeNode, placement] as const),
  );
  const entriesBySemantic = new Map(entries.map((entry) => [entry.node.id, entry] as const));
  const parentBySemantic = semanticParents(scene, syntheticNodeIds);
  const occupied = new Set(entries.map((entry) => entry.handle.node));
  occupied.add(NATIVE_SYNTHETIC_ROOT);
  let nextSyntheticId = NATIVE_SYNTHETIC_ROOT - 1n;
  const bindings = new Map<string, NativeOverlayBinding>();
  const overlays: NativeOverlay[] = [];

  for (const root of roots) {
    const rootPlacement = placementsByNative.get(root.handle.node.toString(10));
    if (rootPlacement === undefined) {
      throw new Error(`native overlay ${root.node.id} is missing natural geometry`);
    }
    const anchorPlacement = overlayAnchorPlacement(root, entriesBySemantic, placementsByNative);
    const rootSize = rootPlacement.rect;
    const rootOrigin = overlayOrigin(
      anchorPlacement,
      rootSize.width,
      rootSize.height,
      geometry.witness?.columns ?? request.viewport.columns,
      geometry.witness?.rows ?? request.viewport.rows,
    );
    const layer = overlayLayer(
      root.node.props.kind === "overlay" ? root.node.props.layer : "popover",
    );
    for (const entry of entriesByOverlayRoot.get(root.identity) ?? []) {
      const placement = placementsByNative.get(entry.handle.node.toString(10));
      if (placement === undefined) {
        throw new Error(`native overlay ${entry.node.id} is missing natural geometry`);
      }
      const id = allocateOverlayIdentity(occupied, nextSyntheticId);
      nextSyntheticId = id - 1n;
      occupied.add(id);

      const semanticOwner = parentBySemantic.get(entry.node.id) ?? null;
      const ownerEntry = semanticOwner === null ? undefined : entriesBySemantic.get(semanticOwner);
      const nativeOwner = ownerEntry?.handle.node.toString(10) ?? placement.nativeOwner ?? null;
      const ownerPlacement = nativeOwner === null ? undefined : placementsByNative.get(nativeOwner);
      const binding = Object.freeze({
        semanticNode: entry.node.id,
        semanticOwner,
        nativeNode: entry.handle.node.toString(10),
        generation: placement.generation,
        nativeOwner,
        ownerGeneration: ownerPlacement?.generation ?? "1",
      });
      const rootX = rootPlacement.rect.column;
      const rootY = rootPlacement.rect.row;
      const x = rootOrigin.x + placement.rect.column - rootX;
      const y = rootOrigin.y + placement.rect.row - rootY;
      const descriptor = Object.freeze({
        id: id.toString(10),
        owner: entry.handle.node.toString(10),
        x: boundedCoordinate(x),
        y: boundedCoordinate(y),
        width: placement.rect.width,
        height: placement.rect.height,
        zIndex: layer,
        clipToOwner: false,
      });
      bindings.set(descriptor.id, binding);
      overlays.push(descriptor);
      if (overlays.length > MAX_NATIVE_OVERLAYS) {
        throw new Error("native overlay count exceeds the bounded overlay limit");
      }
    }
  }
  return Object.freeze({
    overlays: Object.freeze(overlays),
    bindings,
    retainedNativeNodes: new Set(
      entries
        .filter((entry) => entry.overlayRootIdentity !== null)
        .map((entry) => entry.handle.node.toString(10)),
    ),
  });
}

function groupOverlayEntries(
  entries: readonly NativeOverlayEntry[],
): ReadonlyMap<string, readonly NativeOverlayEntry[]> {
  const grouped = new Map<string, NativeOverlayEntry[]>();
  for (const entry of entries) {
    const rootIdentity = entry.overlayRootIdentity;
    if (rootIdentity === null) continue;
    const group = grouped.get(rootIdentity);
    if (group === undefined) {
      grouped.set(rootIdentity, [entry]);
    } else {
      group.push(entry);
    }
  }
  return grouped;
}

function containsNativeOverlay(element: UIElement): boolean {
  return element.kind === "overlay" || element.children.some(containsNativeOverlay);
}

function collectNativeOverlayEntries(
  root: UIElement,
  scene: SceneSnapshot,
  syntheticNodeIds: ReadonlySet<string>,
  handles: ReadonlyMap<string, SliceHandle>,
): readonly NativeOverlayEntry[] {
  const sceneNodes = scene.nodes.filter((node) => !syntheticNodeIds.has(node.id));
  const entries: NativeOverlayEntry[] = [];
  let sceneIndex = 0;
  const visit = (
    element: UIElement,
    identity: string,
    overlayRootIdentity: string | null,
  ): void => {
    const node = sceneNodes[sceneIndex];
    if (node === undefined) {
      throw new Error("native overlay tree has more elements than its semantic scene");
    }
    sceneIndex += 1;
    const handle = handles.get(identity);
    if (handle === undefined) {
      throw new Error(`native overlay element ${node.id} has no retained host handle`);
    }
    const nextOverlayRoot = element.kind === "overlay" ? identity : overlayRootIdentity;
    entries.push(
      Object.freeze({ element, identity, handle, node, overlayRootIdentity: nextOverlayRoot }),
    );
    for (let index = 0; index < element.children.length; index += 1) {
      const child = element.children[index];
      if (child === undefined) continue;
      visit(child, nativeChildIdentity(identity, child, index), nextOverlayRoot);
    }
  };
  visit(root, "root", null);
  if (sceneIndex !== sceneNodes.length) {
    throw new Error("native overlay tree has fewer elements than its semantic scene");
  }
  return Object.freeze(entries);
}

function semanticParents(
  scene: SceneSnapshot,
  syntheticNodeIds: ReadonlySet<string>,
): ReadonlyMap<string, string | null> {
  const parents = new Map<string, string | null>();
  for (const node of scene.nodes) {
    if (syntheticNodeIds.has(node.id)) continue;
    if (!parents.has(node.id)) parents.set(node.id, null);
    for (const child of node.children) {
      if (!syntheticNodeIds.has(child)) parents.set(child, node.id);
    }
  }
  return parents;
}

function overlayAnchorPlacement(
  root: NativeOverlayEntry,
  entriesBySemantic: ReadonlyMap<string, NativeOverlayEntry>,
  placementsByNative: ReadonlyMap<string, NativeInteractionGeometry["placements"][number]>,
): NativeInteractionGeometry["placements"][number] | undefined {
  const anchorId = root.node.anchorId;
  if (anchorId === undefined) return undefined;
  const anchor = entriesBySemantic.get(anchorId);
  if (anchor === undefined) {
    throw new Error(`native overlay ${root.node.id} references a missing anchor ${anchorId}`);
  }
  const placement = placementsByNative.get(anchor.handle.node.toString(10));
  if (placement === undefined) {
    throw new Error(`native overlay anchor ${anchorId} is missing natural geometry`);
  }
  return placement;
}

function overlayOrigin(
  anchor: NativeInteractionGeometry["placements"][number] | undefined,
  width: number,
  height: number,
  columns: number,
  rows: number,
): Readonly<{ readonly x: number; readonly y: number }> {
  const x = anchor?.rect.column ?? 0;
  const y = anchor === undefined ? 0 : anchor.rect.row + anchor.rect.height + 1;
  return Object.freeze({
    x: clampOverlayCoordinate(x, width, columns),
    y: clampOverlayCoordinate(y, height, rows),
  });
}

function clampOverlayCoordinate(origin: number, size: number, viewport: number): number {
  const maximum = Math.max(0, viewport - size);
  return Math.min(Math.max(0, origin), maximum);
}

function overlayLayer(layer: string): number {
  switch (layer) {
    case "chrome":
      return 0;
    case "popover":
      return 1;
    case "modal":
      return 2;
    case "system":
      return 3;
    default:
      return 1;
  }
}

function allocateOverlayIdentity(occupied: ReadonlySet<bigint>, candidate: bigint): bigint {
  let next = candidate;
  while (next > 0n && occupied.has(next)) next -= 1n;
  if (next === 0n) throw new Error("native overlay identity space is exhausted");
  return next;
}

function boundedCoordinate(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error("native overlay coordinate is not an integer");
  if (value < -2_147_483_648 || value > 2_147_483_647) {
    throw new Error("native overlay coordinate exceeds the signed 32-bit range");
  }
  return value;
}

function nativeChildIdentity(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeURIComponent(child.key)}`}`;
}

export function hideNativeOverlayRoots(root: UIElement): UIElement {
  const visit = (element: UIElement): UIElement => {
    const children = element.children.map(visit);
    const props =
      element.kind === "overlay"
        ? Object.freeze({ ...element.props, style: hiddenNativeOverlayStyle(element.props.style) })
        : element.props;
    if (
      props === element.props &&
      children.every((child, index) => child === element.children[index])
    ) {
      return element;
    }
    return Object.freeze({ ...element, props, children: Object.freeze(children) });
  };
  return visit(root);
}

function hiddenNativeOverlayStyle(value: UIElement["props"][string]): UIElement["props"][string] {
  const source = isUIPropRecord(value) ? value : {};
  const layout = isUIPropRecord(source.layout) ? source.layout : {};
  return Object.freeze({
    ...source,
    layout: Object.freeze({
      ...layout,
      width: Object.freeze({ kind: "cells", value: 0 }),
      height: Object.freeze({ kind: "cells", value: 0 }),
      overflow: "clip",
    }),
  });
}

function isUIPropRecord(
  value: UIElement["props"][string] | undefined,
): value is Readonly<Record<string, UIElement["props"][string]>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

export function normalizeNativeOverlayCommit(
  source: NativeAppliedCommit,
  plan: NativeOverlayPlan,
): NativeAppliedCommit {
  const geometry = source.geometry;
  if (geometry === undefined) {
    throw new Error("native overlay commit is missing geometry evidence");
  }
  const placements = geometry.placements
    .filter((placement) => !plan.retainedNativeNodes.has(placement.nativeNode))
    .map((placement) => {
      const binding = plan.bindings.get(placement.nativeNode);
      if (binding === undefined) return placement;
      return Object.freeze({
        ...placement,
        node: binding.semanticNode,
        nativeNode: binding.nativeNode,
        generation: binding.generation,
        owner: binding.semanticOwner,
        nativeOwner: binding.nativeOwner,
      });
    });
  const normalizedGeometry = Object.freeze({
    ...geometry,
    placements: Object.freeze(placements),
    ...(geometry.hitRegions === undefined
      ? {}
      : { hitRegions: normalizeNativeOverlayHitRegions(geometry, placements, plan) }),
  });
  return Object.freeze({ ...source, geometry: normalizedGeometry });
}

function normalizeNativeOverlayHitRegions(
  source: NativeInteractionGeometry,
  normalizedPlacements: readonly NativeInteractionGeometry["placements"][number][],
  plan: NativeOverlayPlan,
): readonly NativeGeometryHitRegion[] {
  const paintOrder = nativePaintOrder(source.placements);
  const normalizedByNode = new Map(
    normalizedPlacements.map((placement) => [placement.node, placement] as const),
  );
  return (source.hitRegions ?? []).flatMap((region) => {
    const placement = paintOrder.get(region.paintOrder);
    if (placement !== undefined && plan.retainedNativeNodes.has(placement.nativeNode)) return [];
    const binding = placement === undefined ? undefined : plan.bindings.get(placement.nativeNode);
    if (binding === undefined) return [region];
    const targetPlacement = normalizedByNode.get(binding.semanticNode);
    const ownerPlacement =
      binding.semanticOwner === null
        ? targetPlacement
        : normalizedByNode.get(binding.semanticOwner);
    const target = Object.freeze({
      node: binding.semanticNode,
      generation: binding.generation,
      nativeNode: binding.nativeNode,
    });
    const owner = Object.freeze({
      node: binding.semanticOwner ?? binding.semanticNode,
      generation:
        ownerPlacement?.generation ??
        (binding.semanticOwner === null ? binding.generation : binding.ownerGeneration),
      nativeNode: binding.nativeOwner ?? binding.nativeNode,
    });
    return [
      Object.freeze({
        ...region,
        target,
        owner,
        ...(ownerPlacement === undefined || ownerPlacement.clippedRect === null
          ? {}
          : { ownerSpan: ownerPlacement.clippedRect }),
      }),
    ];
  });
}

function nativePaintOrder(
  placements: readonly NativeInteractionGeometry["placements"][number][],
): ReadonlyMap<number, NativeInteractionGeometry["placements"][number]> {
  const ordered = placements
    .map((placement, index) => ({ index, placement }))
    .toSorted(
      (left, right) =>
        left.placement.zIndex - right.placement.zIndex ||
        left.placement.sourceOrder - right.placement.sourceOrder ||
        left.index - right.index,
    );
  return new Map(ordered.map(({ placement }, index) => [index, placement] as const));
}
