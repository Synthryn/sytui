import { snapshotNativeMotionIntents } from "../../src/host/native-motion-intent-snapshot.ts";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  decodeSliceMutationBatch,
  HostIdentityReconciler,
  type NativeMotionCancelIntent,
  type NativeMotionStartIntent,
  type SlicePropertyValue,
} from "../../src/jsx/index.ts";

import {
  createNativeMotionFrameTransaction,
  createNativeMotionStartRequest,
  NativeMutationTransactionAllocator,
  stageNativeMotionIntents,
  type NativeMotionFrame,
  type NativeMotionIntentResult,
  type NativeMotionSessionAdapter,
} from "../../src/host/index.ts";

const HANDLE = Object.freeze({ session: 1n, node: 1n, generation: 1n });

function property(id: number, name: string, valueKind: string) {
  return Object.freeze({
    id,
    name,
    mode: "interpolated" as const,
    valueKind,
    invalidation: "paint",
  });
}

function nativeCatalogProperty(name: string) {
  const catalog: unknown = JSON.parse(
    readFileSync(
      new URL("../../../../spec/sytui/styleir-layout-catalog.json", import.meta.url),
      "utf8",
    ),
  );
  if (
    catalog === null ||
    typeof catalog !== "object" ||
    !("acceptedPropertyInventory" in catalog) ||
    !Array.isArray(catalog.acceptedPropertyInventory)
  )
    throw new Error("invalid catalog fixture");
  const entries: readonly unknown[] = catalog.acceptedPropertyInventory;
  const entry = entries.find(
    (value) =>
      value !== null && typeof value === "object" && "name" in value && value.name === name,
  );
  if (
    entry === null ||
    typeof entry !== "object" ||
    !("id" in entry) ||
    typeof entry.id !== "number" ||
    !("valueKind" in entry) ||
    typeof entry.valueKind !== "string"
  )
    throw new Error("missing catalog property");
  return property(entry.id, name, entry.valueKind);
}

function transitionFixture(
  properties: NativeMotionStartIntent["motion"]["transitions"][number]["properties"],
) {
  return {
    properties,
    timing: {
      durationMs: 200,
      delayMs: 0,
      easing: "linear",
      cubicBezier: null,
      steps: null,
      repeat: 1,
      infinite: false,
      fill: "none",
      direction: "normal",
      playState: "running",
    },
    status: "enabled" as const,
    diagnostics: [],
  };
}

function requiredHandle(result: ReturnType<HostIdentityReconciler["reconcile"]>) {
  const handle = result.handles.get("root");
  if (handle === undefined) throw new Error("root handle is missing");
  return handle;
}

function frame(
  sequence: string,
  values: NativeMotionFrame["values"],
  identity = "1",
  generation = "1",
): NativeMotionFrame {
  return Object.freeze({
    identity,
    generation,
    sequence,
    timeMicros: String(Number(sequence) * 16_000),
    phase: "active",
    progress: 5_000,
    easedProgress: 5_000,
    finalFrame: false,
    values,
  });
}

function adapter() {
  const commits: Array<Readonly<{ transaction: string; accepted: boolean; generation: string }>> =
    [];
  const cancels: string[] = [];
  const value: NativeMotionSessionAdapter = {
    start: () => null,
    poll: () => [],
    nextWake: () => null,
    nextWakeDelay: () => null,
    pending: () => 0,
    commit: (motionFrame, transaction, accepted) => {
      commits.push({ transaction, accepted, generation: motionFrame.generation });
      return {
        accepted,
        active: accepted,
        cancelled: !accepted,
        transaction,
        nextWakeMicros: accepted ? "32000" : null,
      };
    },
    cancel: (identity, generation) => {
      cancels.push(`${identity}:${generation}`);
      return true;
    },
  };
  return { value, commits, cancels };
}

