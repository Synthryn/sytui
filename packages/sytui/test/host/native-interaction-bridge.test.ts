import {
  artifacts,
  evidence,
  identity,
  keyEvent,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
} from "./native-interaction-fixtures.ts";
import { describe, expect, it, vi } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionResult,
} from "../../src/core/index.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type InputInteractionReceipt,
  type InputParserEvent,
  type NativeInputAdmission,
  type NativeInputRecord,
  type SemanticEventBatch,
} from "../../src/host/index.ts";
import {
  NativeInputRouteCancellation,
  attachNativeBatchRouteCancellation,
  attachNativeEventRouteCancellation,
  attachNativeRecordRouteCancellation,
} from "../../src/host/native-input-private.ts";
import { nativeInputDrain } from "../../src/host/native-input.ts";

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((_resolve) => {
    resolve = _resolve;
  });
  return {
    promise,
    resolve: () => resolve?.(),
  };
}

function requireInputReceipt(
  result: InteractionResult<InputInteractionReceipt | null>,
): InputInteractionReceipt {
  if (!result.ok) throw new Error(result.error.remedy);
  if (result.value === null) throw new Error("native input route returned no receipt");
  return result.value;
}

function requireNativeRecords(
  records: readonly NativeInputRecord[] | undefined,
): readonly NativeInputRecord[] {
  if (records === undefined) throw new Error("native input drain returned no records");
  return records;
}

function bridgeFixture() {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const commandsSeen: string[] = [];
  const resizesSeen: Array<readonly [number, number]> = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      commandsSeen.push(invocation.commandId);
    },
    onResize: (event) => {
      resizesSeen.push([event.columns, event.rows]);
    },
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  return { bridge, commandsSeen, focus, host, resizesSeen };
}

function expectStaleResult(
  result: ReturnType<NativeInteractionRouteBridge["dispatch"]> | undefined,
): void {
  if (result === undefined || result.ok) throw new Error("stale admission unexpectedly routed");
  expect(result.error.code).toBe("interaction-target-invalid");
}

function parseRecord(event: Readonly<Record<string, unknown>>) {
  return nativeInputDrain(
    {
      bytes: new Uint8Array(),
      admissions: [nativeInputAdmission(1)],
      events: [{ sequence: "1", route_generation: "native-source", kind: "key", ...event }],
    },
    "native-input-offsets",
    (message) => new Error(message),
  );
}

function expectErrorMessage(cause: unknown, pattern: RegExp): void {
  expect(cause).toBeInstanceOf(Error);
  expect(String(cause)).toMatch(pattern);
}

function queuedNativeRouteFixture(kind: "records" | "semantic", change: "supersede" | "cancel") {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKeyAsync: async (event) => {
      if (event.key === "blocker") {
        entered.resolve();
        await release.promise;
      } else seen.push(event.key);
      return true;
    },
  });
  if (!host.replaceArtifacts(artifacts()).ok) throw new Error("artifact publication failed");
  const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
  if (!bridge.publish(evidence()).ok) throw new Error("native publication failed");
  const cancellation = new NativeInputRouteCancellation();
  const record = nativeInputRecord(1, {
    type: "key",
    key: "queued",
    modifiers: [],
    routeGeneration: "native-source",
  });
  attachNativeRecordRouteCancellation(record, cancellation);
  const event = keyEvent(null, "queued");
  const batch: SemanticEventBatch = { revision: { major: 0, minor: 1 }, events: [event] };
  attachNativeBatchRouteCancellation(batch, cancellation);
  return {
    host,
    entered,
    release,
    seen,
    enqueue: () =>
      kind === "records"
        ? bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)])
        : bridge.dispatchBatchAsync(batch, [nativeInputAdmission(1)]),
    changeAuthority: () => {
      if (change === "cancel") cancellation.cancel();
      else {
        const previous = evidence();
        if (!bridge.publish({ ...previous, commit: { ...previous.commit, transaction: "2" } }).ok)
          throw new Error("native superseding publication failed");
      }
    },
  };
}

