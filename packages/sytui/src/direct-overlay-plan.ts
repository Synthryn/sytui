import type {
  NativeOverlayDescriptor,
  NativeOverlayPlacement,
  NativeOverlayPlan,
  SliceHandle,
} from "./jsx/index.ts";
import { publicInstanceOf, type DirectInstance } from "./react/index.ts";
import { isFocusable } from "./direct-interaction-props.ts";
import { parsePlacement } from "./overlay-placement.ts";
import { omitUndefinedFor } from "./runtime/optional.ts";

/** The direct React tree's overlays: every emitted `overlay` element and the anchors they name. */
export interface DirectOverlays {
  readonly roots: Iterable<DirectInstance>;
  /** Native handle by `id` prop, which `anchorId` resolves through. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
  /** Ids that elements had until lately. */
  readonly formerIds: ReadonlySet<string>;
}

type Binding = NonNullable<ReturnType<NativeOverlayPlan["bindings"]["get"]>>;

/** Descriptor ids count down from here: node ids count up from 1. */
const FIRST_DIRECT_OVERLAY_ID = 1n << 63n;
const MAX_OVERLAYS = 65_536;
const ROOT_TYPE = "#root";
/** The engine takes cells as signed 32-bit integers. */
const MAX_CELLS = 2_147_483_647;
const VIEWPORT_ORIGIN: NativeOverlayPlacement = Object.freeze({ kind: "within" });

/**
 * The overlays a commit carries: every node under an overlay root gets a retained descriptor, and
 * the root's own one says where the root goes. The engine places it in the layout of that same
 * commit, next to where its anchor or owner is then. Null when the tree shows no overlay.
 */
