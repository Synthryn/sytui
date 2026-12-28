import type {
  NativeOverlayDescriptor,
  NativeOverlayGeometryPlacement,
  NativeOverlayNaturalCommit,
  NativeOverlayPlan,
  SliceHandle,
} from "./jsx/index.ts";
import type { DirectInstance } from "./react/index.ts";
import { isFocusable } from "./direct-interaction-props.ts";
import {
  type PlacementSide,
  arrowCell,
  parsePlacement,
  placeOverlay,
  placedSide,
  type PlacementRect,
} from "./overlay-placement.ts";

/** The direct React tree's overlays: every emitted `overlay` element and the anchors they name. */
export interface DirectOverlays {
  readonly roots: Iterable<DirectInstance>;
  /** Native handle by `id` prop, which `anchorId` resolves through. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
  /** The host's scroll requests so far; a plan made before one has the anchors in the wrong place. */
  readonly scrollRequests: number;
}

type Binding = NonNullable<ReturnType<NativeOverlayPlan["bindings"]["get"]>>;

/** Descriptor ids count down from here: node ids count up from 1. */
const FIRST_DIRECT_OVERLAY_ID = 1n << 63n;
const MAX_OVERLAYS = 65_536;
const ROOT_TYPE = "#root";

/** The props whose change moves an overlay: the host replans only when this key differs. */
export function directOverlaysKey(overlays: DirectOverlays): string {
  const parts: string[] = [String(overlays.scrollRequests)];
  for (const root of orderedRoots(overlays.roots)) {
    const props = root.props;
    parts.push(
      [
        root.handle.node,
        props.layer,
        props.anchorId,
        props.placement,
        props.offset,
        props.crossOffset,
        props.shouldFlip,
        props.containerPadding,
        props.placementColumn,
        props.placementRow,
        props.placementRight,
        props.placementBottom,
        props.invokerId,
        typeof props.anchorId === "string" ? overlays.handles.get(props.anchorId)?.node : undefined,
      ].join(","),
    );
  }
  return parts.join(";");
}

/**
 * The two-phase native overlay plan of the direct tree's overlays, from the geometry the natural
 * commit reported: every node under an overlay root gets a retained descriptor at the root's solved
 * origin, which is the anchor-relative placement (`placeOverlay`) or the owner-relative
 * `placement*` offsets. Null when the tree holds no overlay.
 */