function text(value: string): InputParserEvent {
  return { type: "text", text: value, routeGeneration: "native-source" };
}

function commit(transaction: string, sceneRevision = "1") {
  const base = evidence();
  return { ...base, sceneRevision, commit: { ...base.commit, transaction, sceneRevision } };
}

// Fixture artifacts whose two targets are accessible editors, so committed frames can name
// the focused one.
function focusedArtifacts(
  sceneRevision = "1",
  actionId = 1n,
  focused: bigint | null = 1n,
  role: "button" | "textbox" = "textbox",
): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    sessionGeneration: 1n,
    revision: BigInt(sceneRevision),
    focusedNodeId: focused,
    fullResync: true,
    nodes: [1n, 2n].map((id) => ({
      id,
      parentId: null,
      role,
      name: `editor ${id.toString(10)}`,
      state: { checked: null, disabled: false, expanded: null, selected: false },
    })),
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    ...artifacts(),
    sceneRevision,
    accessibility: accessibility.value,
    commandTargets: [
      { commandId: "activate", semanticCommandId: "activate", actionId, nodeId: 1n },
    ],
  };
}

function enter(): InputParserEvent {
  return { type: "key", key: "Enter", modifiers: [], routeGeneration: "native-source" };
}

function arrow(): InputParserEvent {
  return { type: "key", key: "ArrowRight", modifiers: [], routeGeneration: "native-source" };
}

