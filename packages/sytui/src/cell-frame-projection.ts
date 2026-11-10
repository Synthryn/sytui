import {
  classifyHyperlinkUri,
  DEFAULT_THEME,
  MAX_HYPERLINK_ENTRIES,
  MAX_HYPERLINK_METADATA_BYTES,
  resolveStyleEnvironment,
  resolveTheme,
  resolvedThemeProfileHash,
  type StyleEnvironment,
  type StyleTheme,
} from "@sytui/core";
import {
  createFacadeInteractionHost,
  createNativeSession,
  loadNativeTextWrap,
  type NativeFrameSnapshot,
  type NativeInteractionGeometry,
} from "@sytui/host-node";
import { resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import {
  sha256CanonicalJson,
  validateContractValue,
  type CellFrame,
  type CellLinkRecord,
  type CellStyleRecord,
  type FrameCell,
  type OwnerSpan,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import { createNativeFacadeBridge, trackNativeRoot } from "./native-facade.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";
import type { FrameSource } from "./host-source.ts";
import type {
  RenderContext,
  SytuiCellFrame,
  SytuiCellFrameProjectionOptions,
  UIElement,
} from "./public-types.ts";
import type { SytuiRenderOptions, SytuiRenderRoot } from "./facade-types.ts";

const UNICODE_PROFILE_HASHES: Readonly<Record<string, string>> = Object.freeze({
  "sytui-unicode-17-narrow-v1": "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47",
  "sytui-unicode-17-cjk-wide-v1":
    "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f",
});

const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_CELL_FRAME_CELLS = 1_000_000;
const MAX_SPATIAL_INDEX_ENTRIES = 1_000_000;
const SPATIAL_BUCKET_SIZE = 16;
const LINK_HASH_OFFSET = 14_695_981_039_346_656_037n;
const LINK_HASH_PRIME = 1_099_511_628_211n;
const CELL_FRAME_REVISION: CellFrame["spec"]["revision"] = "0.5";

interface ProjectionDependencies {
  readonly createRenderRoot: (options: SytuiRenderOptions) => SytuiRenderRoot;
}

/**
 * Project one public element through the production native reconciliation path.
 * The helper owns a headless native session and never opens a terminal stream.
 */
export async function projectCellFrame(
  element: UIElement,
  options: SytuiCellFrameProjectionOptions,
  dependencies: ProjectionDependencies,
): Promise<SytuiCellFrame> {
  const {
    viewport: rawViewport,
    theme: themeInput,
    styleEnvironment: styleEnvironmentInput,
  } = options;
  const viewport = validateViewport(rawViewport);
  const theme = themeInput ?? DEFAULT_THEME;
  const styleEnvironment = styleEnvironmentInput ?? {};
  const resolvedEnvironment = resolveStyleEnvironment(styleEnvironment, theme.colorDepth);
  if (!resolvedEnvironment.ok) throw new Error(resolvedEnvironment.error.received.join(", "));
  // A headless native session has no terminal probe and treats an unstated
  // color depth as monochrome, which shows group opacity unblended. State the
  // depth the projection's styles already resolved to so the engine
  // composites against it.
  const nativeStyleEnvironment: StyleEnvironment = Object.freeze({
    ...styleEnvironment,
    colorDepth: resolvedEnvironment.value.colorDepth,
  });
  const source = staticProjectionSource(element, viewport);
  const renderer = dependencies.createRenderRoot({
    defaultViewport: viewport,
    theme: themeInput,
    styleEnvironment: styleEnvironmentInput,
  });
  const trackedRoot = trackNativeRoot(renderer);
  const interaction = createFacadeInteractionHost({}, viewport, "1");
  let bridge: ReturnType<typeof createNativeFacadeBridge> | null = null;
  let committedRoot: NativeRootCommit | null = null;
  const removeRootListener = trackedRoot.subscribe((commit) => {
    if (commit.phase === "committed") committedRoot = commit;
  });
  let result: SytuiCellFrame | null = null;
  let failure: unknown = null;
  try {
    publishInitialRoot(
      source.render(source.getSnapshot(), { viewport }),
      trackedRoot,
      interaction,
      viewport,
    );
    const initialRoot = requireCommittedRoot(committedRoot);

    const rootCommitSource: NativeRootCommitSource = {
      subscribe: (listener) => {
        const remove = trackedRoot.subscribe(listener);
        listener(initialRoot);
        return remove;
      },
    };
    bridge = createNativeFacadeBridge({
      source,
      viewport,
      rootProvider: trackedRoot.rootProvider,
      rootCommitSource,
      interaction,
      routeGeneration: "1",
      sessionFactory: () => createNativeSession({ headless: true }),
      sessionOwnership: "app",
      nativeOutputOwnership: "native",
      theme,
      styleEnvironment: nativeStyleEnvironment,
      nativeOutputAuthority: false,
    });
    await bridge.start();
    await bridge.whenIdle();
    const applied = bridge.session?.lastAppliedCommit?.() ?? null;
    const nativeFrame = applied?.nativeFrame;
    const geometry = applied?.geometry;
    if (applied === null || nativeFrame === undefined || geometry === undefined) {
      throw new Error("native projection did not publish frame and geometry evidence");
    }
    result = nativeCellFrame(
      initialRoot.scene,
      nativeFrame,
      geometry,
      applied.sceneRevision,
      theme,
      styleEnvironment,
    );
  } catch (cause: unknown) {
    failure = cause;
  }

  const cleanupFailures: unknown[] = [];
  removeRootListener();
  if (bridge !== null) {
    try {
      await bridge.dispose();
    } catch (cause: unknown) {
      cleanupFailures.push(cause);
    }
  }
  try {
    await interaction.close();
  } catch (cause: unknown) {
    cleanupFailures.push(cause);
  }
  try {
    source.dispose();
  } catch (cause: unknown) {
    cleanupFailures.push(cause);
  }
  if (failure !== null) {
    if (cleanupFailures.length > 0) {
      throw new AggregateError([failure, ...cleanupFailures], "cell-frame projection failed");
    }
    throwUnknown(failure, "cell-frame projection failed");
  }
  if (cleanupFailures.length > 0) {
    if (cleanupFailures.length === 1) {
      throwUnknown(cleanupFailures[0], "cell-frame projection cleanup failed");
    }
    throw new AggregateError(cleanupFailures, "cell-frame projection cleanup failed");
  }
  if (result === null) throw new Error("cell-frame projection produced no result");
  return result;
}

function staticProjectionSource(
  element: UIElement,
  fallbackViewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): FrameSource<null> {
  return Object.freeze({
    getSnapshot: (): null => null,
    render: (_state: null, context: RenderContext | undefined): UIElement => {
      const textWrap = context?.textWrap ?? loadNativeTextWrap();
      return resolveViewportTree(element, {
        viewport: context?.viewport ?? fallbackViewport,
        ...(textWrap === undefined ? {} : { textWrap }),
      });
    },
    subscribe: (): (() => void) => () => undefined,
    dispose: (): void => undefined,
  });
}

function requireCommittedRoot(value: NativeRootCommit | null): NativeRootCommit {
  if (value === null) throw new Error("native root did not commit");
  return value;
}

function throwUnknown(value: unknown, message: string): never {
  if (value instanceof Error) throw value;
  throw new Error(message, { cause: value });
}

function validateViewport(
  value: unknown,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  const captured = captureViewport(value);
  if (!isPositiveDimension(captured.columns) || !isPositiveDimension(captured.rows)) {
    throw new TypeError("viewport must contain positive integer columns and rows");
  }
  const { columns, rows } = captured;
  if (columns > 32_768 || rows > 32_768) {
    throw new RangeError("viewport exceeds the supported 32768-cell dimension limit");
  }
  if (columns > Math.floor(MAX_CELL_FRAME_CELLS / rows)) {
    throw new RangeError("viewport area exceeds the supported 1000000-cell limit");
  }
  return Object.freeze({ columns, rows });
}

function captureViewport(
  value: unknown,
): Readonly<{ readonly columns: unknown; readonly rows: unknown }> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("viewport must contain positive integer columns and rows");
  }
  try {
    const columns = Reflect.get(value, "columns") as unknown;
    const rows = Reflect.get(value, "rows") as unknown;
    return Object.freeze({
      columns,
      rows,
    });
  } catch {
    throw new TypeError("viewport dimensions could not be read");
  }
}

function isPositiveDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function publishInitialRoot(
  element: UIElement,
  trackedRoot: ReturnType<typeof trackNativeRoot>,
  interaction: ReturnType<typeof createFacadeInteractionHost>,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): void {
  const snapshot = interaction.snapshot;
  const output = trackedRoot.renderRoot(element, {
    events: Object.freeze([]),
    interaction: {
      focusedNodeId: snapshot.focusedNodeId,
      terminalFocused: snapshot.terminalFocused,
      viewport,
    },
    previousFrame: null,
    reason: "initial",
  });
  if (output.artifacts === undefined) {
    throw new Error("native projection render omitted interaction artifacts");
  }
  const leaseResult = interaction.acquirePublicationLease();
  if (!leaseResult.ok) throw new Error(leaseResult.error.remedy);
  let prepared = false;
  try {
    output.onPrepare?.();
    prepared = true;
    const preparation = interaction.prepareArtifacts(output.artifacts, leaseResult.value);
    if (!preparation.ok) throw new Error(preparation.error.remedy);
    const committed = interaction.commitArtifacts(preparation.value);
    if (!committed.ok) throw new Error(committed.error.remedy);
    output.onCommit?.();
  } catch (cause: unknown) {
    if (prepared) {
      try {
        output.onAbort?.();
      } catch (abortCause: unknown) {
        throw new AggregateError([cause, abortCause], "native projection root publication failed", {
          cause: abortCause,
        });
      }
    }
    throw cause;
  } finally {
    interaction.releasePublicationLease(leaseResult.value);
  }
}