export function planDirectOverlays(
  overlays: DirectOverlays,
  natural: NativeOverlayNaturalCommit,
): NativeOverlayPlan | null {
  if (orderedRoots(overlays.roots).length === 0) return null;
  const geometry = natural.applied.geometry;
  if (geometry === undefined) {
    throw new Error("native overlay planning requires natural geometry evidence");
  }
  const columns = geometry.witness.columns;
  const rows = geometry.witness.rows;
  const placements = new Map(
    geometry.placements.map((placement) => [placement.nativeNode, placement] as const),
  );
  // The plan runs after the commit that reported the geometry, and React may have mounted more
  // nodes since (a windowed list scrolling, a popup growing): those are not in this commit, so
  // they join the plan of the commit that carries them.
  const groups = orderedRoots(overlays.roots)
    .filter((root) => placements.has(root.handle.node.toString(10)))
    .map((root) => {
      const group = collectGroup(root);
      return {
        ...group,
        entries: group.entries.filter((entry) => placements.has(entry.handle.node.toString(10))),
      };
    });
  const groupOfNode = new Map<string, Group>();
  for (const group of groups) {
    for (const entry of group.entries) groupOfNode.set(entry.handle.node.toString(10), group);
  }

  const origins = new Map<Group, { readonly x: number; readonly y: number }>();
  const resolving = new Set<Group>();
  const naturalOf = (instance: DirectInstance): NativeOverlayGeometryPlacement => {
    const placement = placements.get(instance.handle.node.toString(10));
    if (placement === undefined) {
      throw new Error(`native overlay node ${instance.handle.node} is missing natural geometry`);
    }
    return placement;
  };
  /** A node's rectangle as the plan will place it: inside another overlay it moves with that overlay's origin. */
  const rectOf = (node: string): PlacementRect | undefined => {
    const placement = placements.get(node);
    if (placement === undefined) return undefined;
    const group = groupOfNode.get(node);
    if (group === undefined) return placement.rect;
    const origin = originOf(group);
    const own = naturalOf(group.root);
    return {
      ...placement.rect,
      column: placement.rect.column + origin.x - own.rect.column,
      row: placement.rect.row + origin.y - own.rect.row,
    };
  };
  /** Whether a node is inside its scroll containers' clip; overlays leave with a clipped owner or anchor. */
  const isVisible = (node: string): boolean =>
    groupOfNode.has(node) || placements.get(node)?.visible !== false;
  const originOf = (group: Group): { readonly x: number; readonly y: number } => {
    const known = origins.get(group);
    if (known !== undefined) return known;
    if (resolving.has(group)) {
      throw new Error("native overlay origin dependencies contain a cycle");
    }
    resolving.add(group);
    const origin = solveOrigin(
      group,
      naturalOf(group.root).rect,
      columns,
      rows,
      rectOf,
      isVisible,
      overlays,
    );
    resolving.delete(group);
    origins.set(group, origin);
    return origin;
  };

  const descriptors: NativeOverlayDescriptor[] = [];
  const bindings = new Map<string, Binding>();
  const retained = new Set<string>();
  let nextId = FIRST_DIRECT_OVERLAY_ID;
  for (const group of groups) {
    const origin = originOf(group);
    const retainedRoot = group.root.handle.node.toString(10);
    for (const entry of group.entries) {
      const node = entry.handle.node.toString(10);
      const placement = naturalOf(entry);
      const parent = nativeParent(entry);
      const owner = parent.handle.node.toString(10);
      const id = (nextId--).toString(10);
      bindings.set(
        id,
        Object.freeze({
          semanticNode: node,
          semanticOwner: parent.type === ROOT_TYPE ? null : owner,
          nativeNode: node,
          generation: placement.generation,
          nativeOwner: owner,
          ownerGeneration: placements.get(owner)?.generation ?? "1",
        }),
      );
      descriptors.push(
        Object.freeze({
          kind: "retained" as const,
          id,
          owner: node,
          x: origin.x,
          y: origin.y,
          zIndex: group.layer,
          retainedRoot,
          backdrop: entry === group.backdrop,
        }),
      );
      retained.add(node);
      if (descriptors.length > MAX_OVERLAYS) {
        throw new Error("native overlay count exceeds the bounded overlay limit");
      }
    }
  }
  return Object.freeze({
    overlays: Object.freeze(descriptors),
    bindings,
    retainedNativeNodes: retained,
  });
}

/** One overlay root and the native nodes that belong to it, in paint order (root, backdrop, content). */
interface Group {
  readonly root: DirectInstance;
  readonly entries: readonly DirectInstance[];
  readonly backdrop: DirectInstance | null;
  /** Native layer: the root's own, raised to the highest layer of an overlay it sits in. */
  readonly layer: number;
}

function collectGroup(root: DirectInstance): Group {
  const content: DirectInstance[] = [];
  let backdrop: DirectInstance | null = null;
  const visit = (instance: DirectInstance): void => {
    for (const child of instance.children) {
      if (child.hidden) continue;
      if (child.kind === "scope") {
        visit(child);
        continue;
      }

      // A nested overlay is its own group.
      if (child.kind === "overlay") continue;
      const stacking = child.props.stacking;
      if (stacking !== undefined && stacking !== "content" && stacking !== "backdrop") {
        throw new Error(`native overlay ${child.handle.node} has invalid stacking evidence`);
      }
      if (stacking === "backdrop") {
        if (nativeParent(child) !== root) {
          throw new Error(
            `native overlay ${child.handle.node} backdrop evidence is not a direct child`,
          );
        }
        if (isFocusable(child)) {
          throw new Error(`native overlay ${child.handle.node} backdrop must be non-focusable`);
        }
        if (backdrop !== null) {
          throw new Error(`native overlay ${root.handle.node} has multiple backdrop entries`);
        }
        backdrop = child;
      } else content.push(child);
      visit(child);
    }
  };
  // The backdrop's own subtree paints with the content: only the backdrop node itself leads.
  visit(root);
  const entries = [root, ...(backdrop === null ? [] : [backdrop]), ...content];
  let layer = layerOf(root);
  for (let at = nativeParent(root); at.type !== ROOT_TYPE; at = nativeParent(at)) {
    if (at.kind === "overlay") layer = Math.max(layer, layerOf(at));
  }
  return { root, entries, backdrop, layer };
}

