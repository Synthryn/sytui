import {
  createNativeSession,
  type NativeGeometryHitRegion,
  type NativeHitTestReceipt,
  type NativeInteractionGeometry,
  type NativeSessionHandle,
} from "@sytui/host-node";
import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SlicePropertyValue,
} from "@sytui/jsx";
import { type HitRegion } from "@sytui/core";
import { BenchmarkFailure } from "./benchmarks.ts";
import { nativeCommit, nativeContext } from "./benchmarks-native-support.ts";

export const NATIVE_MAX_NODES_PER_SESSION = 3_000;
const BATCH_CHILDREN = 1_024;
export type HitTestRegionCount = 1_000 | 10_000;

interface Probe {
  readonly label:
    | "overlap"
    | "overlap-edge"
    | "middle"
    | "last"
    | "clip-inside"
    | "outside"
    | "clipped";
  readonly column: number;
  readonly row: number;
}

interface NativeFixture {
  readonly slices: readonly NativeSlice[];
  readonly regionCount: number;
  readonly witnessRegionCount: number;
  readonly probes: readonly Probe[];
}

interface NativeSlice {
  readonly session: NativeSessionHandle;
  readonly geometry: NativeInteractionGeometry;
  readonly globalChildStart: number;
  readonly childCount: number;
}

interface NativeQuery {
  readonly receipt: NativeHitTestReceipt;
  readonly slice: NativeSlice;
}

interface NormalizedHit {
  readonly target: string;
  readonly owner: string;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly layer: NativeHitTestReceipt["layer"];
  readonly paintOrder: number;
}

function nativeHandle(node: number): {
  readonly generation: bigint;
  readonly node: bigint;
  readonly session: bigint;
} {
  return { generation: 1n, node: BigInt(node), session: 1n };
}

function nativeText(value: string): SlicePropertyValue {
  return { kind: "text", value };
}

function nativeBatch(operations: readonly SliceMutation[], transaction: number): Uint8Array {
  return encodeSliceMutationBatch({
    operations: Object.freeze([
      ...operations,
      { kind: "commit", transaction: BigInt(transaction) },
    ]),
    revision: SLICE_PROTOCOL_REVISION,
  });
}

function workloadFailure(message: string): never {
  throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", message);
}

function hitRegionFromNative(region: NativeGeometryHitRegion): HitRegion {
  return Object.freeze({
    targetId: BigInt(region.target.node),
    ownerId: BigInt(region.owner.node),
    rect: Object.freeze({ ...region.rect }),
    clipRect: region.clipRect === null ? null : Object.freeze({ ...region.clipRect }),
    ownerSpan: region.ownerSpan === null ? null : Object.freeze({ ...region.ownerSpan }),
    scrollOffset: Object.freeze({
      column: region.scrollOffset.columns,
      row: region.scrollOffset.rows,
    }),
    layer: "content",
    paintOrder: region.paintOrder,
    visible: region.visible,
    pointerEvents: region.pointerEvents ?? "auto",
    disabled: region.disabled ?? false,
    ...(region.roundedMask === null || region.roundedMask === undefined
      ? {}
      : {
          roundedMask: Object.freeze({
            bounds: Object.freeze({ ...region.roundedMask.bounds }),
            shapeGeneration: region.roundedMask.shapeGeneration,
            data: Object.freeze([...region.roundedMask.data]),
          }),
        }),
  });
}

