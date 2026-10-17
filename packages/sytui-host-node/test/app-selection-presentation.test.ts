import { FocusManager, type InteractionResult } from "@sytui/core";
import {
  InputParser,
  ModeLeaseManager,
  SerializedWriter,
  TerminalSession,
  NodeTerminalHost,
  CapabilityLedger,
  ProbeBroker,
  POSIX_TTY_ADAPTER,
  createFacadeInteractionHost,
  NativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type InputInteractionHost,
  type InputInteractionPublicationLease,
  type InputInteractionHostOptions,
  type InputInteractionReceipt,
  type InputParserEvent,
} from "../src/index.ts";
import {
  shouldRenderTerminalInput,
  terminalPresentationWriter,
  recordTerminalSelectionInput,
  prepareNativePresentationBridge,
  markTerminalPresentationAttempt,
  retireTerminalPresentationLease,
  type RenderPublicationAttempt,
} from "../src/render-publication-private.ts";
import {
  artifacts,
  evidence,
  identity,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import { describe, expect, it, vi } from "vitest";
import { NativeOutputBarrierQueue } from "../src/native-output.ts";
import { NativeOutputCorrelationRegistry } from "../src/native-output-correlation.ts";
import { nativeOutputWrite, reserveNativePresentation } from "../src/native-output-host.ts";
import { createNativeOutputTransaction } from "../src/native-frame-transaction.ts";
import { acceptedPlatformRoute, resource, fixture } from "./app-fixture.ts";

function sessionFixture(): Readonly<{ session: TerminalSession; writes: number[] }> {
  const writes: number[] = [];
  const session = new TerminalSession({
    parser: new InputParser({ routeGeneration: "1" }),
    writer: new SerializedWriter({
      write: (bytes, offset) => {
        writes.push(...bytes.subarray(offset));
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
    }),
    modes: new ModeLeaseManager({ read: () => "disabled", set: () => undefined }),
    routeGeneration: "1",
    surfaceId: "selection-presentation-test",
  });
  return { session, writes };
}

const watermark = (transaction: string) => ({ transaction, frame: "1", rootEpoch: "1" });

describe("owned native presentation output", () => {
  it("does not let an unbound or canceled same-frame ACK complete a later reservation", async () => {
    const barriers = new NativeOutputBarrierQueue();
    const first = barriers.reserveOwned("1", "1");
    first.bind(watermark("11"));
    const failure = new Error("retired owner");
    first.cancel(failure);
    await expect(first.completion).rejects.toBe(failure);
    const next = barriers.reserveOwned("1", "1");
    let settled = false;
    void next.completion.then(() => {
      settled = true;
      return undefined;
    });
    barriers.complete(watermark("11"));
    next.bind(watermark("12"));
    barriers.complete(watermark("11"));
    await Promise.resolve();
    expect(settled).toBe(false);
    barriers.complete(watermark("12"));
    await next.completion;
    expect(settled).toBe(true);
  });

  it("reserves and consumes correlation before the producing zero-output ACK", async () => {
    const { session } = sessionFixture();
    const barriers = new NativeOutputBarrierQueue();
    const correlations = new NativeOutputCorrelationRegistry();
    await session.open();
    try {
      correlations.stage({ frame: "1", rootEpoch: "1" });
      const route = acceptedPlatformRoute().route;
      const transaction = createNativeOutputTransaction({
        transactionId: "2",
        targetFrameId: "1",
        routeEvidence: route,
        capabilitySnapshot: { routeGeneration: "1", evidence: [] },
        resourceProfile: resource(),
        modeEpoch: session.snapshot.mode.epoch,
      });
      const { reservation } = reserveNativePresentation(
        transaction,
        "1",
        session,
        correlations,
        barriers,
      );
      expect(correlations.peek("1")).toBeUndefined();
      reservation.bind(watermark("3"));
      barriers.complete(watermark("3"));
      await reservation.completion;
    } finally {
      await session.close();
    }
  });

  it("checks live ownership at queued send admission without restamping stale bytes", async () => {
    const { session, writes } = sessionFixture();
    const barriers = new NativeOutputBarrierQueue();
    const blocked = Promise.withResolvers<void>();
    const owner = { active: true };
    await session.open();
    try {
      const pending = blocked.promise.then(() =>
        nativeOutputWrite(
          Uint8Array.of(65),
          watermark("3"),
          session,
          1,
          () => undefined,
          barriers,
          currentRoute(owner),
        ),
      );
      owner.active = false;
      blocked.resolve();
      await expect(pending).rejects.toThrow("paint owner revoked");
      expect(writes).toEqual([]);
      expect(session.snapshot.baselineFrameId).toBeNull();
    } finally {
      blocked.resolve();
      await session.close();
    }
  });
});

function currentRoute(owner: Readonly<{ active: boolean }>): () => string {
  return () => {
    if (!owner.active) throw new Error("paint owner revoked");
    return "1";
  };
}

describe("terminal step selection-only rendering", () => {
  it("consumes exact selection input without dropping an independent render request", async () => {
    let current = true;
    const state = fixture({
      reads: [
        { outcome: "input", input: "\u001b[A" },
        { outcome: "input", input: "\u001b[B" },
      ],
      onKey: (event) => {
        recordTerminalSelectionInput(state.app, event, () => current);
        return true;
      },
    });
    try {
      await state.app.start();
      const first = await state.app.step();
      expect(first.events[0]?.handled).toBe(true);
      expect(state.frames).toHaveLength(1);
      current = false;
      await state.app.step();
      expect(state.frames).toHaveLength(2);
    } finally {
      await state.app.close();
    }
  });
});

function modalEvidence(transaction: string): NativeInteractionEvidence {
  const value = evidence();
  const placements = ["1", "2"].map((node, index) => {
    const rect = { column: index * 9 + 1, row: 1, width: 5, height: 3 };
    return {
      node,
      generation: "1",
      owner: null,
      nativeNode: node,
      nativeOwner: null,
      rect,
      contentRect: rect,
      clippedRect: null,
      scrollExtent: { width: 5, height: 3 },
      scrollOffset: { columns: 0, rows: 0 },
      visible: true,
      isOverlay: index === 1,
      zIndex: index,
      sourceOrder: index,
      modalScope: index === 1 ? { node: "2", generation: "1", nativeNode: "2" } : null,
    };
  });
  return {
    ...value,
    hitRegions: [
      {
        target: identity(1n),
        owner: identity(1n),
        rect: placements[0]?.rect ?? { column: 1, row: 1, width: 5, height: 3 },
        layer: "content",
        visible: true,
      },
      {
        target: identity(2n),
        owner: identity(2n),
        rect: placements[1]?.rect ?? { column: 10, row: 1, width: 5, height: 3 },
        layer: "modal",
        visible: true,
      },
    ],
    commit: {
      ...value.commit,
      transaction,
      geometry: {
        geometryHash: "same-geometry",
        witness: {
          transaction,
          sessionGeneration: "1",
          sceneRevision: "1",
          rootEpoch: "1",
          columns: 80,
          rows: 24,
        },
        placements,
        hitRegions: placements.map((placement, index) => ({
          target: { node: placement.node, nativeNode: placement.node, generation: "1" },
          owner: { node: placement.node, nativeNode: placement.node, generation: "1" },
          rect: placement.rect,
          clipRect: null,
          ownerSpan: null,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder: index,
          modalScope: placement.modalScope,
        })),
      },
    },
  };
}

function modalBridge(onKeyAsync?: InputInteractionHostOptions["onKeyAsync"]): Readonly<{
  host: InputInteractionHost;
  bridge: NativeInteractionRouteBridge;
  focus: FocusManager;
}> {
  const focus = new FocusManager();
  const host = createFacadeInteractionHost({
    focus,
    ...(onKeyAsync === undefined ? {} : { onKeyAsync }),
  });
  const semantic = artifacts();
  const modal = {
    ...semantic,
    targets: semantic.targets.map((target) =>
      target.nodeId === 2n ? { ...target, layer: "modal" as const } : target,
    ),
    focusScopes: [
      { id: "root", nodeIds: [1n] },
      { id: "dialog", nodeIds: [2n], modal: true, parentId: "root", invokerId: 1n },
    ],
  };
  const replaced = host.replaceArtifacts(modal);
  if (!replaced.ok) throw new Error(replaced.error.remedy);
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: "1",
    routeGeneration: "native-1",
  });
  const published = bridge.publish(modalEvidence("1"));
  if (!published.ok) throw new Error(published.error.remedy);
  const pushed = focus.pushModal("dialog");
  if (!pushed.ok) throw new Error(pushed.error.remedy);
  return { host, bridge, focus };
}

