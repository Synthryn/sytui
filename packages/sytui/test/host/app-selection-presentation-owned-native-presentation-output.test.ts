import { omitUndefined } from "../../src/runtime/optional.ts";
import { type InputEvent } from "../../src/host/index.ts";
import {
  observeNativeRootProjection,
  consumeNativeRootProjectionReceipt,
  shouldRenderTerminalInput,
  terminalPresentationWriter,
  recordTerminalSelectionInput,
  prepareNativePresentationBridge,
} from "../../src/host/render-publication-private.ts";
import { nativeInputAdmission, nativeInputRecord } from "./native-interaction-fixtures.ts";
import { describe, expect, it, vi } from "vitest";
import { NativeOutputBarrierQueue } from "../../src/host/native-output.ts";
import { NativeOutputCorrelationRegistry } from "../../src/host/native-output-correlation.ts";
import { nativeOutputWrite, reserveNativePresentation } from "../../src/host/native-output-host.ts";
import { createNativeOutputTransaction } from "../../src/host/native-frame-transaction.ts";
import { acceptedPlatformRoute, resource, fixture } from "./app-fixture.ts";
import {
  sessionFixture,
  watermark,
  currentRoute,
  modalEvidence,
  modalBridge,
  preparePaintLease,
  installedProjectionReceipt,
  assertOwner,
  queuedHostFixture,
  hostTransaction,
  startQueuedHost,
  selectedReceipt,
  currentSelectionOwner,
  requiredReceipt,
} from "./app-selection-presentation-support.ts";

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
          evidence: omitUndefined(changed),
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

describe("selection input occurrence coverage", () => {
  it("keeps native receipt-array forwarding but refuses replayed or reconstructed events", () => {
    const app = {};
    const event: InputEvent = {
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
    const original: InputEvent = { ...event };
    recordTerminalSelectionInput(app, original, currentSelectionOwner);
    expect(shouldRenderTerminalInput(app, [selectedReceipt({ ...original })], false)).toBe(true);
  });

  it("does not suppress mixed batches, changed source custody or deferred renders", () => {
    const app = {};
    const event: InputEvent = {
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
    const next: InputEvent = { ...event };
    recordTerminalSelectionInput(app, next, () => false);
    expect(shouldRenderTerminalInput(app, [selectedReceipt(next)], false)).toBe(true);
    const deferred: InputEvent = { ...event };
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