function fallbackRegions(
  slices: readonly NativeSlice[],
  requestedCount: number,
): readonly HitRegion[] {
  const firstSlice = slices[0];
  const nativeRoot = firstSlice?.geometry.hitRegions?.find((region) => region.target.node === "1");
  if (firstSlice === undefined || nativeRoot === undefined)
    return workloadFailure("native hit-test fixture omitted its root region");
  const rootRect = Object.freeze({
    ...nativeRoot.rect,
    width: requestedCount - 1,
  });
  const rootClip = Object.freeze({ ...rootRect });
  const regions: HitRegion[] = [
    Object.freeze({
      ...hitRegionFromNative(nativeRoot),
      rect: rootRect,
      clipRect: rootClip,
      ownerSpan: rootClip,
    }),
  ];
  for (const slice of slices) {
    const nativeRegions = slice.geometry.hitRegions;
    if (nativeRegions === undefined)
      return workloadFailure("native hit-test geometry did not publish hit regions");
    let skippedRoot = false;
    for (const nativeRegion of nativeRegions) {
      if (nativeRegion.target.node === "1" && !skippedRoot) {
        skippedRoot = true;
        continue;
      }
      const local = hitRegionFromNative(nativeRegion);
      const targetId =
        nativeRegion.target.node === "1"
          ? 1n
          : BigInt(slice.globalChildStart + Number(nativeRegion.target.node));
      const rect = Object.freeze({
        ...local.rect,
        column: local.rect.column + slice.globalChildStart,
      });
      const clipRect = Object.freeze({
        ...(local.clipRect ?? rect),
        column: (local.clipRect ?? rect).column + slice.globalChildStart,
      });
      regions.push(
        Object.freeze({
          ...local,
          targetId,
          ownerId: 1n,
          rect,
          clipRect,
          ownerSpan: rootClip,
          roundedMask:
            local.roundedMask === undefined || local.roundedMask === null
              ? undefined
              : Object.freeze({
                  ...local.roundedMask,
                  bounds: Object.freeze({
                    ...local.roundedMask.bounds,
                    column: local.roundedMask.bounds.column + slice.globalChildStart,
                  }),
                }),
        }),
      );
    }
  }
  const expectedPhysicalCount = requestedCount + slices.length * 2;
  if (regions.length !== expectedPhysicalCount) {
    return workloadFailure(
      `fallback hit-test fixture published ${String(regions.length)} regions, expected ${String(expectedPhysicalCount)}`,
    );
  }
  const roundedIndexes = regions
    .map((region, index) => (region.targetId !== 1n && index % 97 === 0 ? index : -1))
    .filter((index) => index >= 0);
  for (const index of roundedIndexes) {
    const region = regions[index];
    if (region === undefined) continue;
    regions[index] = Object.freeze({
      ...region,
      roundedMask: Object.freeze({
        bounds: Object.freeze({ ...region.rect }),
        shapeGeneration: "1",
        data: Object.freeze(
          Array.from({ length: region.rect.width * region.rect.height }, () => 255),
        ),
      }),
    });
  }
  return Object.freeze(regions);
}

function nativeSlice(
  regionCount: HitTestRegionCount,
  childCount: number,
  globalChildStart: number,
): NativeSlice {
  const targetNodes = Array.from({ length: childCount + 1 }, (_, index) => index + 1);
  const overlap = Object.freeze({
    clipToOwner: true,
    height: 1,
    id: "1000000",
    owner: "1",
    width: 2,
    x: 0,
    y: 0,
    zIndex: 100,
  });
  const clippedBoundary = Object.freeze({
    clipToOwner: true,
    height: 1,
    id: "1000001",
    owner: "1",
    width: 2,
    x: childCount - 1,
    y: 0,
    zIndex: 101,
  });
  const session = createNativeSession({ headless: true });
  try {
    let transaction = 1;
    let nextChild = 2;
    let first = true;
    while (first || nextChild <= childCount + 1) {
      const operations: SliceMutation[] = [];
      if (first) {
        const root = nativeHandle(1);
        operations.push(
          { handle: root, kind: "create-root" },
          {
            handle: root,
            kind: "set-style",
            name: "width",
            value: nativeText(`cells:${String(childCount)}`),
          },
          { handle: root, kind: "set-style", name: "height", value: nativeText("cells:1") },
          { handle: root, kind: "set-style", name: "direction", value: nativeText("row") },
          { handle: root, kind: "set-style", name: "overflow", value: nativeText("clip") },
        );
        first = false;
      }
      const limit = nextChild + BATCH_CHILDREN;
      while (nextChild <= childCount + 1 && nextChild < limit) {
        const handle = nativeHandle(nextChild);
        operations.push({ handle, kind: "create-view", parent: nativeHandle(1) });
        operations.push(
          { handle, kind: "set-style", name: "width", value: nativeText("cells:1") },
          { handle, kind: "set-style", name: "height", value: nativeText("cells:1") },
        );
        nextChild += 1;
      }
      const context = nativeContext(
        String(transaction),
        String(transaction),
        childCount,
        1,
        `hit-test-${String(regionCount)}-${String(globalChildStart)}-${String(transaction)}`,
        nextChild > childCount + 1 ? targetNodes : undefined,
        [overlap, clippedBoundary],
      );
      nativeCommit(session, nativeBatch(operations, transaction), context);
      transaction += 1;
    }
    const geometry = session.lastAppliedCommit?.()?.geometry;
    if (geometry === undefined || geometry.hitRegions?.length !== childCount + 3) {
      return workloadFailure(
        `native hit-test slice published ${String(geometry?.hitRegions?.length ?? 0)} regions, expected ${String(childCount + 3)}`,
      );
    }
    return Object.freeze({ session, geometry, globalChildStart, childCount });
  } catch (error: unknown) {
    session.dispose();
    throw error;
  }
}

