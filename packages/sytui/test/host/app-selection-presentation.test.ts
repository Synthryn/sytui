import { createElement } from "react";
import { createTestFrameSource } from "../support/host-source.ts";
import { NativeFacadeRuntime } from "../../src/native-facade-construction.ts";
import { NativeFacadeCapabilities } from "../../src/native-facade-capabilities.ts";
import { SelectionPaintCoordinator } from "../../src/selection-paint.ts";
import {
  publishAcknowledgedNativeCommit,
  publishAcknowledgedNativeMotionCommit,
  flushPendingNativePublicationsForEpoch,
} from "../../src/native-facade-publication.ts";
import type { RootPublicationContext } from "../../src/native-facade-root-apply.ts";
import type { NativeRootCommit } from "../../src/native-root.ts";
import { FramedFakeNativeSession, directSource, element } from "../native-facade-fixtures.ts";
import { FocusManager, type InteractionResult } from "../../src/core/index.ts";
import {
  TerminalInputDecoder,
  ModeLeaseManager,
  SerializedWriter,
  TerminalSession,
  NodeTerminalHost,
  CapabilityLedger,
  ProbeBroker,
  POSIX_TTY_ADAPTER,
  createFacadeInteractionHost,
  createTerminalApp,
  type NativeAppliedCommit,
  type NativeCommitContext,
  NativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type InputInteractionHost,
  type InputInteractionPublicationLease,
  type InputInteractionHostOptions,
  type InputInteractionReceipt,
  type InputParserEvent,
} from "../../src/host/index.ts";
import {
  observeNativeRootProjection,
  consumeNativeRootProjectionReceipt,
  type NativeRootProjectionReceipt,
  shouldRenderTerminalInput,
  terminalPresentationWriter,
  recordTerminalSelectionInput,
  prepareNativePresentationBridge,
  markTerminalPresentationAttempt,
  retireTerminalPresentationLease,
  type RenderPublicationAttempt,
} from "../../src/host/render-publication-private.ts";
import {
  artifacts,
  evidence,
  identity,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import { describe, expect, it, vi } from "vitest";
import { NativeOutputBarrierQueue } from "../../src/host/native-output.ts";
import { NativeOutputCorrelationRegistry } from "../../src/host/native-output-correlation.ts";
import { nativeOutputWrite, reserveNativePresentation } from "../../src/host/native-output-host.ts";
import { createNativeOutputTransaction } from "../../src/host/native-frame-transaction.ts";
import { acceptedPlatformRoute, resource, fixture } from "./app-fixture.ts";

function sessionFixture(): Readonly<{ session: TerminalSession; writes: number[] }> {
  const writes: number[] = [];
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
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

async function modalBridge(onKeyAsync?: InputInteractionHostOptions["onKeyAsync"]): Promise<
  Readonly<{
    host: InputInteractionHost;
    bridge: NativeInteractionRouteBridge;
    focus: FocusManager;
    modalScopeId: string;
  }>
> {
  const focus = new FocusManager();
  const host = createFacadeInteractionHost({
    focus,
    ...(onKeyAsync === undefined ? {} : { onKeyAsync }),
  });
  let bridge: NativeInteractionRouteBridge | null = null;
  try {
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
    bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    const published = bridge.publish(modalEvidence("1"));
    if (!published.ok) throw new Error(published.error.remedy);
    const modalScope = host.artifacts?.focusScopes.find(
      (scope) => scope.modal === true && scope.nodeIds.includes(2n),
    );
    if (
      modalScope === undefined ||
      !focus.state.modalScopeIds.includes(modalScope.id) ||
      focus.state.activeScopeId !== modalScope.id ||
      focus.state.focusedNodeId !== 2n
    )
      throw new Error("native projection did not retain the active modal target");
    return { host, bridge, focus, modalScopeId: modalScope.id };
  } catch (cause: unknown) {
    bridge?.close();
    const results = await Promise.allSettled([bridge?.whenClosed(), host.close()]);
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );
    if (failures.length > 0)
      throw new AggregateError([cause, ...failures], "modal fixture setup and cleanup failed", {
        cause,
      });
    throw cause;
  }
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

function installedProjectionReceipt(
  receipt: NativeRootProjectionReceipt | undefined,
): NativeRootProjectionReceipt {
  if (receipt === undefined)
    throw new Error("ordinary native projection did not produce an installation receipt");
  return receipt;
}

function assertOwner(owner: Readonly<{ active: boolean }>): () => void {
  return () => {
    if (!owner.active) throw new Error("paint owner changed");
  };
}

describe("same-owner native authority presentation", () => {
  it("certifies the installed clone, not its candidate, and consumes only exact one-use authority", async () => {
    const { host, bridge, modalScopeId } = await modalBridge();
    const before = host.artifacts;
    const next = modalEvidence("2");
    const observation = observeNativeRootProjection(bridge, next);
    try {
      expect(bridge.publish(next).ok).toBe(true);
      const receipt = installedProjectionReceipt(observation.finish());
      expect(receipt.before).toBe(before);
      expect(receipt.candidate).not.toBe(receipt.installed);
      expect(host.artifacts).toBe(receipt.installed);
      expect(receipt.installedFocus.modalScopeIds).toEqual([modalScopeId]);
      expect(consumeNativeRootProjectionReceipt(bridge, next, { ...receipt })).toBe(false);
      expect(consumeNativeRootProjectionReceipt(bridge, next, receipt)).toBe(true);
      expect(consumeNativeRootProjectionReceipt(bridge, next, receipt)).toBe(false);
      expect(observation.finish()).toBeUndefined();
    } finally {
      observation.cancel();
      bridge.close();
      await bridge.whenClosed();
      await host.close();
    }
  });

  it("refuses foreign bridge consumption and nested observations without changing ordinary publication", async () => {
    const first = await modalBridge();
    let foreign: Awaited<ReturnType<typeof modalBridge>> | null = null;
    const next = modalEvidence("2");
    const observation = observeNativeRootProjection(first.bridge, next);
    try {
      foreign = await modalBridge();
      const nested = observeNativeRootProjection(first.bridge, next);
      expect(first.bridge.publish(next).ok).toBe(true);
      expect(nested.finish()).toBeUndefined();
      expect(observation.finish()).toBeUndefined();
      const later = modalEvidence("3");
      const fresh = observeNativeRootProjection(first.bridge, later);
      expect(first.bridge.publish(later).ok).toBe(true);
      const receipt = installedProjectionReceipt(fresh.finish());
      expect(consumeNativeRootProjectionReceipt(foreign.bridge, later, receipt)).toBe(false);
      expect(consumeNativeRootProjectionReceipt(first.bridge, later, receipt)).toBe(false);
    } finally {
      observation.cancel();
      first.bridge.close();
      foreign?.bridge.close();
      await Promise.all([
        first.bridge.whenClosed(),
        foreign?.bridge.whenClosed(),
        first.host.close(),
        foreign?.host.close(),
      ]);
    }
  });

  it("advances exact native authority under a real modal lease without replacing artifacts", async () => {
    const { host, bridge, focus } = await modalBridge();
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
    const { host, bridge } = await modalBridge();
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
    const { host, bridge } = await modalBridge();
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
    parser: new TerminalInputDecoder({ routeGeneration: "1" }),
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
    teardown: {
      scheduler: {
        schedule: () => ({ expired: new Promise<void>(() => undefined), cancel: () => undefined }),
      },
      timeoutMs: 100,
    },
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
    const { host, bridge } = await modalBridge(async () => {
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
    const { host, bridge } = await modalBridge();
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

type SelectionFixtureCleanup = () => void | Promise<void>;
async function disposeSelectionFixture(cleanup: SelectionFixtureCleanup[]): Promise<void> {
  const failures: unknown[] = [];
  let dispose = cleanup.pop();
  while (dispose !== undefined) {
    try {
      await dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    dispose = cleanup.pop();
  }
  if (failures.length > 0) throw new AggregateError(failures, "selection fixture cleanup failed");
}

async function projectedSelectionFixture(
  order: "accepted-first" | "projected-first" | "ack-before-accept",
  onFrame?: () => void,
  onLifecycle?: (interaction: InputInteractionHost, focus: FocusManager) => void,
) {
  const state = queuedHostFixture();
  const cleanup: SelectionFixtureCleanup[] = [
    async () => {
      await state.host.close();
    },
  ];
  try {
    await state.host.open();
    const focus = new FocusManager();
    const interaction = createFacadeInteractionHost({ focus }, { columns: 80, rows: 24 });
    cleanup.push(() => interaction.close());
    const semantic = artifacts();
    let lifecycleActive = false;
    const installed = interaction.replaceArtifacts({
      ...semantic,
      lifecycleTargets: [
        {
          nodeId: 2n,
          metadata: {
            onFocus: () => {
              if (lifecycleActive) onLifecycle?.(interaction, focus);
            },
          },
        },
      ],
      targets: semantic.targets.map((target) =>
        target.nodeId === 2n ? { ...target, layer: "modal" as const } : target,
      ),
      focusScopes: [
        { id: "root", nodeIds: [1n] },
        { id: "dialog", nodeIds: [2n], modal: true, parentId: "root", invokerId: 1n },
      ],
    });
    if (!installed.ok || interaction.artifacts === null)
      throw new Error("semantic model installation failed");
    const original = interaction.artifacts;
    const context: NativeCommitContext = {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      frame: "1",
      columns: 80,
      rows: 24,
      targetBindings: [],
    };
    const session = new FramedFakeNativeSession(true);
    cleanup.push(() => session.dispose());
    session.appliedCommitFactory = (transaction) => {
      const geometry = modalEvidence(transaction).commit.geometry;
      if (geometry === undefined) throw new Error("full modal geometry is missing");
      return { ...context, transaction, geometry };
    };
    session.commitWithContext(directSource({ current: null }).source.direct.emptyCommit(), context);
    const applied = session.lastAppliedCommit();
    if (applied === null) throw new Error("native model did not apply its ordinary root");
    const app = createTerminalApp({
      host: state.host,
      interaction,
      resourceProfile: resource(),
      profile: { kind: "plain" },
      render: () => ({
        nativeOnly: true as const,
        nativeFrameId: "1",
        reuseArtifacts: true as const,
      }),
    });
    const source = createTestFrameSource({
      initialState: { version: 0 },
      render: () => createElement("text", null, "ready"),
    });
    const runtime = new NativeFacadeRuntime({
      source,
      rootCommitSource: directSource({ current: null }).rootCommitSource,
      selectionFrame: () => onFrame?.(),
      interaction,
      viewport: { columns: 80, rows: 24 },
      nativeOutputOwnership: "host",
      nativeOutputAuthority: true,
      selectionPaintHost: { app, host: state.host, interaction },
    });
    const capabilities = new NativeFacadeCapabilities(runtime, {});
    capabilities.setSessionLease(() => undefined, session);
    cleanup.push(() => capabilities.releaseSessionLease());
    runtime.started = true;
    const bridge = new NativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "1",
    });
    cleanup.push(async () => {
      bridge.close();
      await bridge.whenClosed();
    });
    runtime.nativeRouteBridge = bridge;
    const root: NativeRootCommit = {
      root: element,
      epoch: 1n,
      phase: "committed",
      artifacts: original,
      frameId: "1",
      viewport: { columns: 80, rows: 24 },
    };
    runtime.committedRootCommit = root;
    let accepted: RootPublicationContext | null = null;
    let waiting: RootPublicationContext | null = null;
    const coordinator = new SelectionPaintCoordinator(
      runtime,
      () => accepted,
      () => capabilities.hasSessionLease(),
    );
    cleanup.push(() => coordinator.retire());
    const attempt: RenderPublicationAttempt = {
      attempt: {},
      hostWriteTransactionId: "root-1",
      targetFrameId: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      sourceArtifacts: original,
      viewport: root.viewport,
    };
    const options = {
      acknowledgement: { accepted: true, transaction: applied.transaction },
      applied,
      currentArtifacts: () => interaction.artifacts,
      interaction,
      routeBridge: bridge,
      pendingCommits: runtime.pendingCommits,
      pendingPublications: runtime.pendingNativePublications,
      onPublished: (commit: NativeInteractionEvidence["commit"] | null) =>
        capabilities.setLastNativeCommit(commit),
      onAcceptedAppliedCommit: (witness: NativeAppliedCommit) => {
        waiting = {
          attempt,
          root,
          fact: { context, applied: witness, nativeMutationTransactionId: witness.transaction },
        };
        if (order === "accepted-first") {
          accepted = waiting;
          coordinator.acceptedRoot();
        }
      },
    };
    const publish = (): void => {
      runtime.pendingCommits.set(applied.transaction, {
        bytes: new Uint8Array(),
        context,
        artifacts: original,
      });
      publishAcknowledgedNativeCommit(options);
    };
    const accept = (): void => {
      accepted = waiting;
      coordinator.acceptedRoot();
    };
    const covered = (): boolean => {
      const event: InputParserEvent = {
        type: "key",
        key: "ArrowLeft",
        modifiers: [],
        routeGeneration: "1",
      };
      coordinator.request({ event, handled: true, changed: false });
      return !shouldRenderTerminalInput(app, [selectedReceipt(event)], false);
    };
    return {
      ...state,
      runtime,
      interaction,
      focus,
      original,
      context,
      applied,
      bridge,
      options,
      publish,
      accept,
      covered,
      updateSource: () => source.setState({ version: 1 }),
      prepareLifecycle: () => {
        focus.focus(null);
        lifecycleActive = true;
      },
      flush: () =>
        flushPendingNativePublicationsForEpoch(
          bridge,
          interaction,
          runtime.pendingNativePublications,
          options.onPublished,
          "1",
        ),
      close: () => disposeSelectionFixture(cleanup),
    };
  } catch (cause: unknown) {
    try {
      await disposeSelectionFixture(cleanup);
    } catch (disposal: unknown) {
      throw new AggregateError([cause, disposal], "selection fixture setup and cleanup failed", {
        cause: disposal,
      });
    }
    throw cause;
  }
}

function publishedSelectionCommit(runtime: {
  readonly lastNativeCommit: NativeInteractionEvidence["commit"] | null;
}): NativeInteractionEvidence["commit"] {
  if (runtime.lastNativeCommit === null)
    throw new Error("ordinary native commit was not published");
  return runtime.lastNativeCommit;
}
const noPublicationReentry = (): void => undefined;

type ProjectedSelectionFixture = Awaited<ReturnType<typeof projectedSelectionFixture>>;
const staleProjectionCustody: readonly (readonly [
  string,
  (state: ProjectedSelectionFixture) => void,
])[] = [
  ["source", (state) => state.updateSource()],
  [
    "style",
    (state) => {
      state.runtime.styleEnvironment = { ...state.runtime.styleEnvironment, colorScheme: "dark" };
    },
  ],
  [
    "native route",
    (state) => {
      state.bridge.setRouteGeneration("2");
    },
  ],
  [
    "native close",
    (state) => {
      state.bridge.close();
    },
  ],
  [
    "root",
    (state) => {
      const root = state.runtime.committedRootCommit;
      if (root === null) throw new Error("committed root is unavailable");
      state.runtime.committedRootCommit = { ...root, root: { ...root.root } };
    },
  ],
  [
    "session",
    (state) => {
      state.runtime.session = null;
    },
  ],
  [
    "viewport",
    (state) => {
      state.runtime.viewport.columns = 79;
    },
  ],
  [
    "output owner",
    (state) => {
      state.runtime.outputContext = { ...state.runtime.outputContext };
    },
  ],
  [
    "focus",
    (state) => {
      const before = state.focus.state.focusedNodeId;
      if (before === null)
        throw new Error("focus fixture has no native-projected target to revoke");
      const changed = state.focus.focus(null);
      if (!changed.ok || state.focus.state.focusedNodeId === before)
        throw new Error("focus fixture did not change native-projected focus custody");
    },
  ],
];

function replaceInstalledProjection(
  interaction: InputInteractionHost,
  installed: InputInteractionHost["artifacts"][],
): void {
  const current = interaction.artifacts;
  if (current === null) throw new Error("installed native projection is missing");
  installed.push(current);
  const replacement = interaction.replaceArtifacts({ ...current });
  if (!replacement.ok) throw new Error(replacement.error.remedy);
}

const changedInstalledFocus: readonly (readonly [string, (focus: FocusManager) => void])[] = [
  [
    "focused target",
    (focus) => {
      focus.focus(null);
    },
  ],
  [
    "selection",
    (focus) => {
      focus.select(2n, true);
    },
  ],
  [
    "modal/active scope",
    (focus) => {
      focus.popModal();
    },
  ],
  [
    "escape actions",
    (focus) => {
      focus.registerEscape({ id: "reentered", kind: "transient" });
    },
  ],
];

describe("ordinary native projection joins selection ownership", () => {
  it("binds accepted semantic A1 after an earlier ACK against A0, before native projection B", async () => {
    const state = await projectedSelectionFixture("ack-before-accept");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
        expect(state.covered()).toBe(false);
      } finally {
        lease.release();
      }
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      const acceptedSemantic = state.interaction.artifacts;
      expect(acceptedSemantic).not.toBe(state.original);
      state.accept();
      expect(state.covered()).toBe(false);
      state.flush();
      expect(state.interaction.artifacts).not.toBe(acceptedSemantic);
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("never rebinds the earlier ACK source custody when semantic A1 is accepted", async () => {
    const state = await projectedSelectionFixture("ack-before-accept");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
      } finally {
        lease.release();
      }
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      state.updateSource();
      state.accept();
      state.flush();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("accepts genuine cloned installation and pure same-scope focus ABA by complete final values", async () => {
    const snapshots: FocusManager["state"][] = [];
    const state = await projectedSelectionFixture(
      "accepted-first",
      undefined,
      (_interaction, focus) => {
        snapshots.push(focus.state);
        focus.focus(null);
        focus.focus(2n);
        snapshots.push(focus.state);
      },
    );
    try {
      state.prepareLifecycle();
      state.publish();
      expect(snapshots).toHaveLength(2);
      expect(snapshots[0]).not.toBe(snapshots[1]);
      expect(snapshots[0]).toEqual(snapshots[1]);
      expect(state.focus.state.focusedNodeId).toBe(2n);
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it.each(changedInstalledFocus)(
    "refuses lifecycle changes to installed %s values",
    async (_name, mutate) => {
      const state = await projectedSelectionFixture(
        "accepted-first",
        undefined,
        (_interaction, focus) => mutate(focus),
      );
      try {
        state.prepareLifecycle();
        state.publish();
        expect(state.interaction.artifacts).not.toBe(state.original);
        expect(state.covered()).toBe(false);
      } finally {
        await state.close();
      }
    },
  );

  it("leaves callback-installed C intact but never adopts it as native installation B", async () => {
    const installed: InputInteractionHost["artifacts"][] = [];
    const state = await projectedSelectionFixture("accepted-first", undefined, (interaction) => {
      replaceInstalledProjection(interaction, installed);
    });
    try {
      state.prepareLifecycle();
      state.publish();
      expect(installed).toHaveLength(1);
      expect(state.interaction.artifacts).not.toBe(installed[0]);
      expect(state.interaction.artifacts).toEqual(installed[0]);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("keeps ordinary lifecycle failure observable without minting paint authority", async () => {
    const state = await projectedSelectionFixture("accepted-first", undefined, () => {
      throw new Error("installed focus observer failed");
    });
    try {
      state.prepareLifecycle();
      expect(() => state.publish()).toThrow(/repair the element lifecycle metadata/);
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it.each(staleProjectionCustody)(
    "rejects changed %s custody before delayed acceptance",
    async (_name, mutate) => {
      const state = await projectedSelectionFixture("projected-first");
      try {
        state.publish();
        mutate(state);
        state.accept();
        expect(state.covered()).toBe(false);
      } finally {
        await state.close();
      }
    },
  );

  it("does not replace an unmatched ordinary receipt with stale motion, recovery or duplicate delivery", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      const commit = publishedSelectionCommit(state.runtime);
      publishAcknowledgedNativeMotionCommit({
        ...state.options,
        currentArtifacts: state.interaction.artifacts,
        context: state.context,
        artifacts: state.original,
        semanticCommitPending: false,
        deferPublicationUntilCommit: false,
      });
      const recoveryContext = { ...state.context, recoveryOfTransaction: "0" };
      state.runtime.pendingCommits.set(state.applied.transaction, {
        bytes: new Uint8Array(),
        context: recoveryContext,
        artifacts: state.original,
      });
      publishAcknowledgedNativeCommit({
        ...state.options,
        onAcceptedAppliedCommit: noPublicationReentry,
      });
      state.options.onPublished(commit);
      state.accept();
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("does not adopt a source update reentered from the publication notification", async () => {
    let update = noPublicationReentry;
    const state = await projectedSelectionFixture("projected-first", () => update());
    update = state.updateSource;
    try {
      state.publish();
      state.accept();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
      state.options.onPublished(publishedSelectionCommit(state.runtime));
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("does not arm after a publication notification throws", async () => {
    const failure = new Error("selection publication observer failed");
    const state = await projectedSelectionFixture("projected-first", () => {
      throw failure;
    });
    try {
      expect(() => state.publish()).toThrow(failure);
      state.accept();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("retires the unmatched ordinary receipt on null and ignores generic restoration", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      const commit = publishedSelectionCommit(state.runtime);
      state.options.onPublished(null);
      state.accept();
      expect(state.covered()).toBe(false);
      state.options.onPublished(commit);
      state.accept();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });

  it("keeps the acceptance lease unavailable until full deferred modal projection succeeds", async () => {
    const state = await projectedSelectionFixture("accepted-first");
    const lease = preparePaintLease(state.interaction);
    try {
      try {
        state.publish();
        expect(state.covered()).toBe(false);
        expect(state.interaction.artifacts).toBe(state.original);
        expect(state.runtime.pendingNativePublications).toHaveLength(1);
      } finally {
        lease.release();
      }
      state.flush();
      expect(state.interaction.artifacts).not.toBe(state.original);
      expect(state.interaction.artifacts?.hitRegions[1]?.rect).toEqual({
        column: 10,
        row: 1,
        width: 5,
        height: 3,
      });
      expect(
        state.interaction.artifacts?.focusScopes.find((scope) => scope.id === "dialog")?.modal,
      ).toBe(true);
      expect(state.covered()).toBe(true);
      state.accept();
      expect(state.covered()).toBe(true);
    } finally {
      await state.close();
    }
  });

  it("joins projected-first custody once and never adopts a same-looking replacement", async () => {
    const state = await projectedSelectionFixture("projected-first");
    try {
      state.publish();
      expect(state.covered()).toBe(false);
      state.accept();
      expect(state.covered()).toBe(true);
      expect(state.interaction.replaceArtifacts({ ...state.original }).ok).toBe(true);
      state.accept();
      expect(state.covered()).toBe(false);
    } finally {
      await state.close();
    }
  });
});