function preparePaintLease(host: InputInteractionHost): Readonly<{
  attempt: RenderPublicationAttempt;
  lease: InputInteractionPublicationLease;
  release: () => void;
}> {
  const acquired = host.acquirePublicationLease();
  if (!acquired.ok) throw new Error(acquired.error.remedy);
  const lease = acquired.value;
  const attempt: RenderPublicationAttempt = {
    attempt: {},
    hostWriteTransactionId: "paint-1",
    targetFrameId: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    viewport: { columns: 80, rows: 24 },
    sourceArtifacts: host.artifacts,
  };
  markTerminalPresentationAttempt(attempt, host, lease, new AbortController().signal);
  return {
    attempt,
    lease,
    release: () => {
      retireTerminalPresentationLease(lease);
      const released = host.releasePublicationLease(lease);
      if (!released.ok) throw new Error(released.error.remedy);
    },
  };
}

function assertOwner(owner: Readonly<{ active: boolean }>): () => void {
  return () => {
    if (!owner.active) throw new Error("paint owner changed");
  };
}

describe("same-owner native authority presentation", () => {
  it("advances exact native authority under a real modal lease without replacing artifacts", async () => {
    const { host, bridge, focus } = modalBridge();
    const baseline = host.artifacts;
    const modalStack = [...focus.state.modalScopeIds];
    const paint = preparePaintLease(host);
    try {
      const receipt = prepareNativePresentationBridge(bridge, {
        ...paint,
        baselineTransaction: "1",
        transaction: "2",
        evidence: modalEvidence("2"),
        current: () => undefined,
      });
      receipt.assertCurrent();
      expect(host.artifacts).toBe(baseline);
      receipt.commit();
      expect(host.artifacts).toBe(baseline);
      expect(focus.state.modalScopeIds).toEqual(modalStack);
      expect(() => receipt.commit()).toThrow(/custody/);
    } finally {
      paint.release();
    }
    try {
      const [fresh] = await bridge.dispatchInputRecordsBatchAsync(
        [
          nativeInputRecord(1, {
            type: "key",
            key: "ArrowLeft",
            modifiers: [],
            routeGeneration: "native-source",
          }),
        ],
        [{ ...nativeInputAdmission(1), transaction: "2" }],
      );
      expect(fresh?.ok).toBe(true);
      expect(host.artifacts).toBe(baseline);
    } finally {
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });

  it("refuses changed hit geometry before authority admission, retaining old input", async () => {
    const { host, bridge } = modalBridge();
    const baseline = host.artifacts;
    const paint = preparePaintLease(host);
    const candidate = modalEvidence("2");
    const changed = {
      ...candidate,
      hitRegions: candidate.hitRegions?.map((region) => ({
        ...region,
        rect: { ...region.rect, column: region.rect.column + 1 },
      })),
    };
    try {
      expect(() =>
        prepareNativePresentationBridge(bridge, {
          ...paint,
          baselineTransaction: "1",
          transaction: "2",
          evidence: changed,
          current: () => undefined,
        }),
      ).toThrow(/artifact|geometry|target/);
      expect(host.artifacts).toBe(baseline);
    } finally {
      paint.release();
    }
    try {
      const [old] = await bridge.dispatchInputRecordsBatchAsync(
        [
          nativeInputRecord(1, {
            type: "key",
            key: "ArrowLeft",
            modifiers: [],
            routeGeneration: "native-source",
          }),
        ],
        [nativeInputAdmission(1)],
      );
      expect(old?.ok).toBe(true);
    } finally {
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });

  it("does not consume a prepared receipt after route revocation or owner reentry", async () => {
    const { host, bridge } = modalBridge();
    const paint = preparePaintLease(host);
    const owner = { active: true };
    try {
      const receipt = prepareNativePresentationBridge(bridge, {
        ...paint,
        baselineTransaction: "1",
        transaction: "2",
        evidence: modalEvidence("2"),
        current: assertOwner(owner),
      });
      owner.active = false;
      expect(() => receipt.commit()).toThrow("paint owner changed");
      owner.active = true;
      bridge.setRouteGeneration("native-2");
      expect(() => receipt.commit()).toThrow(/custody/);
    } finally {
      paint.release();
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });
});

function queuedHostFixture(): Readonly<{
  host: NodeTerminalHost;
  session: TerminalSession;
  writes: number[];
  entered: PromiseWithResolvers<void>;
  release: PromiseWithResolvers<void>;
}> {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const writes: number[] = [];
  const session = new TerminalSession({
    parser: new InputParser({ routeGeneration: "1" }),
    writer: new SerializedWriter({
      write: async (bytes, offset) => {
        if (bytes[0] === 88) {
          entered.resolve();
          await release.promise;
        }
        writes.push(...bytes.subarray(offset));
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
    }),
    modes: new ModeLeaseManager({ read: () => "disabled", set: () => undefined }),
    routeGeneration: "1",
    surfaceId: "queued-selection-presentation-test",
  });
  const route = acceptedPlatformRoute().route;
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: { acquire: (context) => ({ ...context, release: () => undefined }) },
    querySink: { send: () => undefined },
  });
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    route: {
      kind: "posix-tty",
      adapterVersion: "0.1",
      configurationRevision: "0.1",
      route,
      profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
    },
    capabilities,
    probes,
    session,
    clock: { now: () => 0 },
    handle: {
      open: () => ({ outcome: "opened" }),
      read: () => ({ outcome: "eof" }),
      close: () => ({ outcome: "closed" }),
    },
  });
  host.enableNativeOutputAuthority();
  host.attachNativeOutputAuthority(() => {
    host.markNativeOutputReady();
    host.acknowledgeNativeOutput(watermark("1"));
  });
  return { host, session, writes, entered, release };
}

