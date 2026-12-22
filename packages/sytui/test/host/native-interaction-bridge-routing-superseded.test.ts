import {
  artifacts,
  evidence,
  keyEvent,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
} from "./native-interaction-fixtures.ts";
import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputEvent,
  type SemanticEventBatch,
} from "../../src/host/index.ts";
import {
  NativeInputRouteCancellation,
  attachNativeBatchRouteCancellation,
  attachNativeEventRouteCancellation,
} from "../../src/host/native-input-private.ts";

import {
  deferred,
  requireInputReceipt,
  bridgeFixture,
  queuedNativeRouteFixture,
  text,
  commit,
  focusedArtifacts,
  enter,
  arrow,
  admitted,
} from "./native-interaction-bridge-support.ts";

const at12 = <T extends object>(receipt: T) => ({
  ...receipt,
  column: 12,
  visibleRect: { column: 12, row: 2, width: 1, height: 1 },
});

describe("native interaction route bridge", () => {
  it.each([
    { kind: "records", change: "supersede" },
    { kind: "records", change: "cancel" },
    { kind: "semantic", change: "supersede" },
    { kind: "semantic", change: "cancel" },
  ] as const)(
    "checks $change when queued $kind input actually starts",
    async ({ kind, change }) => {
      const fixture = queuedNativeRouteFixture(kind, change);
      const blocker = fixture.host.dispatchAsync({
        type: "key",
        key: "blocker",
        modifiers: [],
        routeGeneration: "other-interaction",
      });
      await fixture.entered.promise;
      const queued = fixture.enqueue();
      fixture.changeAuthority();
      fixture.release.resolve();
      await blocker;
      expect(await queued).toMatchObject([
        { ok: false, error: { code: "interaction-target-invalid" } },
      ]);
      expect(fixture.seen).toEqual([]);
      await fixture.host.close();
    },
  );

  it("projects native geometry while preserving TypeScript command semantics", () => {
    const { bridge, commandsSeen, host } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    expect(host.artifacts?.hitRegions[0]?.rect).toEqual({
      column: 1,
      row: 1,
      width: 5,
      height: 3,
    });
    expect(host.artifacts?.hitRegions[0]?.layer).toBe("content");

    expect(bridge.dispatch(keyEvent(1n, "Enter"))).toMatchObject({
      ok: true,
      value: {
        route: "keyboard",
        targetId: 1n,
        command: { commandId: "activate" },
      },
    });
    expect(bridge.dispatch(pointerEvent(2n, "press", 12, 2n))).toMatchObject({
      ok: true,
      value: { route: "pointer", targetId: 2n },
    });
    expect(bridge.dispatch(pointerEvent(2n, "release", 12, 3n))).toMatchObject({
      ok: true,
      value: { route: "pointer", targetId: 2n, command: { commandId: "activate" } },
    });
    expect(commandsSeen).toEqual(["activate", "activate"]);
  });

  it("routes every lossless native parser record through typed receipts", async () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const events: InputEvent[] = [
      { type: "text", text: "typed", routeGeneration: "native-source" },
      {
        type: "key",
        key: "ArrowUp",
        modifiers: ["shift"],
        eventType: "repeat",
        routeGeneration: "native-source",
      },
      { type: "paste", text: "pasted", routeGeneration: "native-source" },
      {
        type: "mouse",
        action: "press",
        button: "primary",
        column: 2,
        row: 2,
        delta: 0,
        modifiers: [],
        routeGeneration: "native-source",
      },
      { type: "focus", focused: true, routeGeneration: "native-source" },
      {
        type: "reply",
        kind: "csi",
        command: "R",
        payload: "1;2",
        routeGeneration: "native-source",
      },
      {
        type: "control",
        kind: "csi",
        command: "z",
        recognized: false,
        routeGeneration: "native-source",
      },
      { type: "resize", columns: 80, rows: 24, routeGeneration: "native-source" },
      { type: "signal", signal: "suspend", routeGeneration: "native-source" },
      {
        type: "text",
        text: "かな",
        composition: "start",
        preedit: "かな",
        compositionCursor: 2,
        selectionStart: 2,
        selectionEnd: 2,
        routeGeneration: "native-source",
      },
      { type: "eof", routeGeneration: "native-source" },
      {
        type: "error",
        code: "SYTUI_INPUT_MALFORMED_UTF8",
        class: "invalid-input",
        terminalOutcome: "rejected",
        retryability: "after-correction",
        expected: ["UTF-8 leading byte"],
        received: ["malformed UTF-8"],
        remedy: "replace or remove the malformed UTF-8 byte",
        routeGeneration: "native-source",
      },
    ];
    const records = events.map((event, index) => nativeInputRecord(index + 1, event));
    const admissions = events.map((_event, index) => nativeInputAdmission(index + 1));
    const results = await bridge.dispatchInputRecordsBatchAsync(records, admissions);

    expect(results).toHaveLength(events.length);
    expect(results.every((result) => result.ok)).toBe(true);
    expect(results.map((result) => requireInputReceipt(result).event.type)).toEqual([
      "text",
      "key",
      "paste",
      "mouse",
      "focus",
      "reply",
      "control",
      "resize",
      "signal",
      "text",
      "eof",
      "error",
    ]);
    expect(results.map((result) => requireInputReceipt(result).event.routeGeneration)).toEqual(
      Array.from({ length: events.length }, () => "native-1"),
    );
  });

  it("revalidates each record after an awaited callback when publication is superseded", async () => {
    const entered = deferred();
    const release = deferred();
    const calls: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKeyAsync: async (event) => {
        calls.push(event.key);
        entered.resolve();
        await release.promise;
        return true;
      },
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: 1n,
      routeGeneration: "native-1",
    });
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const records = [
      nativeInputRecord(1, {
        type: "key",
        key: "a",
        modifiers: [],
        routeGeneration: "native-source",
      }),
      nativeInputRecord(2, {
        type: "key",
        key: "b",
        modifiers: [],
        routeGeneration: "native-source",
      }),
    ];
    const pending = bridge.dispatchInputRecordsBatchAsync(records, [
      nativeInputAdmission(1),
      nativeInputAdmission(2),
    ]);
    await entered.promise;
    const nextEvidence = evidence();
    expect(
      bridge.publish({
        ...nextEvidence,
        commit: { ...nextEvidence.commit, transaction: "2" },
      }),
    ).toEqual({ ok: true, value: true });
    release.resolve();

    const results = await pending;
    // Nothing is focused, so the second key has no unchanged control to keep its meaning.
    expect(calls).toEqual(["a"]);
    expect(results[1]).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    bridge.close();
    await host.close();
  });

  it("stops semantic batch delivery after cancellation across an awaited callback", async () => {
    const entered = deferred();
    const release = deferred();
    const calls: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKeyAsync: async (event) => {
        calls.push(event.key);
        entered.resolve();
        await release.promise;
        return true;
      },
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({
      interaction: host,
      sessionGeneration: 1n,
      routeGeneration: "native-1",
    });
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const batch: SemanticEventBatch = {
      revision: { major: 0, minor: 1 },
      events: [keyEvent(null, "a", 1n, 1n), keyEvent(null, "b", 1n, 2n)],
    };
    const cancellation = new NativeInputRouteCancellation();
    attachNativeBatchRouteCancellation(batch, cancellation);
    for (const event of batch.events) attachNativeEventRouteCancellation(event, cancellation);
    const pending = bridge.dispatchBatchAsync(batch, [
      {
        sequence: "1",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
      {
        sequence: "2",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await entered.promise;
    cancellation.cancel();
    release.resolve();

    const results = await pending;
    expect(calls).toEqual(["a"]);
    expect(results[1]).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    bridge.close();
    await host.close();
  });

  it("uses the Rust hit receipt instead of selecting the TypeScript hit map", async () => {
    const hitTester = new HitTester();
    const spy = vi.spyOn(hitTester, "hitTest");
    const nativeHost = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester,
    });
    expect(nativeHost.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    const nativeBridge = new NativeInteractionRouteBridge({
      interaction: nativeHost,
      sessionGeneration: 1n,
      routeGeneration: "native-1",
    });
    expect(nativeBridge.publish(evidence())).toEqual({ ok: true, value: true });
    const event: InputEvent = {
      type: "mouse",
      action: "press",
      button: "primary",
      column: 2,
      row: 2,
      delta: 0,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "native-source",
    };
    const [result] = await nativeBridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, event, nativeHitTest(2n, 1))],
      [nativeInputAdmission(1)],
    );
    expect(result).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(spy).not.toHaveBeenCalled();
    const wheelEvent: InputEvent = {
      type: "mouse",
      action: "wheel",
      button: "none",
      column: 2,
      row: 2,
      delta: -1,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "native-source",
    };
    const [wheel] = await nativeBridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(2, wheelEvent, nativeHitTest(2n, 2))],
      [nativeInputAdmission(2)],
    );
    expect(wheel).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(spy).not.toHaveBeenCalled();
    const coordinateMismatch = { ...nativeHitTest(2n, 3), column: 3 };
    const [mismatched] = await nativeBridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(3, event, coordinateMismatch)],
      [nativeInputAdmission(3)],
    );
    expect(mismatched).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    const staleCommit = { ...nativeHitTest(2n, 4), transaction: "9" };
    const [stale] = await nativeBridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(4, event, staleCommit)],
      [nativeInputAdmission(4)],
    );
    expect(stale).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    await nativeHost.close();
  });

  it("routes a key with nothing focused across a commit unless a global binding changed", async () => {
    const keys: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        keys.push(event.key);
        return true;
      },
    });
    const unfocused = { ...artifacts(), focusOrder: [] };
    expect(host.replaceArtifacts(unfocused)).toEqual({ ok: true, value: true });
    expect(host.snapshot.focusedNodeId).toBeNull();
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    expect(bridge.publish(commit("2")).ok).toBe(true);
    const [routed] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, arrow())],
      [admitted(1, "1")],
    );
    expect(routed).toMatchObject({ ok: true });
    expect(keys).toEqual(["ArrowRight"]);

    const changed = unfocused;
    expect(
      host.replaceArtifacts({
        ...changed,
        sceneRevision: "2",
        bindings: changed.bindings.map((binding) => ({ ...binding, id: "delete" })),
      }),
    ).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("3", "2")).ok).toBe(true);
    const [rebound] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(2, arrow())],
      [admitted(2, "2")],
    );
    expect(rebound).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });

    // A dialog that opened without taking the focus still changes what the key would do.
    expect(
      host.replaceArtifacts({
        ...changed,
        sceneRevision: "3",
        focusScopes: [...changed.focusScopes, { id: "dialog", nodeIds: [2n], modal: true }],
      }),
    ).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("4", "3")).ok).toBe(true);
    const [covered] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(3, arrow())],
      [admitted(3, "1")],
    );
    expect(covered).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(keys).toEqual(["ArrowRight"]);
    await host.close();
  });

  it("delivers a queued key when a commit that changes nothing it acts on lands first", async () => {
    const fixture = queuedNativeRouteFixture("records", "supersede", {
      ...artifacts(),
      focusOrder: [],
    });
    const blocker = fixture.host.dispatchAsync({
      type: "key",
      key: "blocker",
      modifiers: [],
      routeGeneration: "other-interaction",
    });
    await fixture.entered.promise;
    const queued = fixture.enqueue();
    fixture.changeAuthority();
    fixture.release.resolve();
    await blocker;
    expect(await queued).toMatchObject([{ ok: true }]);
    expect(fixture.seen).toEqual(["queued"]);
    await fixture.host.close();
  });

  it("routes typing that straddles a newer commit while focus is unchanged", async () => {
    const typed: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onText: (event) => {
        typed.push(event.text);
        return true;
      },
    });
    expect(host.replaceArtifacts(focusedArtifacts())).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // Streaming publishes the next frame before the keystroke read under frame 1 is routed.
    expect(bridge.publish(commit("2")).ok).toBe(true);
    const [routed] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, text("a"))],
      [admitted(1, "1")],
    );
    expect(routed).toMatchObject({ ok: true });
    expect(typed).toEqual(["a"]);
    const [targeted] = await bridge.dispatchInputRecordsBatchAsync(
      [
        {
          ...nativeInputRecord(2, text("t")),
          target: { session: "1", node: "1", generation: "1" },
        },
      ],
      [admitted(2, "1")],
    );
    expect(targeted).toMatchObject({ ok: true });
    expect(typed).toEqual(["a", "t"]);

    // Focus moved after frame 2: input read under frame 2 must not reach the new target.
    expect(host.requestFocus(2n).ok).toBe(true);
    expect(host.replaceArtifacts(focusedArtifacts("2", 1n, 2n))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("3", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(3, text("b"))],
      [admitted(3, "2")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    const [unknown] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(4, text("c"))],
      [admitted(4, "9")],
    );
    expect(unknown).toMatchObject({ ok: false });
    const press: InputEvent = {
      type: "mouse",
      action: "press",
      button: "primary",
      column: 2,
      row: 2,
      delta: 0,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "native-source",
    };
    const [pointer] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(5, press, { ...nativeHitTest(2n, 5), transaction: "9" })],
      [admitted(5, "9")],
    );
    expect(pointer).toMatchObject({ ok: false });
    expect(typed).toEqual(["a", "t"]);
    await host.close();
  });

  it("routes a click read under a superseded frame by the current layout", async () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    const press: InputEvent = {
      type: "mouse",
      action: "press",
      button: "primary",
      column: 12,
      row: 2,
      delta: 0,
      modifiers: [],
      pointerId: 1,
      routeGeneration: "native-source",
    };
    expect(bridge.publish(commit("1")).ok).toBe(true);
    expect(bridge.publish(commit("2")).ok).toBe(true);
    const [routed] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, press, at12(nativeHitTest(2n, 1)))],
      [admitted(1, "1")],
    );
    await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(2, { ...press, action: "release" }, at12(nativeHitTest(2n, 2)))],
      [admitted(2, "2")],
    );
    expect(routed).toMatchObject({ ok: true, value: { targetId: 2n } });

    // The clicked control's actions change before the click under frame 2 routes: like a
    // browser, the click goes to whatever is under the pointer now.
    const rebound = artifacts();
    expect(
      host.replaceArtifacts({
        ...rebound,
        bindings: rebound.bindings.map((binding) => ({
          ...binding,
          id: "delete",
          title: "Delete",
        })),
      }),
    ).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("3")).ok).toBe(true);
    const [rerouted] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(3, press, at12({ ...nativeHitTest(2n, 3), transaction: "2" }))],
      [admitted(3, "2")],
    );
    expect(rerouted).toMatchObject({ ok: true, value: { targetId: 2n } });
    await host.close();
  });

  it("refuses a delayed key when the focused control now carries a different action", async () => {
    const typed: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        typed.push(event.key);
        return true;
      },
    });
    expect(host.replaceArtifacts(focusedArtifacts())).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // Same node ID and focus, but the frame now binds it to another action (a replaced control).
    expect(host.replaceArtifacts(focusedArtifacts("2", 2n))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, enter())],
      [admitted(1, "1")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(typed).toEqual([]);
    await host.close();
  });

  it("keeps keys typed after a key that changed the focused control, in one batch and across batches", async () => {
    const keys: string[] = [];
    let afterFirst: (() => void) | null = null;
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKeyAsync: (event) => {
        keys.push(event.key);
        const change = afterFirst;
        afterFirst = null;
        change?.();
        return Promise.resolve(true);
      },
    });
    expect(host.replaceArtifacts(focusedArtifacts())).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // The first key swaps the focused control for a different one and publishes the next frame
    // before the keys read in the same chunk (all admitted under frame 1) are routed.
    afterFirst = () => {
      expect(host.replaceArtifacts(focusedArtifacts("2", 2n))).toEqual({ ok: true, value: true });
      expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    };
    const results = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, arrow()), nativeInputRecord(2, arrow()), nativeInputRecord(3, arrow())],
      [admitted(1, "1"), admitted(2, "1"), admitted(3, "1")],
    );
    expect(results.map((result) => result.ok)).toEqual([true, true, true]);
    expect(keys).toEqual(["ArrowRight", "ArrowRight", "ArrowRight"]);
    // Another change before the next chunk of the same read still follows the routed keys.
    expect(host.replaceArtifacts(focusedArtifacts("3", 3n))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("3", "3")).ok).toBe(true);
    const [later] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(4, arrow())],
      [admitted(4, "1")],
    );
    expect(later).toMatchObject({ ok: true });
    // A key admitted before one already routed cannot follow it: a stale frame stays refused.
    expect(host.replaceArtifacts(focusedArtifacts("4", 4n))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("4", "4")).ok).toBe(true);
    const [fresh] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(5, arrow())],
      [admitted(5, "0")],
    );
    expect(fresh).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(keys).toHaveLength(4);
    await host.close();
  });

  it("refuses a delayed key when the focused control's key routes changed", async () => {
    const typed: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        typed.push(event.key);
        return true;
      },
    });
    expect(host.replaceArtifacts(focusedArtifacts())).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    const moved = focusedArtifacts("2");
    expect(
      host.replaceArtifacts({
        ...moved,
        bindings: moved.bindings.map((binding) => ({
          ...binding,
          keyboardRoutes: [{ keys: [{ key: "Space" }] }],
        })),
      }),
    ).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, enter())],
      [admitted(1, "1")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(typed).toEqual([]);
    await host.close();
  });
});