describe("native motion transactions", () => {
  it("retains concrete RGBA endpoints under the native semantic border schema", () => {
    const border = nativeCatalogProperty("border-color");
    const intent: NativeMotionStartIntent = {
      kind: "start",
      identity: "root",
      handle: HANDLE,
      from: new Map([["border", { kind: "text", value: "truecolor:000000" }]]),
      to: new Map([["border", { kind: "text", value: "#ffffff80" }]]),
      motion: {
        policy: "full",
        transitions: [transitionFixture([border])],
        keyframes: [],
        animations: [],
        diagnostics: [],
      },
    };
    const request = createNativeMotionStartRequest(intent);
    expect(request.tracks[0]?.from).toMatchObject({
      kind: "color",
      color: { red: 0, green: 0, blue: 0, alpha: 255 },
    });
    expect(request.tracks[0]?.to).toMatchObject({
      kind: "color",
      color: { red: 255, green: 255, blue: 255, alpha: 128 },
    });
  });

  it("skips optional properties absent at both transition endpoints", () => {
    const intent: NativeMotionStartIntent = {
      kind: "start",
      identity: "root",
      handle: HANDLE,
      from: new Map([["opacity", { kind: "integer", value: 0n }]]),
      to: new Map([["opacity", { kind: "integer", value: 255n }]]),
      motion: {
        policy: "full",
        transitions: [
          {
            properties: [
              property(140, "opacity", "fixed-point"),
              nativeCatalogProperty("border-color"),
            ],
            timing: {
              durationMs: 200,
              delayMs: 0,
              easing: "linear",
              cubicBezier: null,
              steps: null,
              repeat: 1,
              infinite: false,
              fill: "none",
              direction: "normal",
              playState: "running",
            },
            status: "enabled",
            diagnostics: [],
          },
        ],
        keyframes: [],
        animations: [],
        diagnostics: [],
      },
    };

    const request = createNativeMotionStartRequest(intent);

    expect(request.tracks).toHaveLength(1);
    expect(request.tracks[0]?.property.name).toBe("opacity");
  });

  it("rejects one-sided optional values and missing required values", () => {
    const intent = (
      properties: NativeMotionStartIntent["motion"]["transitions"][number]["properties"],
      from: ReadonlyMap<string, SlicePropertyValue>,
      to: ReadonlyMap<string, SlicePropertyValue>,
    ): NativeMotionStartIntent => ({
      kind: "start",
      identity: "root",
      handle: HANDLE,
      from,
      to,
      motion: {
        policy: "full",
        transitions: [transitionFixture(properties)],
        keyframes: [],
        animations: [],
        diagnostics: [],
      },
    });
    const opacity = property(140, "opacity", "fixed-point");
    const border = nativeCatalogProperty("border-color");
    const outline = property(194, "outline-color", "color");
    const opacityFrom = new Map<string, SlicePropertyValue>([
      ["opacity", { kind: "integer", value: 0n }],
    ]);
    const opacityTo = new Map<string, SlicePropertyValue>([
      ["opacity", { kind: "integer", value: 255n }],
    ]);
    const oneSidedOptional = intent(
      [opacity, border],
      opacityFrom,
      new Map([...opacityTo, ["border", { kind: "text", value: "truecolor:ffffff" }]]),
    );
    expect(() => createNativeMotionStartRequest(oneSidedOptional)).toThrow(
      "native motion start is missing style border",
    );
    const missingRequired = intent([opacity, border, outline], opacityFrom, opacityTo);
    expect(() => createNativeMotionStartRequest(missingRequired)).toThrow(
      "native motion start is missing style outline-color",
    );
  });

  it("shares one monotonic allocator across interleaved JSX and Rust frames", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const reconciler = new HostIdentityReconciler({ transactionAllocator: allocator });
    const normal = reconciler.reconcile({
      kind: "view",
      key: null,
      props: {},
      children: [],
    });
    const native = adapter();
    const motion = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("1", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "500",
          scale: 3,
        },
        {
          property: property(138, "background-color", "color"),
          kind: "color",
          color: { red: 12, green: 34, blue: 171, alpha: 128 },
        },
      ]),
      handle: requiredHandle(normal),
      revision: normal.batch.revision,
    });
    const next = reconciler.reconcile({
      kind: "view",
      key: null,
      props: { id: "next" },
      children: [],
    });

    expect(normal.batch.operations.at(-1)).toEqual({ kind: "commit", transaction: 1n });
    expect(motion.transaction).toBe("2");
    expect(next.batch.operations.at(-1)).toEqual({ kind: "commit", transaction: 3n });
    expect(decodeSliceMutationBatch(motion.encoded).operations).toEqual([
      {
        kind: "set-style",
        handle: HANDLE,
        name: "opacity",
        value: { kind: "integer", value: 128n },
      },
      {
        kind: "set-style",
        handle: HANDLE,
        name: "background",
        value: { kind: "text", value: "#0c22ab80" },
      },
      { kind: "commit", transaction: 2n },
    ]);
    expect(native.commits).toEqual([]);
    expect(motion.accepted()).toMatchObject({ kind: "accepted", transaction: "2" });
    expect(native.commits).toEqual([{ transaction: "2", accepted: true, generation: "1" }]);
    expect(motion.rejected()).toBe(motion.accepted());
    expect(native.commits).toHaveLength(1);
  });

  it("settles rejection and cancellation through explicit native hooks", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const native = adapter();
    const first = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("1", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "0",
          scale: 3,
        },
      ]),
      handle: HANDLE,
      revision: { major: 0, minor: 4 },
    });
    const second = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("2", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "1000",
          scale: 3,
        },
      ]),
      handle: HANDLE,
      revision: { major: 0, minor: 4 },
    });

    expect(first.rejected()).toMatchObject({ kind: "rejected", transaction: "1" });
    expect(second.cancel()).toEqual({ kind: "cancelled", transaction: "2", cancelled: true });
    expect(native.commits).toEqual([{ transaction: "1", accepted: false, generation: "1" }]);
    expect(native.cancels).toEqual(["1:1"]);
  });

  it("rejects mismatched and stale frame owners before allocating a transaction", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const native = adapter();
    const value = [
      {
        property: property(140, "opacity", "fixed-point"),
        kind: "fixed-point",
        raw: "500",
        scale: 3,
      },
    ] as const;

    expect(() =>
      createNativeMotionFrameTransaction({
        allocator,
        adapter: native.value,
        frame: frame("1", value, "2"),
        handle: HANDLE,
        revision: { major: 0, minor: 4 },
      }),
    ).toThrow(/identity does not match its host node/u);
    expect(() =>
      createNativeMotionFrameTransaction({
        allocator,
        adapter: native.value,
        frame: frame("2", value),
        handle: { ...HANDLE, node: 2n },
        revision: { major: 0, minor: 4 },
      }),
    ).toThrow(/identity does not match its host node/u);

    expect(
      createNativeMotionFrameTransaction({
        allocator,
        adapter: native.value,
        frame: frame("3", value, "2"),
        handle: { ...HANDLE, node: 2n },
        revision: { major: 0, minor: 4 },
      }).transaction,
    ).toBe("1");
    expect(native.commits).toEqual([]);
  });

  it("settles with the native generation instead of the host handle generation", () => {
    const native = adapter();
    const motion = createNativeMotionFrameTransaction({
      allocator: new NativeMutationTransactionAllocator(),
      adapter: native.value,
      frame: frame(
        "1",
        [
          {
            property: property(140, "opacity", "fixed-point"),
            kind: "fixed-point",
            raw: "500",
            scale: 3,
          },
        ],
        "1",
        "7",
      ),
      handle: { ...HANDLE, generation: 99n },
      revision: { major: 0, minor: 4 },
    });

    expect(motion.accepted()).toMatchObject({ kind: "accepted" });
    expect(native.commits).toEqual([{ transaction: "1", accepted: true, generation: "7" }]);
  });

  it("keeps staged intents inert until the normal commit is accepted", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const reconciled = new HostIdentityReconciler({ transactionAllocator: allocator }).reconcile({
      kind: "view",
      key: null,
      props: {},
      children: [],
    });
    const intent: NativeMotionCancelIntent = {
      kind: "cancel",
      identity: "root",
      handle: HANDLE,
    };
    const accepted = vi.fn<(result: NativeMotionIntentResult) => void>();
    const rejected = vi.fn<(result: NativeMotionIntentResult) => void>();
    const cancelled = vi.fn<(result: NativeMotionIntentResult) => void>();
    const staged = stageNativeMotionIntents(
      { ...reconciled, motionIntents: Object.freeze([intent]) },
      { accepted, rejected, cancelled },
    );

    expect(accepted).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(cancelled).not.toHaveBeenCalled();
    expect(staged.accepted()).toMatchObject({ kind: "accepted", transaction: "1" });
    expect(accepted).toHaveBeenCalledOnce();
    expect(staged.rejected()).toBe(staged.accepted());
    expect(rejected).not.toHaveBeenCalled();
  });

  it("rejects rich motion accessors before cloning and retains plain rich input", () => {
    let reads = 0;
    const shadow = {
      offset: { x: -1, y: 2 },
      get blurRadius() {
        reads += 1;
        return 3;
      },
      spread: 4,
      color: { kind: "default" as const },
    };
    const styles = new Map<string, SlicePropertyValue>([
      ["shadow", { kind: "shadow", value: shadow }],
    ]);
    const intent: NativeMotionStartIntent = {
      kind: "start",
      identity: "root",
      handle: HANDLE,
      from: styles,
      to: styles,
      motion: { policy: "full", transitions: [], keyframes: [], animations: [], diagnostics: [] },
    };
    expect(() => snapshotNativeMotionIntents([intent])).toThrow(/accessor/u);
    expect(reads).toBe(0);
    const plain = new Map<string, SlicePropertyValue>([
      [
        "shadow",
        {
          kind: "shadow",
          value: { offset: { x: -1, y: 2 }, blurRadius: 3, spread: 4, color: { kind: "default" } },
        },
      ],
    ]);
    const snapshot = snapshotNativeMotionIntents([{ ...intent, from: plain, to: plain }]);
    expect(snapshot).toEqual([{ ...intent, from: plain, to: plain }]);
  });
});