function hostTransaction(
  host: NodeTerminalHost,
  transactionId: string,
): ReturnType<typeof createNativeOutputTransaction> {
  const accepted = host.snapshot.acceptedRoute;
  if (accepted === null) throw new Error("test host route was not opened");
  return createNativeOutputTransaction({
    transactionId,
    targetFrameId: "1",
    routeEvidence: accepted.route,
    capabilitySnapshot: host.snapshot.capabilities.capabilities,
    resourceProfile: resource(),
    modeEpoch: host.snapshot.session.mode.epoch,
  });
}

async function startQueuedHost(host: NodeTerminalHost): Promise<void> {
  await host.open();
  host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
  await host.writeNativeOnly(hostTransaction(host, "1"));
}

describe("actual private host write-tail admission", () => {
  it("revokes queued paint before the actual session.send behind another host write", async () => {
    const state = queuedHostFixture(),
      owner = { active: true };
    const send = vi.spyOn(state.session, "send");
    try {
      await startQueuedHost(state.host);
      const writer = terminalPresentationWriter(state.host);
      state.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
      const paint = await writer.reserve(
        hostTransaction(state.host, "2"),
        "1",
        currentRoute(owner),
      );
      paint.reservation.bind(watermark("3"));
      const previous = state.host.writeNativeOutput(Uint8Array.of(88), {
        transaction: "2",
        frame: "2",
        rootEpoch: "1",
      });
      await state.entered.promise;
      const output = writer.write(
        Uint8Array.of(89),
        watermark("3"),
        paint.reservation,
        currentRoute(owner),
      );
      owner.active = false;
      state.release.resolve();
      await previous;
      await expect(output).rejects.toThrow("paint owner revoked");
      await expect(paint.reservation.completion).rejects.toThrow("paint owner revoked");
      expect(send).toHaveBeenCalledOnce();
      expect(state.writes).toEqual([88]);
    } finally {
      state.release.resolve();
      send.mockRestore();
      await state.host.close();
    }
  });

  it("releases reservation readiness before producer output and completes exact zero output", async () => {
    const state = queuedHostFixture(),
      owner = { active: true };
    const send = vi.spyOn(state.session, "send");
    try {
      await startQueuedHost(state.host);
      const writer = terminalPresentationWriter(state.host);
      state.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
      const paint = await writer.reserve(
        hostTransaction(state.host, "2"),
        "1",
        currentRoute(owner),
      );
      paint.reservation.bind(watermark("3"));
      await writer.write(Uint8Array.of(89), watermark("3"), paint.reservation, currentRoute(owner));
      await paint.reservation.completion;
      expect(send).toHaveBeenCalledOnce();
      expect(state.writes).toEqual([89]);
      state.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "1" });
      const empty = await writer.reserve(
        hostTransaction(state.host, "3"),
        "1",
        currentRoute(owner),
      );
      empty.reservation.bind(watermark("4"));
      await writer.settle(watermark("4"), empty.reservation, currentRoute(owner));
      await empty.reservation.completion;
      expect(send).toHaveBeenCalledOnce();
      expect(state.writes).toEqual([89]);
    } finally {
      state.release.resolve();
      send.mockRestore();
      await state.host.close();
    }
  });
});