/** The element's nearest ancestor that has a native node. */
function nativeParent(instance: DirectInstance): DirectInstance {
  let at = instance.parent;
  while (at !== null && at.kind === "scope") at = at.parent;
  if (at === null) throw new Error("native overlay element is detached from the tree");
  return at;
}

function layerOf(root: DirectInstance): number {
  switch (root.props.layer) {
    case "chrome":
      return 0;
    case "modal":
      return 2;
    case "system":
      return 3;
    default:
      return 1;
  }
}

/** When each shown overlay root opened: roots that open together share a number, and a root forgets it while detached or hidden. */
const openedAt = new WeakMap<DirectInstance, number>();
let openings = 0;

/**
 * Emitted overlay roots that are attached and shown, in paint order: the order they opened in, so
 * that a confirm opened from a dialog is above it wherever it sits in the tree. Roots that opened
 * together keep tree order, which puts a parent below its child.
 */
function orderedRoots(roots: Iterable<DirectInstance>): DirectInstance[] {
  const shown: {
    readonly root: DirectInstance;
    readonly path: readonly number[];
    readonly opened: number;
  }[] = [];
  openings += 1;
  for (const root of roots) {
    const path = pathOf(root);
    if (path === null) {
      openedAt.delete(root);
      continue;
    }
    const opened = openedAt.get(root) ?? openings;
    openedAt.set(root, opened);
    shown.push({ root, path, opened });
  }
  shown.sort((a, b) => {
    if (a.opened !== b.opened) return a.opened - b.opened;
    for (let index = 0; index < Math.min(a.path.length, b.path.length); index += 1) {
      const delta = (a.path[index] ?? 0) - (b.path[index] ?? 0);
      if (delta !== 0) return delta;
    }
    return a.path.length - b.path.length;
  });
  return shown.map(({ root }) => root);
}

/** Child indices from the container down to `instance`; null when it is detached, hidden or not emitted. */
function pathOf(instance: DirectInstance): readonly number[] | null {
  const path: number[] = [];
  let at = instance;
  while (at.type !== ROOT_TYPE) {
    const parent = at.parent;
    if (parent === null || at.hidden || !at.emitted) return null;
    path.push(parent.children.indexOf(at));
    at = parent;
  }
  return path.toReversed();
}

const GAP_STEP: Readonly<Record<PlacementSide, readonly [number, number]>> = {
  bottom: [0, -1],
  top: [0, 1],
  right: [-1, 0],
  left: [1, 0],
};

function cells(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError(`native overlay ${name} must be an integer number of cells`);
  }
  return value;
}

function relativeCells(value: unknown): number | undefined {
  const offset = cells(value, "relative placement");
  if (offset !== undefined && offset < 0) {
    throw new TypeError("native overlay relative placement must use non-negative integer cells");
  }
  return offset;
}

function trailingOrigin(
  ownerOrigin: number,
  ownerSize: number,
  size: number,
  leading: number | undefined,
  trailing: number | undefined,
): number {
  return trailing === undefined
    ? ownerOrigin + (leading ?? 0)
    : ownerOrigin + ownerSize - size - trailing;
}

function clamp(origin: number, size: number, limit: number): number {
  return Math.min(Math.max(0, origin), Math.max(0, limit - size));
}

