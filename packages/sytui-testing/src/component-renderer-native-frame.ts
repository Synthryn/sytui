import {
  classifyHyperlinkUri,
  MAX_HYPERLINK_ENTRIES,
  MAX_HYPERLINK_METADATA_BYTES,
} from "@sytui/core";
import {
  sha256CanonicalJson,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type CellFrame,
  type CellLinkRecord,
  type CellStyleRecord,
  type FrameCell,
  type JsonObject,
  type OwnerSpan,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";
import type { NativeFrameSnapshot, NativeInteractionGeometry } from "@sytui/host-node";

import { internFrameCell } from "./component-renderer-frame-cell-intern.ts";
import type { ComponentSemanticRender } from "./component-renderer-commit.ts";
import {
  registerFrameCaptureOverlays,
  type FrameCaptureOverlay,
} from "./component-renderer-screen.ts";

/** A placement copied from the native geometry witness for diagnostics. */
export interface NativeLayoutPlacement {
  readonly id: string;
  readonly ownerId: string | null;
  readonly rect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly contentRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> | null;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

export interface NativeLayoutDiagnostic {
  readonly code: string;
  readonly nodeId: string;
  readonly axis: string | null;
}

/** Native layout evidence retained as a read-only projection for diagnostics. */
export interface NativeLayoutEvidence {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly placements: readonly NativeLayoutPlacement[];
  readonly activeConditions: readonly string[];
  readonly diagnostics: readonly NativeLayoutDiagnostic[];
  readonly canonicalJson: string;
  readonly semanticHash: string;
}

export function nativeCellFrame(
  semantic: ComponentSemanticRender,
  native: NativeFrameSnapshot,
  sceneRevision: string,
  unicodeProfileHash: string,
  themeProfileHash: string,
  geometry: NativeInteractionGeometry,
): CellFrame {
  const styleIds = new Map<string, string>([["0", "0"]]);
  const styles: CellStyleRecord[] = [
    Object.freeze({
      id: "0",
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    }),
  ];
  for (const span of native.spans) internNativeStyle(span.styleId, styleIds, styles);
  for (const cell of native.cells) internNativeStyle(cell.styleId, styleIds, styles);
  const usedLinkIds = new Set<string>();
  const linkProjection = nativeLinks(semantic.scene);
  const sourceOwnersByNativeNode = new Map<string, string>();
  for (const placement of geometry.placements) {
    const nativeNode = placement.nativeNode;
    if (sourceOwnersByNativeNode.has(nativeNode)) {
      throw new Error(`native geometry contains duplicate native node ${nativeNode}`);
    }
    sourceOwnersByNativeNode.set(nativeNode, placement.node);
  }
  const sourceOwnersBySpan = new Map<string, string>();
  const ownerRanks = semanticOwnerRanks(semantic.scene);
  const spans: OwnerSpan[] = native.spans.map((span) => {
    const styleId = styleIds.get(span.styleId);
    if (styleId === undefined) throw new Error("native span references an unknown style");
    const semanticOwner = semanticOwnerForSpan(span, ownerRanks, geometry);
    const sourceOwner = sourceOwnerForSpan(span, sourceOwnersByNativeNode);
    if (sourceOwner !== null) sourceOwnersBySpan.set(span.id, sourceOwner);
    const linkId = linkProjection.ids.get(semanticOwner) ?? null;
    if (linkId !== null) usedLinkIds.add(linkId);
    return Object.freeze({
      id: span.id,
      row: span.row,
      startColumn: span.column,
      width: span.width,
      text: span.text,
      styleId,
      linkId,
      semanticOwner,
      hitOwner: hitOwnerForSpan(span, geometry),
      sourceStart: sourceOwner === semanticOwner ? span.sourceStart : null,
      sourceEnd: sourceOwner === semanticOwner ? span.sourceEnd : null,
    });
  });
  const cells: FrameCell[] = native.cells.map((cell) => {
    switch (cell.kind) {
      case "empty": {
        const styleId = styleIds.get(cell.styleId);
        if (styleId === undefined) throw new Error("native cell references an unknown style");
        return internFrameCell(`e|${styleId}`, () =>
          Object.freeze({ kind: "empty" as const, styleId, linkId: null }),
        );
      }
      case "head": {
        const { spanId } = cell;
        if (spanId === null) throw new Error("native head cell has no span ID");
        return internFrameCell(`h|${spanId}`, () =>
          Object.freeze({ kind: "head" as const, spanId }),
        );
      }
      case "continuation": {
        const { spanId, headOffset } = cell;
        if (spanId === null || headOffset === null) {
          throw new Error("native continuation cell has incomplete span metadata");
        }
        return internFrameCell(`c|${spanId}|${headOffset}`, () =>
          Object.freeze({ kind: "continuation" as const, spanId, headOffset }),
        );
      }
    }
  });
  const payload = Object.freeze({
    spec: Object.freeze({ contractId: "CellFrame" as const, revision: "0.3" as const }),
    frameId: native.frameHash,
    sceneRevision,
    columns: native.columns,
    rows: native.rows,
    unicodeProfileHash,
    themeProfileHash,
    cursor: native.cursor === null ? null : Object.freeze({ ...native.cursor }),
    styles: Object.freeze(styles),
    links: Object.freeze(linkProjection.links.filter((link) => usedLinkIds.has(link.id))),
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  });
  const frame = Object.freeze({
    ...payload,
    frameHash: canonicalJsonHash(payload),
  });
  const validation = validateContractValue("CellFrame", frame);
  if (!validation.ok) {
    throw new Error(
      `native component frame evidence was invalid: ${validation.error.received.join(", ")}`,
    );
  }
  registerFrameCaptureOverlays(
    frame,
    frameCaptureOverlays(semantic.scene, geometry),
    sourceOwnersBySpan,
  );
  return frame;
}

function internNativeStyle(
  styleId: string,
  styleIds: Map<string, string>,
  styles: CellStyleRecord[],
): void {
  if (styleIds.has(styleId)) return;
  const style = nativeStyle(styleId);
  if (style === null) return;
  const canonicalId = String(styles.length);
  styleIds.set(styleId, canonicalId);
  styles.push(Object.freeze({ ...style, id: canonicalId }));
}

function frameCaptureOverlays(
  scene: SceneSnapshot,
  geometry: NativeInteractionGeometry,
): readonly FrameCaptureOverlay[] {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  const backgrounds = new Map<string, string>();
  const nodes = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const overlayRoots = new Map<string, string | null>();
  const resolvingOverlayRoots = new Set<string>();
  const overlayRootFor = (nodeId: string): string | null => {
    const known = overlayRoots.get(nodeId);
    if (known !== undefined) return known;
    if (resolvingOverlayRoots.has(nodeId)) return null;
    resolvingOverlayRoots.add(nodeId);
    const node = nodes.get(nodeId);
    const parent = parents.get(nodeId);
    const parentRoot = parent === undefined ? null : overlayRootFor(parent);
    const root = node?.props.kind === "overlay" ? nodeId : parentRoot;
    resolvingOverlayRoots.delete(nodeId);
    overlayRoots.set(nodeId, root);
    return root;
  };
  const resolving = new Set<string>();
  const backgroundWithinOverlay = (nodeId: string, root: string): string => {
    const known = backgrounds.get(nodeId);
    if (known !== undefined) return known;
    if (resolving.has(nodeId)) return "default";
    resolving.add(nodeId);
    const node = nodes.get(nodeId);
    const own = node?.style.paint.background ?? "default";
    const parent = parents.get(nodeId);
    const background =
      own !== "default"
        ? own
        : nodeId === root || parent === undefined
          ? "default"
          : backgroundWithinOverlay(parent, root);
    resolving.delete(nodeId);
    backgrounds.set(nodeId, background);
    return background;
  };
  const backgroundFor = (nodeId: string): string => {
    const known = backgrounds.get(nodeId);
    if (known !== undefined) return known;
    const root = overlayRootFor(nodeId);
    if (root === null) {
      const own = nodes.get(nodeId)?.style.paint.background ?? "default";
      backgrounds.set(nodeId, own);
      return own;
    }
    return backgroundWithinOverlay(nodeId, root);
  };
  return Object.freeze(
    geometry.placements.flatMap((placement) => {
      if (!placement.isOverlay || !placement.visible || placement.clippedRect === null) return [];
      const rect = placement.clippedRect;
      return [
        Object.freeze({
          id: placement.node,
          logicalRootId: overlayRootFor(placement.node) ?? undefined,
          x: rect.column,
          y: rect.row,
          width: rect.width,
          height: rect.height,
          opaque: backgroundFor(placement.node) !== "default",
          zIndex: placement.zIndex,
          sourceOrder: placement.sourceOrder,
        }),
      ];
    }),
  );
}

interface NativeLinkProjection {
  readonly ids: ReadonlyMap<string, string>;
  readonly links: readonly CellLinkRecord[];
}

const UINT64_MAX = (1n << 64n) - 1n;
const LINK_HASH_OFFSET = 14_695_981_039_346_656_037n;
const LINK_HASH_PRIME = 1_099_511_628_211n;

function nativeLinks(scene: SceneSnapshot): NativeLinkProjection {
  const ids = new Map<string, string>();
  const nodeIdsByUri = new Map<string, string[]>();
  const encoder = new TextEncoder();
  let metadataBytes = 0;
  for (const node of scene.nodes) {
    const uri = node.semantics?.role === "link" ? node.semantics.value : null;
    if (uri === null || !classifyHyperlinkUri(uri).ok) continue;
    const nodeIds = nodeIdsByUri.get(uri);
    if (nodeIds !== undefined) {
      nodeIds.push(node.id);
      continue;
    }
    if (nodeIdsByUri.size >= MAX_HYPERLINK_ENTRIES) continue;
    const bytes = encoder.encode(uri).byteLength;
    if (bytes > MAX_HYPERLINK_METADATA_BYTES - metadataBytes) continue;
    nodeIdsByUri.set(uri, [node.id]);
    metadataBytes += bytes;
  }
  const idsByUri = allocateNativeLinkIds([...nodeIdsByUri.keys()]);
  const links: CellLinkRecord[] = [];
  for (const [uri, nodeIds] of nodeIdsByUri) {
    const id = idsByUri.get(uri);
    if (id === undefined) throw new Error("native link identity allocation omitted a URI");
    for (const nodeId of nodeIds) ids.set(nodeId, id);
    links.push(Object.freeze({ id, uri }));
  }
  return Object.freeze({ ids, links: Object.freeze(links) });
}

/** Allocate stable decimal link IDs while deterministically resolving hash collisions. */
export function allocateNativeLinkIds(
  uris: readonly string[],
  hash: (uri: string) => bigint = nativeLinkHash,
): ReadonlyMap<string, string> {
  const bases = new Map<string, bigint>();
  const reserved = new Set<bigint>();
  for (const uri of uris) {
    const base = normalizeNativeLinkId(hash(uri));
    bases.set(uri, base);
    reserved.add(base);
  }

  const allocated = new Map<string, string>();
  const occupied = new Set<bigint>();
  for (const uri of uris.toSorted()) {
    const base = bases.get(uri);
    if (base === undefined) throw new Error("native link identity allocation lost a URI");
    let candidate = base;
    while (occupied.has(candidate) || (candidate !== base && reserved.has(candidate))) {
      candidate = nextNativeLinkId(candidate);
    }
    occupied.add(candidate);
    allocated.set(uri, String(candidate));
  }
  return allocated;
}

function nativeLinkHash(uri: string): bigint {
  let hash = LINK_HASH_OFFSET;
  for (let index = 0; index < uri.length; index += 1) {
    hash ^= BigInt(uri.charCodeAt(index));
    hash = (hash * LINK_HASH_PRIME) & UINT64_MAX;
  }
  return normalizeNativeLinkId(hash);
}

function normalizeNativeLinkId(value: bigint): bigint {
  const normalized = value & UINT64_MAX;
  return normalized === 0n || normalized === 1n ? 2n : normalized;
}

function nextNativeLinkId(value: bigint): bigint {
  return normalizeNativeLinkId(value === UINT64_MAX ? 2n : value + 1n);
}

interface SemanticOwnerRank {
  readonly semantic: number;
  readonly content: number;
  readonly depth: number;
}

/**
 * Per-frame ranking inputs, memoized by node, so each span is resolved without rescanning the
 * scene. Placements may name nodes absent from the scene; they rank as non-semantic.
 */
function semanticOwnerRanks(scene: SceneSnapshot): (nodeId: string) => SemanticOwnerRank {
  const nodes = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  const ranks = new Map<string, SemanticOwnerRank>();
  return (nodeId) => {
    let rank = ranks.get(nodeId);
    if (rank === undefined) {
      const node = nodes.get(nodeId);
      rank = {
        semantic: Number(node !== undefined && node.semantics !== null),
        content: Number(isContentNode(node)),
        depth: nodeDepth(nodeId, parents),
      };
      ranks.set(nodeId, rank);
    }
    return rank;
  };
}

function semanticOwnerForSpan(
  span: NativeFrameSnapshot["spans"][number],
  rankOf: (nodeId: string) => SemanticOwnerRank,
  geometry: NativeInteractionGeometry,
): string {
  let best:
    | { placement: NativeInteractionGeometry["placements"][number]; rank: SemanticOwnerRank }
    | undefined;
  for (const placement of geometry.placements) {
    if (!placement.visible) continue;
    if (!containsNativeRect(placement.clippedRect ?? placement.rect, span.column, span.row))
      continue;
    const rank = rankOf(placement.node);
    if (best === undefined || outranks(placement, rank, best.placement, best.rank))
      best = { placement, rank };
  }
  return best?.placement.node ?? "0";
}

/** Semantic, then content, deeper, smaller, later; earlier placements win exact ties. */
function outranks(
  placement: NativeInteractionGeometry["placements"][number],
  rank: SemanticOwnerRank,
  best: NativeInteractionGeometry["placements"][number],
  bestRank: SemanticOwnerRank,
): boolean {
  if (rank.semantic !== bestRank.semantic) return rank.semantic > bestRank.semantic;
  if (rank.content !== bestRank.content) return rank.content > bestRank.content;
  if (rank.depth !== bestRank.depth) return rank.depth > bestRank.depth;
  const area = rectArea(placement.rect) - rectArea(best.rect);
  if (area !== 0) return area < 0;
  return placement.sourceOrder > best.sourceOrder;
}

function sourceOwnerForSpan(
  span: NativeFrameSnapshot["spans"][number],
  sourceOwnersByNativeNode: ReadonlyMap<string, string>,
): string | null {
  if (span.sourceNode === null) return null;
  return sourceOwnersByNativeNode.get(span.sourceNode) ?? null;
}

function isContentNode(node: SceneNode | undefined): boolean {
  const kind = node?.props.kind;
  return kind === "text" || kind === "input" || kind === "custom-surface";
}

function nodeDepth(nodeId: string, parents: ReadonlyMap<string, string>): number {
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  let depth = 0;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    current = parents.get(current);
    depth += 1;
  }
  return depth;
}

function rectArea(rect: NativeInteractionGeometry["placements"][number]["rect"]): number {
  return rect.width * rect.height;
}

function containsNativeRect(
  rect: NativeInteractionGeometry["placements"][number]["rect"],
  column: number,
  row: number,
): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column < rect.column + rect.width &&
    row < rect.row + rect.height
  );
}