function nativeCellFrame(
  scene: SceneSnapshot | undefined,
  native: NativeFrameSnapshot,
  geometry: NativeInteractionGeometry,
  sceneRevision: string,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
): CellFrame {
  if (scene === undefined) throw new Error("native projection is missing its scene");
  const environment = resolveStyleEnvironment(styleEnvironment, theme.colorDepth);
  if (!environment.ok) throw new Error(environment.error.received.join(", "));
  const resolved = resolveTheme(theme, styleEnvironment);
  if (!resolved.ok) throw new Error(resolved.error.received.join(", "));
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
  const links = nativeLinks(scene);
  const sourceOwnersByNativeNode = new Map<string, string>();
  for (const placement of geometry.placements) {
    if (sourceOwnersByNativeNode.has(placement.nativeNode)) {
      throw new Error(`native geometry contains duplicate native node ${placement.nativeNode}`);
    }
    sourceOwnersByNativeNode.set(placement.nativeNode, placement.node);
  }
  const ownership = createFrameOwnershipIndex(scene, geometry, native.columns, native.rows);
  const usedLinkIds = new Set<string>();
  const spans: OwnerSpan[] = native.spans.map((span) => {
    const styleId = styleIds.get(span.styleId);
    if (styleId === undefined) throw new Error("native span references an unknown style");
    const semanticOwner = semanticOwnerForSpan(span, ownership);
    const sourceOwner =
      span.sourceNode === null ? null : sourceOwnersByNativeNode.get(span.sourceNode);
    const linkId = links.ids.get(semanticOwner) ?? null;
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
      hitOwner: hitOwnerForSpan(span, ownership),
      sourceStart: sourceOwner === semanticOwner ? span.sourceStart : null,
      sourceEnd: sourceOwner === semanticOwner ? span.sourceEnd : null,
    });
  });
  const cells: FrameCell[] = native.cells.map((cell) => {
    if (cell.kind === "empty") {
      const styleId = styleIds.get(cell.styleId);
      if (styleId === undefined) throw new Error("native empty cell references an unknown style");
      return Object.freeze({ kind: "empty" as const, styleId, linkId: null });
    }
    if (cell.spanId === null) throw new Error("native frame cell has no span ID");
    if (cell.kind === "head") return Object.freeze({ kind: "head" as const, spanId: cell.spanId });
    if (cell.headOffset === null) throw new Error("native continuation cell has no head offset");
    return Object.freeze({
      kind: "continuation" as const,
      spanId: cell.spanId,
      headOffset: cell.headOffset,
    });
  });
  const payload = Object.freeze({
    spec: Object.freeze({ contractId: "CellFrame" as const, revision: CELL_FRAME_REVISION }),
    frameId: native.frameHash,
    sceneRevision,
    columns: native.columns,
    rows: native.rows,
    unicodeProfileHash: unicodeProfileHash(native.unicodeProfile),
    themeProfileHash: resolvedThemeProfileHash(resolved.value, environment.value),
    cursor: native.cursor === null ? null : Object.freeze({ ...native.cursor }),
    styles: Object.freeze(styles),
    links: Object.freeze(links.links.filter((link) => usedLinkIds.has(link.id))),
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  });
  const frame = Object.freeze({ ...payload, frameHash: canonicalJsonHash(payload) });
  const validation = validateContractValue("CellFrame", frame);
  if (!validation.ok) {
    throw new Error(`native projection produced an invalid CellFrame: ${validation.error.code}`);
  }
  return frame;
}

