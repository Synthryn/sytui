export interface NativeGeometryRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeGeometrySize {
  readonly width: number;
  readonly height: number;
}

export interface NativeGeometryScroll {
  readonly columns: number;
  readonly rows: number;
}

export interface NativeGeometryTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

/** Commit identity and viewport that produced one native geometry snapshot. */
export interface NativeGeometryWitness {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
}

export interface NativeGeometryPlacement {
  readonly node: string;
  readonly generation: string;
  readonly owner: string | null;
  readonly nativeNode: string;
  readonly nativeOwner: string | null;
  readonly rect: NativeGeometryRect;
  readonly contentRect: NativeGeometryRect;
  readonly clippedRect: NativeGeometryRect | null;
  readonly scrollExtent: NativeGeometrySize;
  readonly scrollOffset: NativeGeometryScroll;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly backdrop?: boolean;
  /** Generation-bound modal scope for this placement, when present. */
  readonly modalScope?: NativeGeometryTarget | null;
}

export interface NativeGeometryHitRegion {
  readonly target: NativeGeometryTarget;
  readonly owner: NativeGeometryTarget;
  readonly rect: NativeGeometryRect;
  readonly clipRect: NativeGeometryRect | null;
  readonly ownerSpan: NativeGeometryRect | null;
  readonly scrollOffset: NativeGeometryScroll;
  readonly visible: boolean;
  readonly paintOrder: number;
  readonly backdrop?: boolean;
  /** Generation-bound modal scope for this hit target, when present. */
  readonly modalScope?: NativeGeometryTarget | null;
}

/** Bounded native placement geometry captured by one applied frame. */
export interface NativeInteractionGeometry {
  readonly geometryHash: string;
  /** Optional for compatibility with pre-witness native artifacts. */
  readonly witness?: NativeGeometryWitness;
  /** Responsive conditions selected by the native layout solve. */
  readonly activeConditions?: readonly string[];
  readonly placements: readonly NativeGeometryPlacement[];
  /** Native hit geometry is present on witness-capable artifacts. */
  readonly hitRegions?: readonly NativeGeometryHitRegion[];
}

const MAX_NATIVE_GEOMETRY_PLACEMENTS = 65_536;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT32 = 4_294_967_295;
const MIN_INT32 = -2_147_483_648;
const MAX_INT32 = 2_147_483_647;

type NativeGeometryRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is NativeGeometryRecord {
  return value !== null && typeof value === "object";
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUint32(value: unknown): value is number {
  return isSafeCount(value) && value <= MAX_UINT32;
}

function isInt32(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= MIN_INT32 &&
    value <= MAX_INT32
  );
}

function nativeUint64(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
  allowZero = true,
): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw fail(`${label} must be a canonical unsigned 64-bit integer`, artifactPath);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_UINT64 || (!allowZero && parsed === 0n)) {
    throw fail(`${label} is out of range`, artifactPath);
  }
  return parsed.toString(10);
}