function hitOwnerForSpan(
  span: NativeFrameSnapshot["spans"][number],
  geometry: NativeInteractionGeometry,
): string | null {
  let top: NonNullable<NativeInteractionGeometry["hitRegions"]>[number] | undefined;
  for (const region of geometry.hitRegions ?? []) {
    if (!containsNativeRect(region.rect, span.column, span.row)) continue;
    if (top === undefined || region.paintOrder > top.paintOrder) top = region;
  }
  return top?.owner.node ?? null;
}

function canonicalJsonHash(value: object): string {
  return sha256CanonicalJson(value);
}

interface NativeStyleInput {
  readonly id: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

function nativeStyle(styleId: string): NativeStyleInput | null {
  const id = BigInt(styleId);
  if (id === 0n) return null;
  const compactMarker = 1n << 63n;
  if ((id & compactMarker) === 0n) {
    return {
      id: styleId,
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    };
  }
  const attributes: NativeStyleInput["attributes"] = [
    ...(id & 1n ? ["bold" as const] : []),
    ...(id & (1n << 1n) ? ["dim" as const] : []),
    ...(id & (1n << 2n) ? ["italic" as const] : []),
    ...(id & (1n << 3n) ? ["underline" as const] : []),
    ...(id & (1n << 4n) ? ["inverse" as const] : []),
  ];
  const colorFieldMask = 0x01ff_ffffn;
  const truecolorTag = 1n << 24n;
  const foregroundField = (id >> 8n) & colorFieldMask;
  const newLayout =
    ((id >> 33n) & colorFieldMask) !== 0n || (foregroundField & truecolorTag) !== 0n;
  return {
    id: styleId,
    foreground: compactColorField(foregroundField, truecolorTag),
    background: newLayout
      ? compactColorField((id >> 33n) & colorFieldMask, truecolorTag)
      : compactColor(Number((id >> 17n) & 0x1ffn)),
    attributes: Object.freeze(attributes),
  };
}

function compactColorField(field: bigint, truecolorTag: bigint): string {
  if ((field & truecolorTag) !== 0n) {
    return `truecolor:${(field & 0x00ff_ffffn).toString(16).padStart(6, "0")}`;
  }
  return compactColor(Number(field & 0x1ffn));
}

function compactColor(code: number): string {
  const colors = [
    "default",
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright-black",
    "bright-red",
    "bright-green",
    "bright-yellow",
    "bright-blue",
    "bright-magenta",
    "bright-cyan",
    "bright-white",
  ] as const;
  return colors[code] ?? `ansi256:${String(code - 17)}`;
}

export function nativeLayoutEvidence(
  geometry: NativeInteractionGeometry,
  columns: number,
  rows: number,
): NativeLayoutEvidence {
  const placements: NativeLayoutPlacement[] = geometry.placements.map((placement) =>
    Object.freeze({
      id: placement.node,
      ownerId: placement.owner,
      rect: nativeRect(placement.rect),
      contentRect: nativeRect(placement.contentRect),
      clippedRect: placement.clippedRect === null ? null : nativeRect(placement.clippedRect),
      visible: placement.visible,
      isOverlay: placement.isOverlay,
      zIndex: placement.zIndex,
      sourceOrder: placement.sourceOrder,
    }),
  );
  const activeConditions = geometry.activeConditions ?? [];
  const canonicalPlacements: readonly JsonObject[] = placements.map(
    (placement): JsonObject => ({
      id: placement.id,
      ownerId: placement.ownerId,
      rect: {
        x: placement.rect.x,
        y: placement.rect.y,
        width: placement.rect.width,
        height: placement.rect.height,
      },
      contentRect: {
        x: placement.contentRect.x,
        y: placement.contentRect.y,
        width: placement.contentRect.width,
        height: placement.contentRect.height,
      },
      clippedRect:
        placement.clippedRect === null
          ? null
          : {
              x: placement.clippedRect.x,
              y: placement.clippedRect.y,
              width: placement.clippedRect.width,
              height: placement.clippedRect.height,
            },
      visible: placement.visible,
      isOverlay: placement.isOverlay,
      zIndex: placement.zIndex,
      sourceOrder: placement.sourceOrder,
    }),
  );
  const canonical = serializeCanonicalJson({
    viewport: { columns, rows },
    activeConditions,
    placements: canonicalPlacements,
  });
  return Object.freeze({
    viewport: Object.freeze({ columns, rows }),
    placements: Object.freeze(placements),
    activeConditions: Object.freeze([...activeConditions]),
    diagnostics: Object.freeze([]),
    canonicalJson: canonical,
    semanticHash: sha256Text(canonical),
  });
}

function nativeRect(rect: NativeInteractionGeometry["placements"][number]["rect"]): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} {
  return Object.freeze({ x: rect.column, y: rect.row, width: rect.width, height: rect.height });
}