/** Where a root's border box goes: owner-relative `placement*` offsets, else next to its anchor, else the viewport origin. */
function solveOrigin(
  group: Group,
  natural: PlacementRect,
  columns: number,
  rows: number,
  rectOf: (node: string) => PlacementRect | undefined,
  isVisible: (node: string) => boolean,
  overlays: DirectOverlays,
): { readonly x: number; readonly y: number } {
  // Like an absolutely positioned child of a scroll container: scrolled out with its owner or
  // anchor, an overlay is parked outside the viewport instead of clamped onto the screen.
  const offscreen = { x: columns, y: rows };
  const props = group.root.props;
  if (props.arrow === true) {
    return solveArrowOrigin(group.root, { columns, rows }, rectOf, isVisible, overlays);
  }
  const column = relativeCells(props.placementColumn);
  const row = relativeCells(props.placementRow);
  const right = relativeCells(props.placementRight);
  const bottom = relativeCells(props.placementBottom);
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
  const { width, height } = natural;
  if (column !== undefined || row !== undefined || right !== undefined || bottom !== undefined) {
    const owner = nativeParent(group.root);
    const rect =
      owner.type === ROOT_TYPE
        ? { column: 0, row: 0, width: columns, height: rows }
        : rectOf(owner.handle.node.toString(10));
    if (rect === undefined) {
      throw new Error("native overlay relative placement requires retained owner geometry");
    }
    if (owner.type !== ROOT_TYPE && !isVisible(owner.handle.node.toString(10))) return offscreen;
    return {
      x: clamp(trailingOrigin(rect.column, rect.width, width, column, right), width, columns),
      y: clamp(trailingOrigin(rect.row, rect.height, height, row, bottom), height, rows),
    };
  }
  const anchorId = props.anchorId;
  if (anchorId === undefined) return { x: clamp(0, width, columns), y: clamp(0, height, rows) };
  const anchor = typeof anchorId === "string" ? overlays.handles.get(anchorId) : undefined;
  if (anchor === undefined) {
    throw new Error(
      `native overlay ${group.root.handle.node} references a missing anchor ${JSON.stringify(anchorId)}`,
    );
  }
  const trigger = rectOf(anchor.node.toString(10));
  if (trigger === undefined) {
    throw new Error(
      `native overlay anchor ${JSON.stringify(anchorId)} is missing natural geometry`,
    );
  }
  if (!isVisible(anchor.node.toString(10))) return offscreen;
  const placement = props.placement;
  const shouldFlip = props.shouldFlip;
  if (placement !== undefined && typeof placement !== "string") {
    throw new TypeError("native overlay placement must be text");
  }
  if (shouldFlip !== undefined && typeof shouldFlip !== "boolean") {
    throw new TypeError("native overlay shouldFlip must be a boolean");
  }
  const { x, y } = placeOverlay({
    trigger,
    size: { width, height },
    viewport: { columns, rows },
    placement,
    offset: cells(props.offset, "offset"),
    crossOffset: cells(props.crossOffset, "crossOffset"),
    shouldFlip,
    containerPadding: cells(props.containerPadding, "containerPadding"),
  });
  return { x, y };
}

/**
 * Where an `arrow` overlay goes: the border cell of the nearest enclosing overlay that faces the
 * centre of that overlay's anchor, on the side the enclosing overlay was placed on.
 */
function solveArrowOrigin(
  root: DirectInstance,
  viewport: { readonly columns: number; readonly rows: number },
  rectOf: (node: string) => PlacementRect | undefined,
  isVisible: (node: string) => boolean,
  overlays: DirectOverlays,
): { readonly x: number; readonly y: number } {
  const offscreen = { x: viewport.columns, y: viewport.rows };
  let host = nativeParent(root);
  while (host.kind !== "overlay") {
    if (host.type === ROOT_TYPE) {
      throw new Error("native overlay arrow must be inside an anchored overlay");
    }
    host = nativeParent(host);
  }
  const anchorId = host.props.anchorId;
  const anchor = typeof anchorId === "string" ? overlays.handles.get(anchorId) : undefined;
  if (anchor === undefined) {
    throw new Error("native overlay arrow must be inside an anchored overlay");
  }
  const trigger = rectOf(anchor.node.toString(10));
  if (trigger === undefined) {
    throw new Error(
      `native overlay anchor ${JSON.stringify(anchorId)} is missing natural geometry`,
    );
  }
  if (!isVisible(anchor.node.toString(10))) return offscreen;
  const placement = host.props.placement;
  const requested = parsePlacement(typeof placement === "string" ? placement : "bottom").side;
  const placed = rectOf(host.handle.node.toString(10));
  if (placed === undefined)
    throw new Error(`native overlay ${host.handle.node} is missing natural geometry`);
  const side = placedSide(placed, trigger, requested);
  const cell = arrowCell(placed, trigger, side);
  // With no border to sit on, the arrow takes the free cell between the overlay and its trigger.
  if (host.props["data-arrow-gap"] === true && (cells(host.props.offset, "offset") ?? 0) > 0) {
    const [columns, rows] = GAP_STEP[side];
    return { x: cell.column + columns, y: cell.row + rows };
  }
  return { x: cell.column, y: cell.row };
}
