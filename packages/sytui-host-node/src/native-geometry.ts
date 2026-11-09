import { types as nodeTypes } from "node:util";

import { NATIVE_WIRE_LIMITS } from "@sytui/spec";
import {
  parseNativeGeometryVisibleChildAnchor,
  validateNativeGeometryVisibleChildAnchors,
} from "./native-geometry-visible-anchor.ts";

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

/** Generation-bound direct child and row offsets for one visible scroll anchor. */
export interface NativeGeometryVisibleChildAnchor {
  readonly child: NativeGeometryTarget;
  readonly intraChildRow: number;
  readonly viewportRow: number;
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
  /** Measured visible direct-child anchor for a vertically scrollable placement. */
  readonly visibleChildAnchor?: NativeGeometryVisibleChildAnchor | null;
}

/**
 * Native applied hit geometry, not a projection of semantic interaction policy.
 * Optional pointerEvents and disabled values may differ from Button.disabled
 * and semantic hit-region policy; use current semantic artifacts and validated
 * native routing to determine effective input eligibility.
 */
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
  readonly pointerEvents?: "auto" | "none";
  readonly disabled?: boolean;
  readonly roundedMask?: NativeGeometryMask | null;
}

interface NativeGeometryMask {
  readonly bounds: NativeGeometryRect;
  readonly depth: number;
  readonly shapeGeneration: string;
  readonly data: Uint8Array;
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
const MAX_NATIVE_GEOMETRY_HIT_REGIONS = MAX_NATIVE_GEOMETRY_PLACEMENTS;
const MAX_NATIVE_GEOMETRY_ACTIVE_CONDITIONS = NATIVE_WIRE_LIMITS.maxRecords;
const MAX_NATIVE_GEOMETRY_ACTIVE_CONDITION_BYTES = NATIVE_WIRE_LIMITS.maxTextBytes;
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

function nativeGeometryArray(
  value: unknown,
  label: string,
  maximum: number,
  artifactPath: string,
  fail: NativeGeometryFailure,
  invalidMessage: string,
  limitMessage: string,
): readonly unknown[] {
  const isProxy = value !== null && typeof value === "object" && nodeTypes.isProxy(value);
  if (isProxy) {
    throw fail(`the artifact returned ${label} as a proxy`, artifactPath);
  }
  if (!Array.isArray(value)) throw fail(invalidMessage, artifactPath);

  let lengthDescriptor: PropertyDescriptor | undefined;
  try {
    lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  } catch {
    throw fail(`the artifact returned ${label} with an unreadable length`, artifactPath);
  }
  const lengthValue: unknown = lengthDescriptor?.value;
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthValue !== "number" ||
    !Number.isSafeInteger(lengthValue) ||
    lengthValue < 0
  ) {
    throw fail(`the artifact returned ${label} with an invalid length`, artifactPath);
  }
  if (lengthValue > maximum) throw fail(limitMessage, artifactPath);
  let keys: PropertyKey[];
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    throw fail(`the artifact returned ${label} with unreadable metadata`, artifactPath);
  }
  if (keys.length !== lengthValue + 1) {
    throw fail(`the artifact returned ${label} that was sparse or accessor-backed`, artifactPath);
  }

  const entries: unknown[] = [];
  for (let index = 0; index < lengthValue; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    } catch {
      throw fail(`the artifact returned ${label} with unreadable entries`, artifactPath);
    }
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw fail(`the artifact returned ${label} that was sparse or accessor-backed`, artifactPath);
    }
    entries.push(descriptor.value);
  }
  return entries;
}