function admitted(
  sequence: number,
  transaction: string,
  sceneRevision = "1",
): NativeInputAdmission {
  return { ...nativeInputAdmission(sequence), transaction, sceneRevision };
}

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
    const events: InputParserEvent[] = [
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
    const { bridge, host } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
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
    const event: InputParserEvent = {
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
    const wheelEvent: InputParserEvent = {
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
    await host.close();
    await nativeHost.close();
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
    // A record carrying a native target witness routes too while that control is unchanged.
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
    // A commit never published stays refused, for keys and pointers alike.
    const [unknown] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(4, text("c"))],
      [admitted(4, "9")],
    );
    expect(unknown).toMatchObject({ ok: false });
    const press: InputParserEvent = {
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

  it("routes a click read under a superseded frame only while the clicked control is unchanged", async () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    const press: InputParserEvent = {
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
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // The next frame publishes before the click read under frame 1 is routed.
    expect(bridge.publish(commit("2")).ok).toBe(true);
    const [routed] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, press, nativeHitTest(2n, 1))],
      [admitted(1, "1")],
    );
    expect(routed).toMatchObject({ ok: true, value: { targetId: 2n } });

    // The clicked control's actions change before the click under frame 2 routes.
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
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(2, press, { ...nativeHitTest(2n, 2), transaction: "2" })],
      [admitted(2, "2")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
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
    // Same node, action and focus: only the key that activates it moved.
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

  it("refuses a delayed key when a command became available to the focused control", async () => {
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
    const gated = focusedArtifacts();
    expect(
      host.replaceArtifacts({
        ...gated,
        bindings: gated.bindings.map((binding) => ({ ...binding, disabled: true })),
      }),
    ).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // Same control and routes; only the command's eligibility changed.
    expect(host.replaceArtifacts(focusedArtifacts("2"))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, enter())],
      [admitted(1, "1")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(typed).toEqual([]);
    await host.close();
  });

  it("refuses a delayed key when a command's eligibility predicate was replaced", async () => {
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
    const withPredicate = (
      contextPredicate: () => boolean,
      sceneRevision = "1",
    ): InputInteractionArtifactSnapshot => {
      const base = focusedArtifacts(sceneRevision);
      return {
        ...base,
        bindings: base.bindings.map((binding) => ({ ...binding, contextPredicate })),
      };
    };
    expect(host.replaceArtifacts(withPredicate(() => false))).toEqual({ ok: true, value: true });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    expect(host.replaceArtifacts(withPredicate(() => true, "2"))).toEqual({
      ok: true,
      value: true,
    });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, enter())],
      [admitted(1, "1")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(typed).toEqual([]);
    await host.close();
  });

  it("still inserts delayed text when only the focused control's commands changed", async () => {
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
    // A turn completing re-enables Send: commands change, the editor itself does not.
    expect(host.replaceArtifacts(focusedArtifacts("2", 2n))).toEqual({ ok: true, value: true });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [inserted] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, text("a"))],
      [admitted(1, "1")],
    );
    expect(inserted).toMatchObject({ ok: true });
    expect(typed).toEqual(["a"]);
    await host.close();
  });

  it("refuses delayed text replayed as keys on a button whose command changed", async () => {
    const pressed: string[] = [];
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        pressed.push(event.key);
        return true;
      },
      onText: () => true,
    });
    expect(host.replaceArtifacts(focusedArtifacts("1", 1n, 1n, "button"))).toEqual({
      ok: true,
      value: true,
    });
    expect(host.requestFocus(1n).ok).toBe(true);
    const bridge = new NativeInteractionRouteBridge({ interaction: host, sessionGeneration: 1n });
    expect(bridge.publish(commit("1")).ok).toBe(true);
    // A focused button turns printable text into key presses, so its commands still matter.
    expect(host.replaceArtifacts(focusedArtifacts("2", 2n, 1n, "button"))).toEqual({
      ok: true,
      value: true,
    });
    expect(bridge.publish(commit("2", "2")).ok).toBe(true);
    const [refused] = await bridge.dispatchInputRecordsBatchAsync(
      [nativeInputRecord(1, text("q"))],
      [admitted(1, "1")],
    );
    expect(refused).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(pressed).toEqual([]);
    await host.close();
  });

  it("preserves canonical native parser offsets and rejects missing or malformed offsets", () => {
    const drain = nativeInputDrain(
      {
        bytes: new Uint8Array(),
        admissions: [nativeInputAdmission(1), nativeInputAdmission(2)],
        events: [
          {
            sequence: "1",
            route_generation: "native-source",
            kind: "key",
            input_offset: "18446744073709551615",
            key: "ArrowUp",
            modifiers: [],
          },
          {
            sequence: "2",
            route_generation: "native-source",
            kind: "focus",
            input_offset: "0",
            focused: true,
          },
        ],
      },
      "native-input-offsets",
      (message) => new Error(message),
    );
    expect(
      drain.events?.map((record) => [
        record.sequence,
        record.routeGeneration,
        record.inputOffset,
        record.event.type,
      ]),
    ).toEqual([
      ["1", "native-source", "18446744073709551615", "key"],
      ["2", "native-source", "0", "focus"],
    ]);
    expect(
      drain.admissions.map((admission) => [admission.sequence, admission.admissionId]),
    ).toEqual([
      ["1", "1"],
      ["2", "2"],
    ]);

    for (const input_offset of ["01", "18446744073709551616", 1])
      expect(() => parseRecord({ input_offset })).toThrow("invalid native parser input offset");
    expect(() => parseRecord({})).toThrow("without input offset");
  });

  it("keeps an explicit native miss as pass-through", async () => {
    const { bridge, commandsSeen, host } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const releaseHit = { ...nativeHitTest(2n, 1), column: 12, row: 2 };
    const drain = nativeInputDrain(
      {
        bytes: new Uint8Array(),
        admissions: [nativeInputAdmission(1), nativeInputAdmission(2)],
        events: [
          {
            sequence: "1",
            route_generation: "native-source",
            kind: "mouse",
            input_offset: "0",
            target: releaseHit.target,
            hitTestPresent: true,
            hit_test: releaseHit,
            pointer_id: "1",
            action: "press",
            button: "primary",
            column: 12,
            row: 2,
            delta: 0,
            modifiers: [],
          },
          {
            sequence: "2",
            route_generation: "native-source",
            kind: "mouse",
            input_offset: "9",
            target: null,
            hitTestPresent: true,
            pointer_id: "1",
            action: "release",
            button: "primary",
            column: 12,
            row: 2,
            delta: 0,
            modifiers: [],
          },
        ],
      },
      "native-input-miss",
      (message) => new Error(message),
    );
    const records = requireNativeRecords(drain.events);
    const results = await bridge.dispatchInputRecordsBatchAsync(records, drain.admissions);
    expect(results[0]).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        command: null,
        handled: false,
        pointer: { cancelled: true, targetId: null },
        targetId: null,
      },
    });
    expect(commandsSeen).toEqual([]);
    await host.close();
  });

  it("returns typed ignored receipts for command diagnostic and lifecycle events", () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const results = bridge.dispatchBatch({
      revision: { major: 0, minor: 1 },
      events: [
        {
          kind: "command",
          sequence: 1n,
          target: null,
          token: 1n,
          command: "activate",
          outcome: "accepted",
        },
        {
          kind: "diagnostic",
          sequence: 2n,
          target: null,
          severity: "warning",
          code: "SYTUI_NATIVE_DIAGNOSTIC",
          detail: "ignored diagnostic",
        },
        {
          kind: "lifecycle",
          sequence: 3n,
          session: 1n,
          outcome: "open-completed",
          detail: null,
        },
      ],
    });

    expect(results).toHaveLength(3);
    expect(results.map((result) => requireInputReceipt(result).route)).toEqual([
      "ignored",
      "ignored",
      "ignored",
    ]);
    expect(results.map((result) => requireInputReceipt(result).event.type)).toEqual([
      "control",
      "reply",
      "reply",
    ]);
  });

  it("uses native directional candidates and keeps initial focus in TypeScript", () => {
    const { bridge, focus, host } = bridgeFixture();
    expect(host.snapshot.focusedNodeId).toBe(1n);
    expect(focus.select(1n, true)).toEqual({ ok: true, value: [1n] });
    const native = evidence();
    expect(
      bridge.publish({
        ...native,
        focusCandidates: [{ source: identity(1n), direction: "right", target: identity(2n) }],
      }),
    ).toEqual({ ok: true, value: true });
    expect(
      bridge.dispatch({
        kind: "focus",
        sequence: 2n,
        target: identity(2n),
        focused: true,
      }),
    ).toMatchObject({ ok: true, value: { route: "focus", targetId: 2n } });
    expect(host.snapshot.focusedNodeId).toBe(2n);
    expect(focus.focus(1n)).toEqual({ ok: true, value: 1n });
    expect(focus.move("right")).toEqual({ ok: true, value: 2n });
    expect(focus.state.selectedNodeIds).toEqual([1n]);
  });

  it("validates session and generation witnesses before dispatch", () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    const staleNode = bridge.dispatch(keyEvent(1n, "Enter", 2n));
    expect(staleNode).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
    expect(bridge.publish({ ...evidence(), sessionGeneration: "2" })).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    expect(
      bridge.dispatch({
        kind: "lifecycle",
        sequence: 2n,
        session: 2n,
        outcome: "desynchronized",
        detail: null,
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });

  it("routes modal Escape and pointer capture cancellation through host state", () => {
    const { bridge, focus, host } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    expect(
      focus.registerScope({ id: "dialog", nodeIds: [2n], modal: true, parentId: "root" }),
    ).toEqual({
      ok: true,
      value: true,
    });
    expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
    expect(bridge.dispatch(keyEvent(null, "escape"))).toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: true },
    });
    expect(focus.state.modalScopeIds).toEqual([]);

    expect(bridge.dispatch(pointerEvent(1n, "press", 3, 2n))).toMatchObject({ ok: true });
    expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });
    expect(bridge.dispatch(pointerEvent(1n, "move", 30, 3n))).toMatchObject({
      ok: true,
      value: { pointer: { captured: true }, targetId: 1n },
    });
    expect(bridge.dispatch(pointerEvent(1n, "cancel", 30, 4n))).toMatchObject({
      ok: true,
      value: { pointer: { cancelled: true }, targetId: 1n },
    });
  });

  it("keeps TypeScript pointer capture when native hit geometry moves", () => {
    const { bridge, host } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    expect(bridge.dispatch(pointerEvent(1n, "press", 3, 1n))).toMatchObject({
      ok: true,
      value: { targetId: 1n },
    });
    expect(host.capturePointer(1n)).toEqual({ ok: true, value: true });

    expect(bridge.dispatch(pointerEvent(2n, "move", 12, 2n))).toMatchObject({
      ok: true,
      value: { targetId: 1n, pointer: { captured: true } },
    });
    expect(bridge.dispatch(pointerEvent(2n, "release", 12, 3n))).toMatchObject({
      ok: true,
      value: { targetId: 1n, pointer: { captured: true } },
    });
  });

  it("quarantines stale event and commit watermarks", async () => {
    const { bridge } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    expect(bridge.dispatch(keyEvent(null, "Enter"))).toMatchObject({ ok: true });
    expect(bridge.dispatch(keyEvent(null, "Enter", 1n, 1n))).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    const malformedAdmission = {
      sequence: "2",
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "0",
    };
    Reflect.deleteProperty(malformedAdmission, "sequence");
    const results = await bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [keyEvent(null, "Enter", 1n, 2n)],
      },
      [malformedAdmission],
    );
    const [result] = results;
    expectStaleResult(result);
  });

  it("joins an in-flight callback before reporting route closure", async () => {
    const entered = deferred();
    const release = deferred();
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKeyAsync: async () => {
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
      teardownTimeoutMs: 100,
    });
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });

    const pending = bridge.dispatchBatchAsync({
      revision: { major: 0, minor: 1 },
      events: [{ ...keyEvent(null, "a"), text: "a" }],
    });
    await entered.promise;
    bridge.close();
    const closing = bridge.whenClosed();
    let completed = false;
    void closing.then(
      () => (completed = true),
      () => (completed = true),
    );
    await Promise.resolve();
    expect(completed).toBe(false);

    release.resolve();
    await pending;
    await closing;
    expect(bridge.closed).toBe(true);
  });

  it("reports a timeout while exposing a join for eventual callback completion", async () => {
    vi.useFakeTimers();
    try {
      const entered = deferred();
      const release = deferred();
      let callbackFinished = false;
      const host = new InputInteractionHost({
        commands: new CommandRegistry(),
        dispatcher: new EventDispatcher(),
        focus: new FocusManager(),
        hitTester: new HitTester(),
        onKeyAsync: async () => {
          entered.resolve();
          await release.promise;
          callbackFinished = true;
          return true;
        },
      });
      expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
      const bridge = new NativeInteractionRouteBridge({
        interaction: host,
        sessionGeneration: 1n,
        routeGeneration: "native-1",
        teardownTimeoutMs: 10,
      });
      expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });

      const pending = bridge.dispatchBatchAsync({
        revision: { major: 0, minor: 1 },
        events: [{ ...keyEvent(null, "a"), text: "a" }],
      });
      await entered.promise;
      bridge.close();
      const report = bridge.whenClosed();
      const reportFailure = report.catch((cause: unknown) => cause);
      const pendingFailure = pending.catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(10);
      const reportCause = await reportFailure;
      expectErrorMessage(reportCause, /callback completion is uncertain/u);
      const pendingCause = await pendingFailure;
      expectErrorMessage(pendingCause, /callback completion is uncertain/u);

      let joined = false;
      const settlement = bridge.whenSettled().then(() => (joined = true));
      await Promise.resolve();
      expect(joined).toBe(false);
      expect(callbackFinished).toBe(false);

      release.resolve();
      await settlement;
      expect(joined).toBe(true);
      expect(callbackFinished).toBe(true);
      await host.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses only the acknowledged control-plane resize echo", () => {
    const { bridge, resizesSeen } = bridgeFixture();
    expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
    bridge.suppressResizeSequence("1");
    expect(bridge.dispatch({ kind: "resize", sequence: 1n, columns: 100, rows: 30 })).toEqual({
      ok: true,
      value: null,
    });
    expect(resizesSeen).toEqual([]);
    expect(bridge.dispatch({ kind: "resize", sequence: 2n, columns: 100, rows: 30 })).toMatchObject(
      { ok: true, value: { route: "resize" } },
    );
    expect(resizesSeen).toEqual([[100, 30]]);
  });
});