function selectedReceipt(event: InputParserEvent): InputInteractionReceipt {
  return {
    event,
    command: null,
    handled: true,
    keyboard: null,
    pointer: null,
    route: "keyboard",
    targetId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  };
}

const currentSelectionOwner = (): boolean => true;

describe("selection input occurrence coverage", () => {
  it("keeps native receipt-array forwarding but refuses replayed or reconstructed events", () => {
    const app = {};
    const event: InputParserEvent = {
      type: "key",
      key: "ArrowLeft",
      modifiers: [],
      routeGeneration: "1",
    };
    recordTerminalSelectionInput(app, event, currentSelectionOwner);
    const receipt = selectedReceipt(event);
    expect(shouldRenderTerminalInput(app, [receipt].slice(), false)).toBe(false);
    expect(shouldRenderTerminalInput(app, [receipt], false)).toBe(true);
    recordTerminalSelectionInput(app, event, currentSelectionOwner);
    expect(shouldRenderTerminalInput(app, [receipt], false)).toBe(true);
    const original: InputParserEvent = { ...event };
    recordTerminalSelectionInput(app, original, currentSelectionOwner);
    expect(shouldRenderTerminalInput(app, [selectedReceipt({ ...original })], false)).toBe(true);
  });

  it("does not suppress mixed batches, changed source custody or deferred renders", () => {
    const app = {};
    const event: InputParserEvent = {
      type: "key",
      key: "ArrowLeft",
      modifiers: [],
      routeGeneration: "1",
    };
    recordTerminalSelectionInput(app, event, currentSelectionOwner);
    expect(
      shouldRenderTerminalInput(
        app,
        [selectedReceipt(event), selectedReceipt({ ...event })],
        false,
      ),
    ).toBe(true);
    const next: InputParserEvent = { ...event };
    recordTerminalSelectionInput(app, next, () => false);
    expect(shouldRenderTerminalInput(app, [selectedReceipt(next)], false)).toBe(true);
    const deferred: InputParserEvent = { ...event };
    recordTerminalSelectionInput(app, deferred, currentSelectionOwner);
    expect(shouldRenderTerminalInput(app, [selectedReceipt(deferred)], true)).toBe(true);
  });

  it("retains the ordinary real-step command even with a selection continuation mark", async () => {
    const state = fixture();
    try {
      await state.app.start();
      state.focus.focus(2n);
      const result = await state.interaction.dispatchAsync({
        type: "key",
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
      });
      const receipt = requiredReceipt(result);
      expect(receipt.command?.commandId).toBe("button.activate");
      recordTerminalSelectionInput(state.app, receipt.event, currentSelectionOwner);
      expect(shouldRenderTerminalInput(state.app, [receipt], false)).toBe(true);
    } finally {
      await state.app.close();
    }
  });
});