function nativeGeometryStringBytes(
  values: readonly unknown[],
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): readonly string[] {
  const encoder = new TextEncoder();
  const scratch = new Uint8Array(MAX_NATIVE_GEOMETRY_ACTIVE_CONDITION_BYTES + 1);
  let bytes = 0;
  for (const value of values) {
    if (typeof value !== "string") {
      throw fail(`the artifact returned invalid ${label}`, artifactPath);
    }
    const encoded = encoder.encodeInto(value, scratch);
    if (
      encoded.read !== value.length ||
      encoded.written > MAX_NATIVE_GEOMETRY_ACTIVE_CONDITION_BYTES - bytes
    ) {
      throw fail(`the artifact returned too many ${label} bytes`, artifactPath);
    }
    bytes += encoded.written;
  }
  return values.map((value) => {
    if (typeof value !== "string")
      throw fail(`the artifact returned invalid ${label}`, artifactPath);
    return value;
  });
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
  const { pointerEvents, disabled, roundedMask } = nativeGeometryHitMetadata(
    value,
    clipValue,
    artifactPath,
    index,
    fail,
  );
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
    pointerEvents,
    disabled,
    roundedMask,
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

function nativeGeometryHitMetadata(
  value: NativeGeometryRecord,
  clipValue: unknown,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): Readonly<{
  readonly pointerEvents: "auto" | "none";
  readonly disabled: boolean;
  readonly roundedMask: NativeGeometryMask | null;
}> {
  const pointerEventsValue = value.pointer_events ?? value.pointerEvents;
  const disabledValue = value.disabled;
  const roundedMaskValue = value.rounded_mask ?? value.roundedMask;
  if (
    pointerEventsValue !== undefined &&
    pointerEventsValue !== "auto" &&
    pointerEventsValue !== "none"
  ) {
    throw fail(`native hit region ${index} pointer-events is invalid`, artifactPath);
  }
  if (disabledValue !== undefined && typeof disabledValue !== "boolean") {
    throw fail(`native hit region ${index} disabled state is invalid`, artifactPath);
  }
  const roundedMask =
    roundedMaskValue === undefined || roundedMaskValue === null
      ? null
      : nativeGeometryMask(roundedMaskValue, artifactPath, index, fail);
  if (roundedMask !== null && clipValue !== null && clipValue !== undefined) {
    const clip = nativeGeometryRect(
      clipValue,
      `native hit region ${index} clip rect`,
      artifactPath,
      fail,
    );
    if (
      clip.column !== roundedMask.bounds.column ||
      clip.row !== roundedMask.bounds.row ||
      clip.width !== roundedMask.bounds.width ||
      clip.height !== roundedMask.bounds.height
    ) {
      throw fail(`native hit region ${index} rounded mask bounds are stale`, artifactPath);
    }
  }
  return Object.freeze({
    pointerEvents: pointerEventsValue ?? "auto",
    disabled: disabledValue ?? false,
    roundedMask,
  });
}

function nativeGeometryMask(
  value: unknown,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): NativeGeometryMask {
  if (!isRecord(value))
    throw fail(`native hit region ${index} rounded mask is not an object`, artifactPath);
  const depth = value.depth;
  if (!isUint32(depth))
    throw fail(`native hit region ${index} rounded mask depth is invalid`, artifactPath);
  const shapeGeneration = nativeUint64(
    value.shape_generation ?? value.shapeGeneration,
    `native hit region ${index} rounded mask shape generation`,
    artifactPath,
    fail,
    false,
  );
  const rawData = value.data;
  let data: Uint8Array;
  if (rawData instanceof Uint8Array) {
    data = new Uint8Array(rawData);
  } else if (Array.isArray(rawData) && rawData.every((entry) => isUint32(entry) && entry <= 255)) {
    data = Uint8Array.from(rawData);
  } else {
    throw fail(`native hit region ${index} rounded mask data is invalid`, artifactPath);
  }
  const bounds = nativeGeometryRect(
    value.bounds,
    `native hit region ${index} rounded mask bounds`,
    artifactPath,
    fail,
  );
  const pixels = bounds.width * bounds.height;
  if (!Number.isSafeInteger(pixels) || data.length !== pixels) {
    throw fail(`native hit region ${index} rounded mask data is stale`, artifactPath);
  }
  return Object.freeze({
    bounds,
    depth,
    shapeGeneration,
    data,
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
  const visibleChildAnchor = parseNativeGeometryVisibleChildAnchor(
    value,
    artifactPath,
    index,
    fail,
    nativeGeometryTarget,
  );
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
    ...(visibleChildAnchor === undefined ? {} : { visibleChildAnchor }),
  });
}

export type NativeGeometryFailure = (message: string, artifactPath: string) => Error;

interface NativeGeometryEnvelope {
  readonly geometryHash: string;
  readonly witness?: NativeGeometryWitness;
  readonly activeConditions?: readonly string[];
}

function nativeGeometryEnvelope(
  value: NativeGeometryRecord,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryEnvelope {
  const hash = value.geometry_hash ?? value.geometryHash;
  const geometryHash = nativeUint64(hash, "native geometry hash", artifactPath, fail);
  const witnessValue = value.witness;
  const witness =
    witnessValue === undefined
      ? undefined
      : nativeGeometryWitness(witnessValue, artifactPath, fail);
  const activeConditionsValue = value.active_conditions ?? value.activeConditions;
  const activeConditionValues =
    activeConditionsValue === undefined
      ? undefined
      : nativeGeometryArray(
          activeConditionsValue,
          "native layout conditions",
          MAX_NATIVE_GEOMETRY_ACTIVE_CONDITIONS,
          artifactPath,
          fail,
          "the artifact returned invalid native layout conditions",
          "the artifact returned too many native layout conditions",
        );
  const activeConditions =
    activeConditionValues === undefined
      ? undefined
      : nativeGeometryStringBytes(
          activeConditionValues,
          "native layout condition",
          artifactPath,
          fail,
        );
  return {
    geometryHash,
    ...(witness === undefined ? {} : { witness }),
    ...(activeConditions === undefined
      ? {}
      : { activeConditions: Object.freeze([...activeConditions]) }),
  };
}

function nativeGeometryPlacements(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryPlacement[] {
  return nativeGeometryArray(
    value,
    "native geometry placements",
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    artifactPath,
    fail,
    "the artifact returned an invalid native geometry snapshot",
    "the artifact returned too many native geometry placements",
  ).map((placement: unknown, index: number) =>
    nativeGeometryPlacement(placement, artifactPath, index, fail),
  );
}

function nativeGeometryHitRegions(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryHitRegion[] {
  return nativeGeometryArray(
    value,
    "native hit regions",
    MAX_NATIVE_GEOMETRY_HIT_REGIONS,
    artifactPath,
    fail,
    "the artifact returned invalid native hit geometry",
    "the artifact returned too many native geometry hit regions",
  ).map((region: unknown, index: number) =>
    nativeGeometryHitRegion(region, artifactPath, index, fail),
  );
}

export function parseNativeGeometry(
  value: unknown,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeInteractionGeometry | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) {
    throw fail("the artifact returned an invalid native geometry snapshot", artifactPath);
  }
  const placements = nativeGeometryPlacements(value.placements, artifactPath, fail);
  const envelope = nativeGeometryEnvelope(value, artifactPath, fail);
  const hitRegionsValue = value.hit_regions ?? value.hitRegions;
  const hitRegions =
    hitRegionsValue === undefined
      ? undefined
      : nativeGeometryHitRegions(hitRegionsValue, artifactPath, fail);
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
  validateNativeGeometryVisibleChildAnchors(placements, artifactPath, fail);
  return Object.freeze({
    ...envelope,
    placements: Object.freeze(placements),
    ...(hitRegions === undefined ? {} : { hitRegions: Object.freeze(hitRegions) }),
  });
}

function hitRegionKey(region: NativeGeometryHitRegion): string {
  return `${region.target.nativeNode}/${region.owner.nativeNode}`;
}

function removedKeys(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): readonly string[] {
  const keys = nativeGeometryArray(
    value,
    label,
    MAX_NATIVE_GEOMETRY_PLACEMENTS,
    artifactPath,
    fail,
    `the artifact returned invalid ${label}`,
    `the artifact returned too many ${label}`,
  );
  for (const key of keys) {
    if (typeof key !== "string") throw fail(`the artifact returned invalid ${label}`, artifactPath);
  }
  return keys as readonly string[];
}

/**
 * Rebuilds the full applied geometry from the native event drain, which sends
 * only entries that changed since the previous drained witness (`delta`) or a
 * complete snapshot. Every drained witness must pass through `apply` in order;
 * after a throw the native side must also drop its baseline.
 */
export class NativeGeometryAssembler {
  readonly #placements = new Map<string, NativeGeometryPlacement>();
  readonly #nodes = new Map<string, string>();
  #hitRegions: Map<string, NativeGeometryHitRegion> | undefined;
  #primed = false;
  #placementList: readonly NativeGeometryPlacement[] = Object.freeze([]);
  #hitRegionList: readonly NativeGeometryHitRegion[] | undefined;

  reset(): void {
    this.#placements.clear();
    this.#nodes.clear();
    this.#hitRegions = undefined;
    this.#hitRegionList = undefined;
    this.#placementList = Object.freeze([]);
    this.#primed = false;
  }

  apply(
    value: unknown,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): NativeInteractionGeometry | null {
    try {
      return this.#apply(value, artifactPath, fail);
    } catch (cause: unknown) {
      this.reset();
      throw cause;
    }
  }

  #apply(
    value: unknown,
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): NativeInteractionGeometry | null {
    if (value === null || value === undefined) return null;
    if (!isRecord(value) || value.delta !== true) {
      const full = parseNativeGeometry(value, artifactPath, fail);
      if (full !== null) this.#load(full);
      return full;
    }
    if (!this.#primed) {
      throw fail("the artifact returned a geometry delta without a baseline", artifactPath);
    }
    const envelope = nativeGeometryEnvelope(value, artifactPath, fail);
    const changedPlacements = nativeGeometryPlacements(value.placements, artifactPath, fail);
    const removedPlacements = removedKeys(
      value.removed_placements ?? value.removedPlacements,
      "native removed placements",
      artifactPath,
      fail,
    );
    const hitRegionsValue = value.hit_regions ?? value.hitRegions;
    const changedHitRegions =
      hitRegionsValue === undefined
        ? []
        : nativeGeometryHitRegions(hitRegionsValue, artifactPath, fail);
    const removedHitRegions = removedKeys(
      value.removed_hit_regions ?? value.removedHitRegions,
      "native removed hit regions",
      artifactPath,
      fail,
    );
    if (
      this.#hitRegions === undefined &&
      (changedHitRegions.length > 0 || removedHitRegions.length > 0)
    ) {
      throw fail("the artifact returned a hit region delta without a baseline", artifactPath);
    }
    const placementsChanged = this.#mergePlacements(
      changedPlacements,
      removedPlacements,
      artifactPath,
      fail,
    );
    const hitRegionsChanged = this.#mergeHitRegions(
      changedHitRegions,
      removedHitRegions,
      artifactPath,
      fail,
    );
    if (placementsChanged) {
      this.#placementList = Object.freeze([...this.#placements.values()]);
      validateNativeGeometryVisibleChildAnchors(this.#placementList, artifactPath, fail);
    }
    if (hitRegionsChanged && this.#hitRegions !== undefined) {
      this.#hitRegionList = Object.freeze([...this.#hitRegions.values()]);
    }
    return Object.freeze({
      ...envelope,
      placements: this.#placementList,
      ...(this.#hitRegionList === undefined ? {} : { hitRegions: this.#hitRegionList }),
    });
  }

  #load(full: NativeInteractionGeometry): void {
    this.reset();
    for (const placement of full.placements) {
      this.#placements.set(placement.nativeNode, placement);
      this.#nodes.set(placement.node, placement.nativeNode);
    }
    this.#placementList = full.placements;
    this.#primed = true;
    if (full.hitRegions === undefined) return;
    const regions = new Map<string, NativeGeometryHitRegion>();
    for (const region of full.hitRegions) regions.set(hitRegionKey(region), region);
    this.#hitRegions = regions;
    this.#hitRegionList = full.hitRegions;
    // A repeated key cannot be addressed by a delta; native never sends one for it.
    if (regions.size !== full.hitRegions.length) this.#primed = false;
  }

  #mergePlacements(
    changed: readonly NativeGeometryPlacement[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): boolean {
    if (changed.length === 0 && removed.length === 0) return false;
    for (const nativeNode of removed) {
      const old = this.#placements.get(nativeNode);
      if (old === undefined) {
        throw fail(`the artifact removed unknown native geometry node ${nativeNode}`, artifactPath);
      }
      this.#placements.delete(nativeNode);
      this.#nodes.delete(old.node);
    }
    for (const placement of changed) {
      const old = this.#placements.get(placement.nativeNode);
      if (old !== undefined) this.#nodes.delete(old.node);
    }
    const seen = new Set<string>();
    for (const placement of changed) {
      if (seen.has(placement.nativeNode)) {
        throw fail(
          `the artifact returned duplicate native geometry native node ${placement.nativeNode}`,
          artifactPath,
        );
      }
      seen.add(placement.nativeNode);
      if (this.#nodes.has(placement.node)) {
        throw fail(
          `the artifact returned duplicate native geometry node ${placement.node}`,
          artifactPath,
        );
      }
      this.#nodes.set(placement.node, placement.nativeNode);
      this.#placements.set(placement.nativeNode, placement);
    }
    if (this.#placements.size > MAX_NATIVE_GEOMETRY_PLACEMENTS) {
      throw fail("the artifact returned too many native geometry placements", artifactPath);
    }
    return true;
  }

  #mergeHitRegions(
    changed: readonly NativeGeometryHitRegion[],
    removed: readonly string[],
    artifactPath: string,
    fail: NativeGeometryFailure,
  ): boolean {
    const regions = this.#hitRegions;
    if (regions === undefined || (changed.length === 0 && removed.length === 0)) return false;
    for (const key of removed) {
      if (!regions.delete(key)) {
        throw fail(`the artifact removed unknown native hit region ${key}`, artifactPath);
      }
    }
    const seen = new Set<string>();
    for (const region of changed) {
      const key = hitRegionKey(region);
      if (seen.has(key)) {
        throw fail(`the artifact returned duplicate native hit region ${key}`, artifactPath);
      }
      seen.add(key);
      regions.set(key, region);
    }
    if (regions.size > MAX_NATIVE_GEOMETRY_HIT_REGIONS) {
      throw fail("the artifact returned too many native geometry hit regions", artifactPath);
    }
    return true;
  }
}
