import type { SceneSnapshot } from "@sytui/spec";

import type { SliceHandle } from "./mutation-slice.ts";
import { childIdentityFor } from "./child-identity.ts";
import type { UIElement, UIPropValue } from "./types.ts";

const MAX_NATIVE_OVERLAYS = 65_536;
const NATIVE_SYNTHETIC_ROOT = (1n << 64n) - 1n;
const OVERLAY_GAP = 1;

/** Host-neutral explicit overlay placement admitted with a native commit. */
export interface NativeOverlayDescriptor {
  readonly kind: "retained";
  readonly id: string;
  readonly owner: string;
  readonly x: number;
  readonly y: number;
  readonly zIndex: number;
  /** Native retained overlay root; Rust owns translated clipping and scroll geometry. */
  readonly retainedRoot: string;
  /** Explicit stacking evidence identifying a passive backdrop. */
  readonly backdrop: boolean;
}

export interface NativeOverlayGeometryRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeOverlayGeometrySize {
  readonly width: number;
  readonly height: number;
}

export interface NativeOverlayGeometryScroll {
  readonly columns: number;
  readonly rows: number;
}

export interface NativeOverlayGeometryWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

export interface NativeOverlayGeometryPlacement {
  readonly node: string;
  readonly generation: string;
  readonly owner: string | null;
  readonly nativeNode: string;
  readonly nativeOwner: string | null;
  readonly rect: NativeOverlayGeometryRect;
  readonly contentRect: NativeOverlayGeometryRect;
  readonly clippedRect: NativeOverlayGeometryRect | null;
  readonly scrollExtent: NativeOverlayGeometrySize;
  readonly scrollOffset: NativeOverlayGeometryScroll;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly backdrop?: boolean;
  /** Generation-bound modal scope emitted by the native commit. */
  readonly modalScope?: NativeOverlayGeometryTarget | null;
  readonly visibleChildAnchor?: Readonly<{
    readonly child: NativeOverlayGeometryTarget;
    readonly intraChildRow: number;
    readonly viewportRow: number;
  }> | null;
}

export interface NativeOverlayGeometryTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

export interface NativeOverlayGeometryHitRegion {
  readonly target: NativeOverlayGeometryTarget;
  readonly owner: NativeOverlayGeometryTarget;
  readonly rect: NativeOverlayGeometryRect;
  readonly clipRect: NativeOverlayGeometryRect | null;
  readonly ownerSpan: NativeOverlayGeometryRect | null;
  readonly scrollOffset: NativeOverlayGeometryScroll;
  readonly visible: boolean;
  readonly paintOrder: number;
  readonly backdrop?: boolean;
}

export interface NativeOverlayGeometry {
  readonly geometryHash: string;
  readonly witness?: NativeOverlayGeometryWitness;
  readonly activeConditions?: readonly string[];
  readonly placements: readonly NativeOverlayGeometryPlacement[];
  readonly hitRegions?: readonly NativeOverlayGeometryHitRegion[];
}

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
  readonly applied: Readonly<{ readonly geometry?: NativeOverlayGeometry }>;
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
  readonly overlays: readonly NativeOverlayDescriptor[];
  readonly bindings: ReadonlyMap<string, NativeOverlayBinding>;
  readonly retainedNativeNodes: ReadonlySet<string>;
}