export function planDirectOverlays(overlays: DirectOverlays): NativeOverlayPlan | null {
  const roots = orderedRoots(overlays.roots);
  if (roots.length === 0) return null;
  const descriptors: NativeOverlayDescriptor[] = [];
  const bindings = new Map<string, Binding>();
  const retained = new Set<string>();
  let nextId = FIRST_DIRECT_OVERLAY_ID;
  for (const root of roots) {
    const placement = rootPlacement(root, overlays);
    if (placement === null) continue;
    const group = collectGroup(root);
    const retainedRoot = root.handle.node.toString(10);
    for (const entry of group.entries) {
      const node = entry.handle.node.toString(10);
      const parent = nativeParent(entry);
      const owner = parent.handle.node.toString(10);
      const id = (nextId--).toString(10);
      bindings.set(
        id,
        Object.freeze({
          semanticNode: node,
          semanticOwner: parent.type === ROOT_TYPE ? null : owner,
          nativeNode: node,
          generation: entry.handle.generation.toString(10),
          nativeOwner: owner,
          ownerGeneration: parent.handle.generation.toString(10),
        }),
      );
      descriptors.push(
        Object.freeze({
          kind: "retained" as const,
          id,
          owner: node,
          x: 0,
          y: 0,
          zIndex: group.layer,
          retainedRoot,
          backdrop: entry === group.backdrop,
          ...(entry === root ? { placement } : {}),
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

/** Overlay roots that were placed beside their anchor once. */
const anchoredBefore = new WeakSet<DirectInstance>();

/**
 * Whether the element `root` is anchored to is gone. An anchor that never was there is a mistake
 * in the app and is reported instead.
 */
function hasLostAnchor(root: DirectInstance, overlays: DirectOverlays): boolean {
  const { anchorId } = root.props;
  return (
    typeof anchorId === "string" &&
    !overlays.handles.has(anchorId) &&
    (anchoredBefore.has(root) || overlays.formerIds.has(anchorId))
  );
}

/**
 * Where an overlay goes whose anchor is gone: it stays where it was, or is put at its owner when
 * it was nowhere yet. It may hold the focus, so it has to stay in sight until the app closes it.
 */
function keptPlacement(root: DirectInstance): NativeOverlayPlacement {
  const rect = publicInstanceOf(root).getRect();
  if (rect !== null)
    return Object.freeze({
      kind: "within",
      left: Math.max(0, rect.column),
      top: Math.max(0, rect.row),
    });
  const owner = nativeParent(root);
  if (owner.type === ROOT_TYPE) return VIEWPORT_ORIGIN;
  return Object.freeze({ kind: "within", node: owner.handle.node.toString(10) });
}

/** One overlay root and the native nodes that belong to it, in paint order (root, backdrop, content). */
interface Group {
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
  return { entries, backdrop, layer };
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

function cells(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || Math.trunc(value) !== value || Math.abs(value) > MAX_CELLS) {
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

/**
 * Where a root's border box goes: owner-relative `placement*` offsets, else next to its anchor, else
 * the viewport origin. Null for an arrow with nothing left to point at.
 */
function rootPlacement(
  root: DirectInstance,
  overlays: DirectOverlays,
): NativeOverlayPlacement | null {
  const { handles } = overlays;
  const props = root.props;
  if (props.arrow === true) return arrowPlacement(root, overlays);
  const left = relativeCells(props.placementColumn);
  const top = relativeCells(props.placementRow);
  const right = relativeCells(props.placementRight);
  const bottom = relativeCells(props.placementBottom);
  if (left !== undefined && right !== undefined) {
    throw new Error(
      "native overlay relative placement cannot combine placementColumn and placementRight",
    );
  }
  if (top !== undefined && bottom !== undefined) {
    throw new Error(
      "native overlay relative placement cannot combine placementRow and placementBottom",
    );
  }
  if (left !== undefined || top !== undefined || right !== undefined || bottom !== undefined) {
    const owner = nativeParent(root);
    return omitUndefinedFor<Extract<NativeOverlayPlacement, { kind: "within" }>>({
      kind: "within",
      node: owner.type === ROOT_TYPE ? undefined : owner.handle.node.toString(10),
      left,
      top,
      right,
      bottom,
    });
  }
  const anchorId = props.anchorId;
  if (anchorId === undefined) return VIEWPORT_ORIGIN;
  if (hasLostAnchor(root, overlays)) return keptPlacement(root);
  const anchor = typeof anchorId === "string" ? handles.get(anchorId) : undefined;
  if (anchor === undefined) {
    throw new Error(
      `native overlay ${root.handle.node} references a missing anchor ${JSON.stringify(anchorId)}`,
    );
  }
  anchoredBefore.add(root);
  const { placement, shouldFlip } = props;
  if (placement !== undefined && typeof placement !== "string") {
    throw new TypeError("native overlay placement must be text");
  }
  if (shouldFlip !== undefined && typeof shouldFlip !== "boolean") {
    throw new TypeError("native overlay shouldFlip must be a boolean");
  }
  return Object.freeze({
    kind: "anchored",
    node: anchor.node.toString(10),
    ...parsePlacement(placement ?? "bottom"),
    offset: cells(props.offset, "offset") ?? 0,
    crossOffset: cells(props.crossOffset, "crossOffset") ?? 0,
    flip: shouldFlip ?? true,
    padding: cells(props.containerPadding, "containerPadding") ?? 0,
  });
}

/**
 * An `arrow` overlay goes on the border cell of the nearest enclosing overlay that faces the centre
 * of that overlay's anchor, on the side the enclosing overlay was placed on.
 */
function arrowPlacement(
  root: DirectInstance,
  overlays: DirectOverlays,
): NativeOverlayPlacement | null {
  let host = nativeParent(root);
  while (host.kind !== "overlay") {
    if (host.type === ROOT_TYPE) {
      throw new Error("native overlay arrow must be inside an anchored overlay");
    }
    host = nativeParent(host);
  }
  if (hasLostAnchor(host, overlays)) return null;
  const anchorId = host.props.anchorId;
  const anchor = typeof anchorId === "string" ? overlays.handles.get(anchorId) : undefined;
  if (anchor === undefined) {
    throw new Error("native overlay arrow must be inside an anchored overlay");
  }
  const placement = host.props.placement;
  return Object.freeze({
    kind: "arrow",
    node: anchor.node.toString(10),
    overlay: host.handle.node.toString(10),
    side: parsePlacement(typeof placement === "string" ? placement : "bottom").side,
    // With no border to sit on, the arrow takes the free cell between the overlay and its trigger.
    gap: host.props["data-arrow-gap"] === true && (cells(host.props.offset, "offset") ?? 0) > 0,
  });
}