function nativeFixture(regionCount: HitTestRegionCount): NativeFixture {
  const childTotal = regionCount - 1;
  const slices: NativeSlice[] = [];
  let remaining = childTotal;
  let globalChildStart = 0;
  try {
    while (remaining > 0) {
      const childCount = Math.min(remaining, NATIVE_MAX_NODES_PER_SESSION - 1);
      slices.push(nativeSlice(regionCount, childCount, globalChildStart));
      remaining -= childCount;
      globalChildStart += childCount;
    }
    if (slices[0] === undefined) {
      return workloadFailure("native hit-test fixture did not create a session slice");
    }
    const middleColumn = Math.floor(childTotal / 2);
    const probes: Probe[] = [
      { label: "overlap", column: 0, row: 0 },
      { label: "overlap-edge", column: 1, row: 0 },
      { label: "middle", column: middleColumn, row: 0 },
      { label: "last", column: childTotal - 2, row: 0 },
      { label: "clip-inside", column: childTotal - 1, row: 0 },
      { label: "outside", column: childTotal, row: 0 },
      { label: "clipped", column: childTotal + 1, row: 0 },
    ];
    const witnessRegionCount = slices.reduce(
      (total, slice) => total + (slice.geometry.hitRegions?.length ?? 0),
      0,
    );
    return Object.freeze({
      slices: Object.freeze(slices),
      regionCount,
      witnessRegionCount,
      probes: Object.freeze(probes),
    });
  } catch (error: unknown) {
    for (const slice of slices) slice.session.dispose();
    throw error;
  }
}

function nativeProbeSlice(
  fixture: NativeFixture,
  probe: Probe,
): Readonly<{ readonly slice: NativeSlice; readonly column: number }> | null {
  const slice = fixture.slices.find(
    (candidate) =>
      probe.column >= candidate.globalChildStart &&
      probe.column < candidate.globalChildStart + candidate.childCount,
  );
  if (slice !== undefined) {
    return Object.freeze({ slice, column: probe.column - slice.globalChildStart });
  }
  const last = fixture.slices[fixture.slices.length - 1];
  return last !== undefined &&
    probe.column >= last.globalChildStart &&
    probe.column <= last.globalChildStart + last.childCount + 1
    ? Object.freeze({ slice: last, column: probe.column - last.globalChildStart })
    : null;
}

function normalizedNativeHit(query: NativeQuery | null, probe: Probe): NormalizedHit | null {
  if (query === null) return null;
  const { receipt, slice } = query;
  const globalNode = (node: string): string =>
    node === "1" ? "1" : String(slice.globalChildStart + Number(node));
  return Object.freeze({
    target: globalNode(receipt.target.node),
    owner: globalNode(receipt.owner.node),
    column: probe.column,
    row: probe.row,
    visibleRect: Object.freeze({
      ...receipt.visibleRect,
      column: receipt.visibleRect.column + slice.globalChildStart,
    }),
    layer: receipt.layer,
    paintOrder: receipt.paintOrder,
  });
}

function queryNative(fixture: NativeFixture, probe: Probe): NativeQuery | null {
  const located = nativeProbeSlice(fixture, probe);
  if (located === null) return null;
  const { slice, column } = located;
  if (slice.session.hitTest === undefined) {
    return workloadFailure("native benchmark artifact does not expose session.hit_test");
  }
  const receipt = slice.session.hitTest(column, probe.row, "7");
  return receipt === null ? null : Object.freeze({ receipt, slice });
}

export { fallbackRegions, nativeFixture, normalizedNativeHit, queryNative };
export type { NativeFixture, NativeQuery, NormalizedHit, Probe };
