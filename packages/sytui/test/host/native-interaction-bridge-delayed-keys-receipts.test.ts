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
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { InputInteractionHost, NativeInteractionRouteBridge } from "../../src/host/index.ts";

import { nativeInputDrain } from "../../src/host/native-input.ts";
import {
  deferred,
  requireInputReceipt,
  requireNativeRecords,
  bridgeFixture,
  expectStaleResult,
  parseRecord,
  expectErrorMessage,
  text,
  commit,
  focusedArtifacts,
  enter,
  admitted,
  withPredicate,
} from "./native-interaction-bridge-support.ts";

describe("native interaction route bridge", () => {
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
