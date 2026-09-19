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
  type NativeFrameSnapshot,
  type NativeInteractionGeometry,
} from "@sytui/host-node";
import { resolveViewportTree } from "@sytui/jsx";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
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
import type {
  AppSource,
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
const LINK_HASH_OFFSET = 14_695_981_039_346_656_037n;
const LINK_HASH_PRIME = 1_099_511_628_211n;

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
  const viewport = validateViewport(options.viewport);
  const theme = options.theme ?? DEFAULT_THEME;
  const styleEnvironment = options.styleEnvironment ?? {};
  const source = staticProjectionSource(element, viewport);
  const renderer = dependencies.createRenderRoot({
    defaultViewport: viewport,
    theme: options.theme,
    styleEnvironment: options.styleEnvironment,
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
      styleEnvironment,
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
): AppSource<null> {
  return Object.freeze({
    getSnapshot: (): null => null,
    render: (_state: null, context: RenderContext | undefined): UIElement =>
      resolveViewportTree(element, { viewport: context?.viewport ?? fallbackViewport }),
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
  if (!isViewportRecord(value)) {
    throw new TypeError("viewport must contain positive integer columns and rows");
  }
  const { columns, rows } = value;
  if (columns > 32_768 || rows > 32_768) {
    throw new RangeError("viewport exceeds the supported 32768-cell dimension limit");
  }
  return Object.freeze({ columns, rows });
}

function isViewportRecord(
  value: unknown,
): value is Readonly<{ readonly columns: number; readonly rows: number }> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return (
    isPositiveDimension(Reflect.get(value, "columns")) &&
    isPositiveDimension(Reflect.get(value, "rows"))
  );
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
    Object.freeze({ id: "0", foreground: "default", background: "default", attributes: [] }),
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
  const usedLinkIds = new Set<string>();
  const spans: OwnerSpan[] = native.spans.map((span) => {
    const styleId = styleIds.get(span.styleId);
    if (styleId === undefined) throw new Error("native span references an unknown style");
    const semanticOwner = semanticOwnerForSpan(span, scene, geometry);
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
      hitOwner: hitOwnerForSpan(span, geometry),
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
    spec: Object.freeze({ contractId: "CellFrame" as const, revision: "0.2" as const }),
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

function canonicalJsonHash(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error(normalized.error.code);
  return sha256Text(serializeCanonicalJson(normalized.value));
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
  if (id === 0n) return { foreground: "default", background: "default", attributes: [] };
  const compactMarker = 1n << 63n;
  if ((id & compactMarker) === 0n) {
    return { foreground: "default", background: "default", attributes: [] };
  }
  const attributes: CellStyleRecord["attributes"] = [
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

function semanticOwnerForSpan(
  span: NativeFrameSnapshot["spans"][number],
  scene: SceneSnapshot,
  geometry: NativeInteractionGeometry,
): string {
  const nodes = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) if (!parents.has(child)) parents.set(child, node.id);
  }
  const candidates = geometry.placements.filter((placement) => {
    if (!placement.visible) return false;
    const rect = placement.clippedRect ?? placement.rect;
    return containsRect(rect, span.column, span.row);
  });
  const ranked = candidates.toSorted((left, right) => {
    const leftNode = nodes.get(left.node);
    const rightNode = nodes.get(right.node);
    const semantic =
      Number(rightNode?.semantics !== undefined && rightNode.semantics !== null) -
      Number(leftNode?.semantics !== undefined && leftNode.semantics !== null);
    if (semantic !== 0) return semantic;
    const content = Number(isContentNode(rightNode)) - Number(isContentNode(leftNode));
    if (content !== 0) return content;
    const depth = nodeDepth(right.node, parents) - nodeDepth(left.node, parents);
    if (depth !== 0) return depth;
    return right.sourceOrder - left.sourceOrder;
  });
  return ranked[0]?.node ?? "0";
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
  geometry: NativeInteractionGeometry,
): string | null {
  const regions = geometry.hitRegions
    ?.filter((region) => containsRect(region.rect, span.column, span.row))
    .toSorted((left, right) => right.paintOrder - left.paintOrder);
  return regions?.[0]?.owner.node ?? null;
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
