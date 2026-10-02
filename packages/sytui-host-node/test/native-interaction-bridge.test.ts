import { describe, expect, it, vi } from "vitest";

import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionResult,
  type InteractionTarget,
} from "@sytui/core";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputInteractionReceipt,
  type InputParserEvent,
  type InputInteractionArtifactSnapshot,
  type NativeInputAdmission,
  type NativeInputRecord,
  type NativeHitTestReceipt,
  type NativeInteractionEvidence,
  type SemanticEvent,
  type SemanticEventBatch,
} from "../src/index.ts";
import {
  NativeInputRouteCancellation,
  attachNativeBatchRouteCancellation,
  attachNativeEventRouteCancellation,
  attachNativeRecordHitTest,
  attachNativeRecordRouteCancellation,
} from "../src/native-input-private.ts";
import { nativeInputDrain } from "../src/native-input.ts";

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

const target = (nodeId: bigint, layer: InteractionTarget["layer"] = "content"): InteractionTarget =>
  Object.freeze({
    nodeId,
    parentId: null,
    layer,
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled: false,
  });

const identity = (node: bigint, generation = 1n) =>
  Object.freeze({ session: 1n, node, generation });

function artifacts(): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings: [
      {
        id: "activate",
        title: "Activate",
        source: "focused-component",
        keyboardRoutes: [{ keys: [{ key: "Enter" }] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    focusOrder: [1n, 2n],
    focusScopes: [{ id: "root", nodeIds: [1n, 2n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 8, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [
      { childId: 1n, parentId: null },
      { childId: 2n, parentId: null },
    ],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [target(1n), target(2n)],
  };
}

function evidence(): NativeInteractionEvidence {
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    commit: {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    },
    targets: [identity(1n), identity(2n)],
    hitRegions: [
      {
        target: identity(1n),
        owner: identity(1n),
        rect: { column: 1, row: 1, width: 5, height: 3 },
        layer: "modal",
        visible: true,
      },
      {
        target: identity(2n),
        owner: identity(2n),
        rect: { column: 10, row: 1, width: 5, height: 3 },
      },
    ],
    focusCandidates: [],
  };
}

function keyEvent(
  targetId: bigint | null,
  key: string,
  generation = 1n,
  sequence = 1n,
): Extract<SemanticEvent, { readonly kind: "key" }> {
  return {
    kind: "key",
    sequence,
    target: targetId === null ? null : identity(targetId, generation),
    token: null,
    key,
    text: null,
    modifiers: [],
    modifierBits: 0,
    phase: "press",
  };
}

function pointerEvent(
  targetId: bigint,
  phase: Extract<SemanticEvent, { readonly kind: "pointer" }>["phase"],
  column: number,
  sequence = 1n,
): Extract<SemanticEvent, { readonly kind: "pointer" }> {
  return {
    kind: "pointer",
    sequence,
    target: identity(targetId),
    pointer: 1n,
    phase,
    button: "primary",
    column,
    row: 2,
    deltaColumn: 0,
    deltaRow: 0,
    modifiers: [],
    modifierBits: 0,
  };
}

function nativeInputRecord(
  sequence: number,
  event: InputParserEvent,
  hitTest?: NativeHitTestReceipt | null,
): NativeInputRecord {
  const record = {
    sequence: String(sequence),
    routeGeneration: "native-source",
    event,
    target: hitTest?.target ?? null,
  };
  if (hitTest !== undefined) attachNativeRecordHitTest(record, hitTest);
  return record;
}

function nativeHitTest(targetId: bigint, sequence: number): NativeHitTestReceipt {
  return {
    sequence: String(sequence),
    admissionId: String(sequence),
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    pointerId: "1",
    owner: { session: "1", node: targetId.toString(), generation: "1" },
    target: { session: "1", node: targetId.toString(), generation: "1" },
    column: 2,
    row: 2,
    visibleRect: { column: 2, row: 2, width: 1, height: 1 },
    layer: "content",
    paintOrder: 99,
    captured: false,
  };
}

function nativeInputAdmission(sequence: number): NativeInputAdmission {
  return {
    sequence: String(sequence),
    admissionId: String(sequence),
    transaction: "1",
    sceneRevision: "1",
    rootEpoch: "1",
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

    const parseRecord = (event: Readonly<Record<string, unknown>>) =>
      nativeInputDrain(
        {
          bytes: new Uint8Array(),
          admissions: [nativeInputAdmission(1)],
          events: [{ sequence: "1", route_generation: "native-source", kind: "key", ...event }],
        },
        "native-input-offsets",
        (message) => new Error(message),
      );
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