function requiredReceipt(
  result: InteractionResult<InputInteractionReceipt>,
): InputInteractionReceipt {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}

describe("authorized route settlement before paint", () => {
  it("refuses paint while an already authorized callback continues, without dropping that callback", async () => {
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    let completed = 0;
    const { host, bridge } = modalBridge(async () => {
      entered.resolve();
      await release.promise;
      completed += 1;
      return true;
    });
    const pending = bridge.dispatchInputRecordsBatchAsync(
      [
        nativeInputRecord(1, {
          type: "key",
          key: "ArrowLeft",
          modifiers: [],
          routeGeneration: "native-source",
        }),
      ],
      [nativeInputAdmission(1)],
    );
    try {
      await entered.promise;
      const paint = preparePaintLease(host);
      try {
        expect(() =>
          prepareNativePresentationBridge(bridge, {
            ...paint,
            baselineTransaction: "1",
            transaction: "2",
            evidence: modalEvidence("2"),
            current: () => undefined,
          }),
        ).toThrow(/settled/);
      } finally {
        paint.release();
      }
      release.resolve();
      const [result] = await pending;
      expect(result?.ok).toBe(true);
      expect(completed).toBe(1);
    } finally {
      release.resolve();
      await Promise.allSettled([pending]);
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });
});

const noReentry = (): void => undefined;

describe("native presentation receipt reentry", () => {
  it("rejects recursive consume during a guard without changing native authority", async () => {
    const { host, bridge } = modalBridge();
    const paint = preparePaintLease(host);
    const reentry: { operation: () => void } = { operation: noReentry };
    try {
      const receipt = prepareNativePresentationBridge(bridge, {
        ...paint,
        baselineTransaction: "1",
        transaction: "2",
        evidence: modalEvidence("2"),
        current: () => reentry.operation(),
      });
      reentry.operation = receipt.commit;
      expect(() => receipt.commit()).toThrow(/reentered/);
      reentry.operation = noReentry;
      expect(() => receipt.commit()).toThrow(/consumed/);
    } finally {
      paint.release();
    }
    try {
      const [baseline] = await bridge.dispatchInputRecordsBatchAsync(
        [
          nativeInputRecord(1, {
            type: "key",
            key: "ArrowLeft",
            modifiers: [],
            routeGeneration: "native-source",
          }),
        ],
        [nativeInputAdmission(1)],
      );
      expect(baseline?.ok).toBe(true);
    } finally {
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });
});