function unicodeProfileHash(profile: string): string {
  const hash = UNICODE_PROFILE_HASHES[profile];
  if (hash === undefined) throw new Error(`unsupported native Unicode profile ${profile}`);
  return hash;
}

function canonicalJsonHash(value: object): string {
  return sha256CanonicalJson(value);
}

function internNativeStyle(
  styleId: string,
  styleIds: Map<string, string>,
  styles: CellStyleRecord[],
): void {
  if (styleIds.has(styleId)) return;
  const style = nativeStyle(styleId);
  const canonicalId = String(styles.length);
  styleIds.set(styleId, canonicalId);
  styles.push(Object.freeze({ ...style, id: canonicalId }));
}

function nativeStyle(styleId: string): Omit<CellStyleRecord, "id"> {
  const id = BigInt(styleId);
  if (id === 0n) {
    return {
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    };
  }
  const compactMarker = 1n << 63n;
  if ((id & compactMarker) === 0n) {
    return {
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    };
  }
  const attributes: CellFrame["styles"][number]["attributes"] = Object.freeze([
    ...(id & 1n ? ["bold" as const] : []),
    ...(id & (1n << 1n) ? ["dim" as const] : []),
    ...(id & (1n << 2n) ? ["italic" as const] : []),
    ...(id & (1n << 3n) ? ["underline" as const] : []),
    ...(id & (1n << 4n) ? ["inverse" as const] : []),
  ]);
  const colorFieldMask = 0x01ff_ffffn;
  const truecolorTag = 1n << 24n;
  const foregroundField = (id >> 8n) & colorFieldMask;
  const newLayout =
    ((id >> 33n) & colorFieldMask) !== 0n || (foregroundField & truecolorTag) !== 0n;
  return {
    foreground: compactColorField(foregroundField, truecolorTag),
    background: newLayout
      ? compactColorField((id >> 33n) & colorFieldMask, truecolorTag)
      : compactColor(Number((id >> 17n) & 0x1ffn)),
    attributes,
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

interface SpatialRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

interface SpatialEntry<Value> {
  readonly rect: SpatialRect;
  readonly value: Value;
}

interface SpatialIndex<Value> {
  readonly buckets: ReadonlyMap<number, readonly SpatialEntry<Value>[]>;
  readonly bucketColumns: number;
}

type NativeHitRegion = NonNullable<NativeInteractionGeometry["hitRegions"]>[number];

interface PlacementOwnership {
  readonly node: string;
  readonly hasSemantics: boolean;
  readonly isContent: boolean;
  readonly depth: number;
  readonly area: number;
  readonly sourceOrder: number;
  readonly rect: SpatialRect;
}

interface FrameOwnershipIndex {
  readonly placements: SpatialIndex<PlacementOwnership>;
  readonly hitRegions: SpatialIndex<NativeHitRegion>;
}

function createFrameOwnershipIndex(
  scene: SceneSnapshot,
  geometry: NativeInteractionGeometry,
  columns: number,
  rows: number,
): FrameOwnershipIndex {
  const nodes = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  const depths = new Map<string, number>();
  for (const node of scene.nodes) {
    if (depths.has(node.id)) continue;
    const path: string[] = [];
    const seen = new Set<string>();
    let current: string | undefined = node.id;
    while (current !== undefined && !seen.has(current) && !depths.has(current)) {
      seen.add(current);
      path.push(current);
      current = parents.get(current);
    }
    let depth = current === undefined ? 0 : (depths.get(current) ?? 0);
    for (let index = path.length - 1; index >= 0; index -= 1) {
      depth += 1;
      const id = path[index];
      if (id !== undefined) depths.set(id, depth);
    }
  }
  const placements: PlacementOwnership[] = geometry.placements.flatMap((placement) => {
    if (!placement.visible) return [];
    const rect = placement.clippedRect ?? placement.rect;
    const node = nodes.get(placement.node);
    return [
      Object.freeze({
        node: placement.node,
        hasSemantics: node?.semantics !== undefined && node.semantics !== null,
        isContent: isContentNode(node),
        depth: depths.get(placement.node) ?? 0,
        area: placement.rect.width * placement.rect.height,
        sourceOrder: placement.sourceOrder,
        rect,
      }),
    ];
  });
  return Object.freeze({
    placements: buildSpatialIndex(placements, (entry) => entry.rect, columns, rows),
    hitRegions: buildSpatialIndex(
      geometry.hitRegions ?? [],
      (region) => region.rect,
      columns,
      rows,
    ),
  });
}

function isContentNode(node: SceneNode | undefined): boolean {
  const kind = node?.props.kind;
  return kind === "text" || kind === "input" || kind === "custom-surface";
}

function buildSpatialIndex<Value>(
  values: readonly Value[],
  rectFor: (value: Value) => SpatialRect,
  columns: number,
  rows: number,
): SpatialIndex<Value> {
  const buckets = new Map<number, SpatialEntry<Value>[]>();
  const bucketColumns = Math.ceil(columns / SPATIAL_BUCKET_SIZE);
  const bucketRows = Math.ceil(rows / SPATIAL_BUCKET_SIZE);
  let indexedEntries = 0;
  for (const value of values) {
    const rect = boundedSpatialRect(rectFor(value), columns, rows);
    if (rect === null) continue;
    const entry = Object.freeze({ rect, value });
    const firstColumn = Math.floor(rect.column / SPATIAL_BUCKET_SIZE);
    const firstRow = Math.floor(rect.row / SPATIAL_BUCKET_SIZE);
    const lastColumn = Math.floor((rect.column + rect.width - 1) / SPATIAL_BUCKET_SIZE);
    const lastRow = Math.floor((rect.row + rect.height - 1) / SPATIAL_BUCKET_SIZE);
    const bucketCount = (lastColumn - firstColumn + 1) * (lastRow - firstRow + 1);
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      firstColumn < 0 ||
      firstRow < 0 ||
      lastColumn >= bucketColumns ||
      lastRow >= bucketRows ||
      bucketCount > MAX_SPATIAL_INDEX_ENTRIES - indexedEntries
    ) {
      throw new Error("native projection spatial index exceeds its bounded bucket limit");
    }
    indexedEntries += bucketCount;
    for (let bucketRow = firstRow; bucketRow <= lastRow; bucketRow += 1) {
      for (let bucketColumn = firstColumn; bucketColumn <= lastColumn; bucketColumn += 1) {
        const key = bucketRow * bucketColumns + bucketColumn;
        const entries = buckets.get(key);
        if (entries === undefined) buckets.set(key, [entry]);
        else entries.push(entry);
      }
    }
  }
  return Object.freeze({ buckets, bucketColumns });
}

function boundedSpatialRect(rect: SpatialRect, columns: number, rows: number): SpatialRect | null {
  const left = Math.max(0, rect.column);
  const top = Math.max(0, rect.row);
  const right = Math.min(columns, rect.column + rect.width);
  const bottom = Math.min(rows, rect.row + rect.height);
  if (right <= left || bottom <= top) return null;
  return Object.freeze({
    column: left,
    row: top,
    width: right - left,
    height: bottom - top,
  });
}

function spatialCandidates<Value>(
  index: SpatialIndex<Value>,
  column: number,
  row: number,
): readonly Value[] {
  const bucketColumn = Math.floor(column / SPATIAL_BUCKET_SIZE);
  const bucketRow = Math.floor(row / SPATIAL_BUCKET_SIZE);
  const key = bucketRow * index.bucketColumns + bucketColumn;
  const entries = index.buckets.get(key) ?? [];
  const candidates: Value[] = [];
  for (const entry of entries) {
    if (containsRect(entry.rect, column, row)) candidates.push(entry.value);
  }
  return candidates;
}

function semanticOwnerForSpan(
  span: NativeFrameSnapshot["spans"][number],
  ownership: FrameOwnershipIndex,
): string {
  let best: PlacementOwnership | undefined;
  for (const candidate of spatialCandidates(ownership.placements, span.column, span.row)) {
    if (best === undefined || placementBeats(candidate, best)) {
      best = candidate;
    }
  }
  return best?.node ?? "0";
}

function placementBeats(candidate: PlacementOwnership, current: PlacementOwnership): boolean {
  if (candidate.hasSemantics !== current.hasSemantics) {
    return candidate.hasSemantics;
  }
  if (candidate.isContent !== current.isContent) return candidate.isContent;
  if (candidate.depth !== current.depth) return candidate.depth > current.depth;
  if (candidate.area !== current.area) return candidate.area < current.area;
  return candidate.sourceOrder > current.sourceOrder;
}

function containsRect(
  rect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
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
  ownership: FrameOwnershipIndex,
): string | null {
  let best: NativeHitRegion | undefined;
  for (const region of spatialCandidates(ownership.hitRegions, span.column, span.row)) {
    if (best === undefined || region.paintOrder > best.paintOrder) best = region;
  }
  return best?.owner.node ?? null;
}

interface NativeLinkProjection {
  readonly ids: ReadonlyMap<string, string>;
  readonly links: readonly CellLinkRecord[];
}

function nativeLinks(scene: SceneSnapshot): NativeLinkProjection {
  const ids = new Map<string, string>();
  const uris = new Map<string, string[]>();
  const encoder = new TextEncoder();
  let metadataBytes = 0;
  for (const node of scene.nodes) {
    const uri = node.semantics?.role === "link" ? node.semantics.value : null;
    if (uri === null || uri === undefined || !classifyHyperlinkUri(uri).ok) continue;
    const existing = uris.get(uri);
    if (existing !== undefined) {
      existing.push(node.id);
      continue;
    }
    const bytes = encoder.encode(uri).byteLength;
    if (
      uris.size >= MAX_HYPERLINK_ENTRIES ||
      bytes > MAX_HYPERLINK_METADATA_BYTES - metadataBytes
    ) {
      continue;
    }
    uris.set(uri, [node.id]);
    metadataBytes += bytes;
  }
  const allocated = allocateNativeLinkIds([...uris.keys()]);
  const links: CellLinkRecord[] = [];
  for (const [uri, nodeIds] of uris) {
    const id = allocated.get(uri);
    if (id === undefined) throw new Error("native link identity allocation omitted a URI");
    for (const nodeId of nodeIds) ids.set(nodeId, id);
    links.push(Object.freeze({ id, uri }));
  }
  return Object.freeze({ ids, links: Object.freeze(links) });
}

function allocateNativeLinkIds(uris: readonly string[]): ReadonlyMap<string, string> {
  const reserved = new Set<bigint>();
  const bases = new Map<string, bigint>();
  for (const uri of uris) {
    const base = normalizeNativeLinkId(nativeLinkHash(uri));
    bases.set(uri, base);
    reserved.add(base);
  }
  const occupied = new Set<bigint>();
  const allocated = new Map<string, string>();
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
    hash = (hash * LINK_HASH_PRIME) & MAX_UINT64;
  }
  return normalizeNativeLinkId(hash);
}

function normalizeNativeLinkId(value: bigint): bigint {
  const normalized = value & MAX_UINT64;
  return normalized === 0n || normalized === 1n ? 2n : normalized;
}

function nextNativeLinkId(value: bigint): bigint {
  return normalizeNativeLinkId(value === MAX_UINT64 ? 2n : value + 1n);
}