export function resolveNativeElement(request: NativeOverlayRequest): UIElement {
  const element = request.nativeRoot ?? request.element ?? request.rendered?.element;
  if (element === undefined) {
    throw new Error("native overlay planning requires a semantic element and scene");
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
    throw new Error("native overlay planning requires a semantic element and scene");
  }
  const element = resolveNativeElement(request);
  if (!containsNativeOverlay(element)) return null;
  const geometry = natural.applied.geometry;
  if (geometry === undefined) {
    throw new Error("native overlay planning requires natural geometry evidence");
  }
  const columns = geometry.witness?.columns ?? request.viewport.columns;
  const rows = geometry.witness?.rows ?? request.viewport.rows;
  const syntheticNodeIds = request.syntheticNodeIds ?? new Set<string>();
  const entries = collectNativeOverlayEntries(element, scene, syntheticNodeIds, admitted.handles);
  const roots = entries.filter((entry) => entry.element.kind === "overlay");
  if (roots.length === 0) return null;
  validateStackingEvidence(entries);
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
  const overlays: NativeOverlayDescriptor[] = [];

  const origins = resolveNativeOverlayOrigins(
    roots,
    entriesBySemantic,
    parentBySemantic,
    placementsByNative,
    columns,
    rows,
  );
  for (const root of roots) {
    const rootOrigin = origins.get(root.identity);
    if (rootOrigin === undefined) throw new Error("native overlay origin is unresolved");
    const layer = overlayLayer(
      root.node.props.kind === "overlay" ? root.node.props.layer : "popover",
    );
    const rootEntries = entriesByOverlayRoot.get(root.identity) ?? [];
    const retainedRoot = root.handle.node.toString(10);
    for (const entry of paintOrderedOverlayEntries(root, rootEntries, parentBySemantic)) {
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
      const descriptor = Object.freeze({
        kind: "retained" as const,
        id: id.toString(10),
        owner: entry.handle.node.toString(10),
        x: boundedCoordinate(rootOrigin.x),
        y: boundedCoordinate(rootOrigin.y),
        zIndex: layer,
        retainedRoot,
        backdrop: isOverlayBackdrop(entry, root, parentBySemantic),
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

function paintOrderedOverlayEntries(
  root: NativeOverlayEntry,
  entries: readonly NativeOverlayEntry[],
  parentBySemantic: ReadonlyMap<string, string | null>,
): readonly NativeOverlayEntry[] {
  const backdrops = entries.filter((entry) => isOverlayBackdrop(entry, root, parentBySemantic));
  if (backdrops.length === 0) return entries;
  if (backdrops.length > 1) {
    throw new Error(`native overlay ${root.node.id} has multiple backdrop entries`);
  }
  const backdropIdentities = new Set(backdrops.map((entry) => entry.identity));
  return [
    ...entries.filter((entry) => entry.identity === root.identity),
    ...backdrops,
    ...entries.filter(
      (entry) => entry.identity !== root.identity && !backdropIdentities.has(entry.identity),
    ),
  ];
}

function validateStackingEvidence(entries: readonly NativeOverlayEntry[]): void {
  for (const entry of entries) {
    const stacking = entry.element.props.stacking;
    if (stacking !== undefined && stacking !== "content" && stacking !== "backdrop") {
      throw new Error(`native overlay ${entry.node.id} has invalid stacking evidence`);
    }
    if (stacking === "backdrop" && entry.overlayRootIdentity === null) {
      throw new Error(`native overlay ${entry.node.id} backdrop evidence is outside an overlay`);
    }
  }
}

function isOverlayBackdrop(
  entry: NativeOverlayEntry,
  root: NativeOverlayEntry,
  parentBySemantic: ReadonlyMap<string, string | null>,
): boolean {
  const stacking = entry.element.props.stacking;
  if (stacking === undefined || stacking === "content") return false;
  if (stacking !== "backdrop") {
    throw new Error(`native overlay ${entry.node.id} has invalid stacking evidence`);
  }
  if (
    entry.identity === root.identity ||
    entry.element.kind === "overlay" ||
    parentBySemantic.get(entry.node.id) !== root.node.id
  ) {
    throw new Error(`native overlay ${entry.node.id} backdrop evidence is not a direct child`);
  }
  if (entry.node.style.interaction.focusable) {
    throw new Error(`native overlay ${entry.node.id} backdrop must be non-focusable`);
  }
  return true;
}

function groupOverlayEntries(
  entries: readonly NativeOverlayEntry[],
): ReadonlyMap<string, readonly NativeOverlayEntry[]> {
  const grouped = new Map<string, NativeOverlayEntry[]>();
  for (const entry of entries) {
    const rootIdentity = entry.overlayRootIdentity;
    if (rootIdentity === null) continue;
    const group = grouped.get(rootIdentity);
    if (group === undefined) grouped.set(rootIdentity, [entry]);
    else group.push(entry);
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
      visit(child, childIdentityFor(identity, child, index), nextOverlayRoot);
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

type NativeOverlayOrigin = Readonly<{ readonly x: number; readonly y: number }>;
type OverlayOriginPlacement = Pick<NativeOverlayGeometryPlacement, "rect">;
type OverlayPlacementLookup = (entry: NativeOverlayEntry) => OverlayOriginPlacement | undefined;

function resolveNativeOverlayOrigins(
  roots: readonly NativeOverlayEntry[],
  entries: ReadonlyMap<string, NativeOverlayEntry>,
  parents: ReadonlyMap<string, string | null>,
  placements: ReadonlyMap<string, NativeOverlayGeometryPlacement>,
  columns: number,
  rows: number,
): ReadonlyMap<string, NativeOverlayOrigin> {
  const byIdentity = new Map(roots.map((root) => [root.identity, root] as const));
  const origins = new Map<string, NativeOverlayOrigin>();
  const active = new Set<string>();
  const placementFor: OverlayPlacementLookup = (entry) => {
    const natural = placements.get(entry.handle.node.toString(10));
    if (natural === undefined || entry.overlayRootIdentity === null) return natural;
    const owner = byIdentity.get(entry.overlayRootIdentity);
    const origin = origins.get(entry.overlayRootIdentity);
    const ownerPlacement =
      owner === undefined ? undefined : placements.get(owner.handle.node.toString(10));
    if (origin === undefined || ownerPlacement === undefined)
      throw new Error("native overlay origin dependency is unresolved");
    return {
      rect: {
        ...natural.rect,
        column: natural.rect.column + origin.x - ownerPlacement.rect.column,
        row: natural.rect.row + origin.y - ownerPlacement.rect.row,
      },
    };
  };
  // Resolve dependencies without recursive calls or changing overlay paint order.
  for (const root of roots) {
    const pending = [{ root, finish: false }];
    while (pending.length > 0) {
      const step = pending.pop();
      if (step === undefined || origins.has(step.root.identity)) continue;
      if (step.finish) {
        const natural = placements.get(step.root.handle.node.toString(10));
        if (natural === undefined)
          throw new Error(`native overlay ${step.root.node.id} is missing natural geometry`);
        const origin =
          relativeOverlayOrigin(
            step.root,
            parents,
            entries,
            placementFor,
            natural.rect.width,
            natural.rect.height,
            columns,
            rows,
          ) ??
          overlayOrigin(
            overlayAnchorPlacement(step.root, entries, placementFor),
            natural.rect.width,
            natural.rect.height,
            columns,
            rows,
          );
        origins.set(step.root.identity, origin);
        active.delete(step.root.identity);
        continue;
      }
      if (active.has(step.root.identity))
        throw new Error("native overlay origin dependencies contain a cycle");
      active.add(step.root.identity);
      pending.push({ root: step.root, finish: true });
      const props = step.root.element.props;
      const relative =
        props.placementColumn !== undefined ||
        props.placementRow !== undefined ||
        props.placementRight !== undefined ||
        props.placementBottom !== undefined;
      const anchor =
        relative || step.root.node.anchorId === undefined
          ? undefined
          : entries.get(step.root.node.anchorId);
      const parentId = parents.get(step.root.node.id);
      const parent =
        relative && parentId !== undefined && parentId !== null ? entries.get(parentId) : undefined;
      for (const dependency of [anchor, parent]) {
        const identity = dependency?.overlayRootIdentity;
        const dependencyRoot =
          identity === undefined || identity === null ? undefined : byIdentity.get(identity);
        if (dependencyRoot !== undefined) pending.push({ root: dependencyRoot, finish: false });
      }
    }
  }
  return origins;
}

function overlayAnchorPlacement(
  root: NativeOverlayEntry,
  entriesBySemantic: ReadonlyMap<string, NativeOverlayEntry>,
  placementFor: OverlayPlacementLookup,
): OverlayOriginPlacement | undefined {
  const anchorId = root.node.anchorId;
  if (anchorId === undefined) return undefined;
  const anchor = entriesBySemantic.get(anchorId);
  if (anchor === undefined) {
    throw new Error(`native overlay ${root.node.id} references a missing anchor ${anchorId}`);
  }
  const placement = placementFor(anchor);
  if (placement === undefined) {
    throw new Error(`native overlay anchor ${anchorId} is missing natural geometry`);
  }
  return placement;
}

function overlayOrigin(
  anchor: OverlayOriginPlacement | undefined,
  width: number,
  height: number,
  columns: number,
  rows: number,
): Readonly<{ readonly x: number; readonly y: number }> {
  const x = anchor?.rect.column ?? 0;
  const below = anchor === undefined ? 0 : anchor.rect.row + anchor.rect.height + OVERLAY_GAP;
  const above = anchor === undefined ? 0 : anchor.rect.row - height - OVERLAY_GAP;
  const preferredY =
    anchor === undefined
      ? below
      : fitsOverlayCoordinate(below, height, rows)
        ? below
        : fitsOverlayCoordinate(above, height, rows)
          ? above
          : below; // Oversized surfaces clamp to the nearest visible origin.
  return Object.freeze({
    x: clampOverlayCoordinate(x, width, columns),
    y: clampOverlayCoordinate(preferredY, height, rows),
  });
}

function relativeOverlayOrigin(
  root: NativeOverlayEntry,
  parentBySemantic: ReadonlyMap<string, string | null>,
  entriesBySemantic: ReadonlyMap<string, NativeOverlayEntry>,
  placementFor: OverlayPlacementLookup,
  width: number,
  height: number,
  columns: number,
  rows: number,
): Readonly<{ readonly x: number; readonly y: number }> | undefined {
  const column = relativePlacementOffset(root.element.props.placementColumn);
  const row = relativePlacementOffset(root.element.props.placementRow);
  const right = relativePlacementOffset(root.element.props.placementRight);
  const bottom = relativePlacementOffset(root.element.props.placementBottom);
  if (column !== undefined && right !== undefined) {
    throw new Error(
      "native overlay relative placement cannot combine placementColumn and placementRight",
    );
  }
  if (row !== undefined && bottom !== undefined) {
    throw new Error(
      "native overlay relative placement cannot combine placementRow and placementBottom",
    );
  }
  if (column === undefined && row === undefined && right === undefined && bottom === undefined) {
    return undefined;
  }
  const ownerId = parentBySemantic.get(root.node.id);
  const owner =
    ownerId === undefined || ownerId === null ? undefined : entriesBySemantic.get(ownerId);
  const placement =
    ownerId === null
      ? { rect: { column: 0, row: 0, width: columns, height: rows } }
      : owner === undefined
        ? undefined
        : placementFor(owner);
  if (placement === undefined) {
    throw new Error("native overlay relative placement requires retained owner geometry");
  }
  return Object.freeze({
    x: clampOverlayCoordinate(
      trailingOverlayOrigin(placement.rect.column, placement.rect.width, width, column, right),
      width,
      columns,
    ),
    y: clampOverlayCoordinate(
      trailingOverlayOrigin(placement.rect.row, placement.rect.height, height, row, bottom),
      height,
      rows,
    ),
  });
}

function relativePlacementOffset(value: UIPropValue | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("native overlay relative placement must use non-negative integer cells");
  }
  return value;
}

function trailingOverlayOrigin(
  ownerOrigin: number,
  ownerSize: number,
  overlaySize: number,
  leading: number | undefined,
  trailing: number | undefined,
): number {
  return trailing === undefined
    ? ownerOrigin + (leading ?? 0)
    : ownerOrigin + ownerSize - overlaySize - trailing;
}

/** Prefer the side below the anchor, then flip above before clamping. */
function fitsOverlayCoordinate(origin: number, size: number, viewport: number): boolean {
  return origin >= 0 && size >= 0 && viewport >= size && origin <= viewport - size;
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

/** Replace natural overlay-source placements with the explicit solved entries. */
export function normalizeNativeOverlayGeometry<T extends NativeOverlayGeometry>(
  source: T,
  plan: NativeOverlayPlan,
): T {
  const anchors = new Map<
    string,
    NonNullable<NativeOverlayGeometryPlacement["visibleChildAnchor"]>
  >();
  for (const placement of source.placements) {
    const anchor = placement.visibleChildAnchor;
    if (!placement.isOverlay && anchor !== undefined && anchor !== null) {
      anchors.set(placement.nativeNode, anchor);
    }
  }
  const placements = source.placements
    .filter((placement) => !plan.retainedNativeNodes.has(placement.nativeNode))
    .map((placement) => {
      const binding = plan.bindings.get(placement.nativeNode);
      if (binding === undefined) return placement;
      const anchor = anchors.get(binding.nativeNode);
      return Object.freeze({
        ...placement,
        node: binding.semanticNode,
        nativeNode: binding.nativeNode,
        generation: binding.generation,
        owner: binding.semanticOwner,
        nativeOwner: binding.nativeOwner,
        ...(anchor === undefined ? {} : { visibleChildAnchor: anchor }),
      });
    });
  return Object.freeze({
    ...source,
    placements: Object.freeze(placements),
    ...(source.hitRegions === undefined
      ? {}
      : { hitRegions: normalizeNativeOverlayHitRegions(source, placements, plan) }),
  });
}

function normalizeNativeOverlayHitRegions(
  source: NativeOverlayGeometry,
  normalizedPlacements: readonly NativeOverlayGeometryPlacement[],
  plan: NativeOverlayPlan,
): readonly NativeOverlayGeometryHitRegion[] {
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
      nativeNode:
        binding.semanticOwner === null
          ? binding.nativeNode
          : (binding.nativeOwner ?? binding.nativeNode),
    });
    return [
      Object.freeze({
        ...region,
        target,
        owner,
        paintOrder: targetPlacement?.sourceOrder ?? region.paintOrder,
        ...(ownerPlacement === undefined || ownerPlacement.clippedRect === null
          ? {}
          : { ownerSpan: ownerPlacement.clippedRect }),
      }),
    ];
  });
}

function nativePaintOrder(
  placements: readonly NativeOverlayGeometryPlacement[],
): ReadonlyMap<number, NativeOverlayGeometryPlacement> {
  const modalGroupOrder = new Map<string, number>();
  for (const placement of placements) {
    const scope = placement.modalScope;
    if (scope === undefined || scope === null) continue;
    const current = modalGroupOrder.get(scope.nativeNode);
    if (current === undefined || placement.sourceOrder < current) {
      modalGroupOrder.set(scope.nativeNode, placement.sourceOrder);
    }
  }
  const ordered = placements
    .map((placement, index) => ({ index, placement }))
    .toSorted(
      (left, right) =>
        left.placement.zIndex - right.placement.zIndex ||
        (left.placement.zIndex === 2 ? modalGroupOrderFor(left.placement, modalGroupOrder) : 0) -
          (right.placement.zIndex === 2
            ? modalGroupOrderFor(right.placement, modalGroupOrder)
            : 0) ||
        Number(!(left.placement.backdrop ?? false)) -
          Number(!(right.placement.backdrop ?? false)) ||
        left.placement.sourceOrder - right.placement.sourceOrder ||
        left.index - right.index,
    );
  return new Map(ordered.map(({ placement }, index) => [index, placement] as const));
}

function modalGroupOrderFor(
  placement: NativeOverlayGeometryPlacement,
  groups: ReadonlyMap<string, number>,
): number {
  const scope = placement.modalScope;
  return scope === undefined || scope === null
    ? placement.sourceOrder
    : (groups.get(scope.nativeNode) ?? placement.sourceOrder);
}