function nativeGeometryRect(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryRect {
  if (!isRecord(value)) throw fail(`${label} is not an object`, artifactPath);
  const column = value.column;
  const row = value.row;
  const width = value.width;
  const height = value.height;
  if (!isInt32(column) || !isInt32(row) || !isUint32(width) || !isUint32(height)) {
    throw fail(`${label} contains invalid bounded cell coordinates`, artifactPath);
  }
  return Object.freeze({ column, row, width, height });
}

function nativeGeometryTarget(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryTarget {
  if (!isRecord(value)) throw fail(`${label} is not an object`, artifactPath);
  const node = nativeUint64(value.node, `${label}.node`, artifactPath, fail, false);
  const generation = nativeUint64(
    value.generation,
    `${label}.generation`,
    artifactPath,
    fail,
    false,
  );
  const nativeNode = nativeUint64(
    value.native_node ?? value.nativeNode ?? value.node,
    `${label}.nativeNode`,
    artifactPath,
    fail,
    false,
  );
  return Object.freeze({ node, generation, nativeNode });
}

function nativeGeometryWitness(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryWitness {
  if (!isRecord(value)) throw fail("native geometry witness is not an object", artifactPath);
  const transaction = nativeUint64(
    value.transaction,
    "native geometry witness transaction",
    artifactPath,
    fail,
  );
  const sessionGeneration = nativeUint64(
    value.session_generation ?? value.sessionGeneration,
    "native geometry witness session generation",
    artifactPath,
    fail,
    false,
  );
  const sceneRevision = nativeUint64(
    value.scene_revision ?? value.sceneRevision,
    "native geometry witness scene revision",
    artifactPath,
    fail,
  );
  const rootEpoch = nativeUint64(
    value.root_epoch ?? value.rootEpoch,
    "native geometry witness root epoch",
    artifactPath,
    fail,
  );
  const columns = value.columns;
  const rows = value.rows;
  if (!isUint32(columns) || !isUint32(rows) || columns === 0 || rows === 0) {
    throw fail("native geometry witness viewport dimensions are invalid", artifactPath);
  }
  return Object.freeze({
    transaction,
    sessionGeneration,
    sceneRevision,
    rootEpoch,
    columns,
    rows,
  });
}

function nativeGeometryHitRegion(
  value: unknown,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): NativeGeometryHitRegion {
  if (!isRecord(value)) {
    throw fail(
      `the artifact returned an invalid native hit region at index ${index}`,
      artifactPath,
    );
  }
  const clipValue = value.clip_rect ?? value.clipRect;
  const ownerSpanValue = value.owner_span ?? value.ownerSpan;
  const scrollValue = value.scroll_offset ?? value.scrollOffset;
  if (scrollValue === undefined || typeof value.visible !== "boolean") {
    throw fail(`native hit region ${index} has malformed metadata`, artifactPath);
  }
  if (!isRecord(scrollValue)) {
    throw fail(`native hit region ${index} scroll offset is not an object`, artifactPath);
  }
  const columns = scrollValue.columns ?? scrollValue.column;
  const rows = scrollValue.rows ?? scrollValue.row;
  const paintOrder = value.paint_order ?? value.paintOrder;
  const backdrop = value.backdrop;
  const modalScopeValue = value.modal_scope === undefined ? value.modalScope : value.modal_scope;
  if (
    !isUint32(columns) ||
    !isUint32(rows) ||
    !isUint32(paintOrder) ||
    (backdrop !== undefined && typeof backdrop !== "boolean")
  ) {
    throw fail(`native hit region ${index} has malformed bounded metadata`, artifactPath);
  }
  return Object.freeze({
    target: nativeGeometryTarget(
      value.target,
      `native hit region ${index} target`,
      artifactPath,
      fail,
    ),
    owner: nativeGeometryTarget(
      value.owner,
      `native hit region ${index} owner`,
      artifactPath,
      fail,
    ),
    rect: nativeGeometryRect(value.rect, `native hit region ${index} rect`, artifactPath, fail),
    clipRect:
      clipValue === null || clipValue === undefined
        ? null
        : nativeGeometryRect(clipValue, `native hit region ${index} clip rect`, artifactPath, fail),
    ownerSpan:
      ownerSpanValue === null || ownerSpanValue === undefined
        ? null
        : nativeGeometryRect(
            ownerSpanValue,
            `native hit region ${index} owner span`,
            artifactPath,
            fail,
          ),
    scrollOffset: Object.freeze({ columns, rows }),
    visible: value.visible,
    paintOrder,
    backdrop: backdrop ?? false,
    ...(modalScopeValue === undefined
      ? {}
      : {
          modalScope:
            modalScopeValue === null
              ? null
              : nativeGeometryTarget(
                  modalScopeValue,
                  `native hit region ${index} modal scope`,
                  artifactPath,
                  fail,
                ),
        }),
  });
}

interface NativeGeometryPlacementFields {
  readonly contentRect: unknown;
  readonly clippedValue: unknown;
  readonly extentWidth: number;
  readonly extentHeight: number;
  readonly scrollColumns: number;
  readonly scrollRows: number;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
  readonly backdrop: boolean;
}

function nativeGeometryPlacementFields(
  value: NativeGeometryRecord,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): NativeGeometryPlacementFields {
  const contentRect = value.content_rect ?? value.contentRect;
  const clippedValue = value.clipped_rect ?? value.clippedRect;
  const scrollExtent = value.scroll_extent ?? value.scrollExtent;
  const scrollOffset = value.scroll_offset ?? value.scrollOffset;
  const visible = value.visible;
  const isOverlay = value.is_overlay ?? value.isOverlay;
  const zIndex = value.z_index ?? value.zIndex;
  const sourceOrder = value.source_order ?? value.sourceOrder;
  const backdrop = value.backdrop;
  const extentWidth = isRecord(scrollExtent) ? scrollExtent.width : undefined;
  const extentHeight = isRecord(scrollExtent) ? scrollExtent.height : undefined;
  const scrollColumns = isRecord(scrollOffset)
    ? (scrollOffset.columns ?? scrollOffset.column)
    : undefined;
  const scrollRows = isRecord(scrollOffset) ? (scrollOffset.rows ?? scrollOffset.row) : undefined;
  if (
    contentRect === undefined ||
    scrollExtent === undefined ||
    scrollOffset === undefined ||
    typeof visible !== "boolean" ||
    typeof isOverlay !== "boolean" ||
    !isInt32(zIndex) ||
    !isUint32(sourceOrder) ||
    (backdrop !== undefined && typeof backdrop !== "boolean")
  ) {
    throw fail(
      `the artifact returned malformed native geometry placement fields at index ${index}`,
      artifactPath,
    );
  }
  if (!isUint32(extentWidth) || !isUint32(extentHeight)) {
    throw fail(
      `the artifact returned malformed native scroll extent at index ${index}`,
      artifactPath,
    );
  }
  if (!isUint32(scrollColumns) || !isUint32(scrollRows)) {
    throw fail(
      `the artifact returned malformed native scroll offset at index ${index}`,
      artifactPath,
    );
  }
  return {
    contentRect,
    clippedValue,
    extentWidth,
    extentHeight,
    scrollColumns,
    scrollRows,
    visible,
    isOverlay,
    zIndex,
    sourceOrder,
    backdrop: backdrop ?? false,
  };
}

function nativeGeometryPlacement(
  value: unknown,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): NativeGeometryPlacement {
  if (!isRecord(value)) {
    throw fail(
      `the artifact returned an invalid native geometry placement at index ${index}`,
      artifactPath,
    );
  }
  const node = nativeUint64(
    value.node,
    `geometry placement ${index} node`,
    artifactPath,
    fail,
    false,
  );
  const nativeNode = nativeUint64(
    value.native_node ?? value.nativeNode ?? value.node,
    `geometry placement ${index} native node`,
    artifactPath,
    fail,
    false,
  );
  const generation = nativeUint64(
    value.generation,
    `geometry placement ${index} generation`,
    artifactPath,
    fail,
    false,
  );
  const ownerValue = value.owner ?? value.owner_id ?? null;
  const owner =
    ownerValue === null
      ? null
      : nativeUint64(ownerValue, `geometry placement ${index} owner`, artifactPath, fail, false);
  const nativeOwnerValue = value.native_owner ?? value.nativeOwner ?? ownerValue;
  const nativeOwner =
    nativeOwnerValue === null
      ? null
      : nativeUint64(
          nativeOwnerValue,
          `geometry placement ${index} native owner`,
          artifactPath,
          fail,
          false,
        );
  const fields = nativeGeometryPlacementFields(value, artifactPath, index, fail);
  const modalScopeValue = value.modal_scope === undefined ? value.modalScope : value.modal_scope;
  return Object.freeze({
    node,
    generation,
    owner,
    nativeNode,
    nativeOwner,
    rect: nativeGeometryRect(value.rect, `geometry placement ${index} rect`, artifactPath, fail),
    contentRect: nativeGeometryRect(
      fields.contentRect,
      `geometry placement ${index} content rect`,
      artifactPath,
      fail,
    ),
    clippedRect:
      fields.clippedValue === null || fields.clippedValue === undefined
        ? null
        : nativeGeometryRect(
            fields.clippedValue,
            `geometry placement ${index} clipped rect`,
            artifactPath,
            fail,
          ),
    scrollExtent: Object.freeze({ width: fields.extentWidth, height: fields.extentHeight }),
    scrollOffset: Object.freeze({
      columns: fields.scrollColumns,
      rows: fields.scrollRows,
    }),
    visible: fields.visible,
    isOverlay: fields.isOverlay,
    zIndex: fields.zIndex,
    sourceOrder: fields.sourceOrder,
    backdrop: fields.backdrop,
    ...(modalScopeValue === undefined
      ? {}
      : {
          modalScope:
            modalScopeValue === null
              ? null
              : nativeGeometryTarget(
                  modalScopeValue,
                  `geometry placement ${index} modal scope`,
                  artifactPath,
                  fail,
                ),
        }),
  });
}

export type NativeGeometryFailure = (message: string, artifactPath: string) => Error;

export function parseNativeGeometry(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeInteractionGeometry | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || !Array.isArray(value.placements)) {
    throw fail("the artifact returned an invalid native geometry snapshot", artifactPath);
  }
  if (value.placements.length > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
    throw fail("the artifact returned too many native geometry placements", artifactPath);
  }
  const hash = value.geometry_hash ?? value.geometryHash;
  const geometryHash = nativeUint64(hash, "native geometry hash", artifactPath, fail);
  const placements = value.placements.map((placement: unknown, index: number) =>
    nativeGeometryPlacement(placement, artifactPath, index, fail),
  );
  const witnessValue = value.witness;
  const witness =
    witnessValue === undefined
      ? undefined
      : nativeGeometryWitness(witnessValue, artifactPath, fail);
  const hitRegionsValue = value.hit_regions ?? value.hitRegions;
  if (hitRegionsValue !== undefined && !Array.isArray(hitRegionsValue)) {
    throw fail("the artifact returned invalid native hit geometry", artifactPath);
  }
  const hitRegions = hitRegionsValue?.map((region: unknown, index: number) =>
    nativeGeometryHitRegion(region, artifactPath, index, fail),
  );
  const activeConditionsValue = value.active_conditions ?? value.activeConditions;
  if (
    activeConditionsValue !== undefined &&
    (!Array.isArray(activeConditionsValue) ||
      !activeConditionsValue.every((condition: unknown) => typeof condition === "string"))
  ) {
    throw fail("the artifact returned invalid native layout conditions", artifactPath);
  }
  const nodes = new Set<string>();
  const nativeNodes = new Set<string>();
  for (const placement of placements) {
    if (nodes.has(placement.node)) {
      throw fail(
        `the artifact returned duplicate native geometry node ${placement.node}`,
        artifactPath,
      );
    }
    if (nativeNodes.has(placement.nativeNode)) {
      throw fail(
        `the artifact returned duplicate native geometry native node ${placement.nativeNode}`,
        artifactPath,
      );
    }
    nodes.add(placement.node);
    nativeNodes.add(placement.nativeNode);
  }
  return Object.freeze({
    geometryHash,
    ...(witness === undefined ? {} : { witness }),
    ...(activeConditionsValue === undefined
      ? {}
      : { activeConditions: Object.freeze([...activeConditionsValue]) }),
    placements: Object.freeze(placements),
    ...(hitRegions === undefined ? {} : { hitRegions: Object.freeze(hitRegions) }),
  });
}
