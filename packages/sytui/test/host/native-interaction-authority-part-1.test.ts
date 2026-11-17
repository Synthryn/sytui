import { attachNativeDispatchGuard } from "../../src/host/interaction-native-dispatch.ts";
import { describe, expect, it, vi } from "vitest";

import { type InputEvent } from "../../src/host/index.ts";

import {
  artifacts,
  identity,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import {
  requiredReceipt,
  noPublication,
  authorityFixture,
  listenerInput,
  completionInput,
  compositionFixture,
  pendingPointerFixture,
  continuationFixture,
  cases,
} from "./native-interaction-authority-support.ts";

describe("native interaction execution authority", () => {
  it.each(cases)(
    "rechecks $delivery $input after route synchronization on $change",
    async ({ delivery, input, change }) => {
      const fixture = authorityFixture();
      const hitTest = vi.spyOn(fixture.hitTester, "hitTest");
      const pending = fixture.enqueue(delivery, input);
      fixture.invalidate(change);
      try {
        const results = await pending;
        expect(fixture.seen).toEqual([]);
        expect(fixture.registrySeen).toEqual([]);
        expect(results[0]).toMatchObject({
          ok: false,
          error: { code: "interaction-target-invalid" },
        });
        expect(hitTest).not.toHaveBeenCalled();
      } finally {
        fixture.bridge.close();
        await fixture.host.close();
      }
    },
  );

  it.each([
    { delivery: "records", input: "key" },
    { delivery: "semantic", input: "key" },
    { delivery: "records", input: "pointer" },
    { delivery: "semantic", input: "pointer" },
  ] as const)(
    "fences each $delivery $input listener after an authorized listener publishes",
    async ({ delivery, input }) => {
      const fixture = authorityFixture();
      const called: string[] = [];
      expect(
        fixture.dispatcher.addListener(1n, "target", () => {
          called.push("first");
          fixture.publish();
        }).ok,
      ).toBe(true);
      expect(
        fixture.dispatcher.addListener(1n, "target", () => {
          called.push("stale-second");
        }).ok,
      ).toBe(true);
      const results = await listenerInput(fixture, delivery, input);
      expect(called).toEqual(["first"]);
      expect(results[0]).toMatchObject({
        ok: false,
        error: { code: "interaction-target-invalid" },
      });
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it("emits native focus blur/focus transitions exactly once", async () => {
    const hooks: string[] = [];
    const fixture = authorityFixture(
      {},
      {
        ...artifacts(),
        lifecycleTargets: [
          {
            nodeId: 1n,
            metadata: {
              onBlur: () => {
                hooks.push("blur1");
              },
            },
          },
          {
            nodeId: 2n,
            metadata: {
              onFocus: () => {
                hooks.push("focus2");
              },
            },
          },
        ],
      },
    );
    expect(
      await fixture.bridge.dispatchBatchAsync(
        {
          revision: { major: 0, minor: 1 },
          events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
        },
        [nativeInputAdmission(1)],
      ),
    ).toMatchObject([{ ok: true, value: { targetId: 2n } }]);
    expect(hooks).toEqual(["blur1", "focus2"]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it.each(["text", "composition"] as const)(
    "retains authorized $type completion after successor publication",
    async (type) => {
      const called: string[] = [];
      let publish = noPublication;
      const fixture = authorityFixture({
        onTextAsync: (event) => {
          called.push(event.text);
          publish();
          return true;
        },
      });
      publish = fixture.publish;
      const result = await completionInput(fixture, type);
      expect(called).toEqual(["ab"]);
      expect(result).toMatchObject([{ ok: true, value: { route: "text", handled: true } }]);
      fixture.bridge.close();
      await fixture.host.close();
    },
  );

  it("fences each cancellation listener without constraining publication cleanup", async () => {
    const fixture = pendingPointerFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 1,
          row: 1,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const called: string[] = [];
    expect(
      fixture.dispatcher.addListener(1n, "target", () => {
        called.push("first");
        fixture.publish();
      }).ok,
    ).toBe(true);
    expect(
      fixture.dispatcher.addListener(1n, "target", () => {
        called.push("stale-second");
      }).ok,
    ).toBe(true);
    const record = nativeInputRecord(1, {
      type: "signal",
      signal: "suspend",
      routeGeneration: "native-1",
    });
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]),
    ).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
    expect(called).toEqual(["first"]);
    fixture.release.resolve();
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("reauthorizes resize before its synchronous callback after pointer cancellation", async () => {
    const resized: string[] = [];
    const fixture = authorityFixture({
      onResize: () => {
        resized.push("resize");
      },
    });
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 3,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    expect(fixture.dispatcher.addListener(1n, "target", fixture.publish).ok).toBe(true);
    const record = nativeInputRecord(1, {
      type: "resize",
      columns: 80,
      rows: 24,
      routeGeneration: "native-1",
    });
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([record], [nativeInputAdmission(1)]),
    ).toMatchObject([{ ok: false, error: { code: "interaction-target-invalid" } }]);
    expect(resized).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("captures preparation ownership separately for queued admissions sharing an event", async () => {
    const fixture = authorityFixture();
    const event: InputEvent = { type: "focus", focused: true, routeGeneration: "native-1" };
    attachNativeDispatchGuard(
      event,
      () => ({ ok: true, value: true }),
      (context) => context.focusNode(1n),
    );
    const first = fixture.host.dispatchAsync(event);
    attachNativeDispatchGuard(
      event,
      () => ({ ok: true, value: true }),
      (context) => context.focusNode(2n),
    );
    const second = fixture.host.dispatchAsync(event);
    expect(await first).toMatchObject({ ok: true, value: { targetId: 1n } });
    expect(await second).toMatchObject({ ok: true, value: { targetId: 2n } });
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("does not reuse a semantic focus preparation for a later parser-record admission", async () => {
    const fixture = authorityFixture();
    const [first] = await fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
      },
      [nativeInputAdmission(1)],
    );
    const receipt = requiredReceipt(first);
    expect(fixture.host.focusNode(1n).ok).toBe(true);
    const reused = nativeInputRecord(2, receipt.event);
    expect(
      await fixture.bridge.dispatchInputRecordsBatchAsync([reused], [nativeInputAdmission(2)]),
    ).toMatchObject([{ ok: true, value: { targetId: 1n } }]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("retains an authorized callback receipt when that callback publishes its successor", async () => {
    let publish = noPublication;
    const fixture = authorityFixture({
      onKeyAsync: () => {
        publish();
        return true;
      },
    });
    publish = fixture.publish;
    expect(await fixture.enqueue("records", "key")).toMatchObject([
      { ok: true, value: { handled: true, route: "keyboard" } },
    ]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("keeps generation-only cancellation distinct from native authority failure", async () => {
    const fixture = authorityFixture();
    const pending = fixture.enqueue("records", "key");
    const closing = fixture.host.close();
    expect(await pending).toMatchObject([
      { ok: true, value: { route: "ignored", handled: false } },
    ]);
    expect(fixture.seen).toEqual([]);
    await closing;
    fixture.bridge.close();
  });

  it("prepares the captured native focus once, only after synchronization", async () => {
    const fixture = authorityFixture();
    const focus = vi.spyOn(fixture.focus, "focus");
    const pending = fixture.bridge.dispatchBatchAsync(
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "focus", sequence: 1n, target: identity(2n), focused: true }],
      },
      [nativeInputAdmission(1)],
    );
    expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
    expect(await pending).toMatchObject([{ ok: true, value: { targetId: 2n } }]);
    expect(focus).toHaveBeenCalledTimes(1);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("rechecks pointer permission after composition cancellation before focus or callbacks", async () => {
    const fixture = compositionFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "text",
          text: "",
          composition: "start",
          preedit: "x",
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const pending = fixture.enqueue("records", "pointer");
    await fixture.entered.promise;
    fixture.publish();
    fixture.release.resolve();
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.seen).toEqual([]);
    expect(fixture.host.snapshot.focusedNodeId).toBe(1n);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("rechecks native pointer permission after a pending cancellation settles", async () => {
    const fixture = pendingPointerFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 1,
          row: 1,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const cancellation = fixture.host.cancelPointerAsync();
    await fixture.entered.promise;
    fixture.seen.length = 0;
    fixture.registrySeen.length = 0;
    const pending = fixture.enqueue("records", "pointer");
    fixture.invalidate("cancel");
    fixture.release.resolve();
    expect((await cancellation).ok).toBe(true);
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.seen).toEqual([]);
    expect(fixture.registrySeen).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });

  it("fences a pointer continuation that has not started after the primary callback awaits", async () => {
    const fixture = continuationFixture();
    expect(
      (
        await fixture.host.dispatchAsync({
          type: "mouse",
          action: "press",
          button: "primary",
          column: 12,
          row: 2,
          delta: 0,
          modifiers: [],
          pointerId: 1,
          routeGeneration: "native-1",
        })
      ).ok,
    ).toBe(true);
    const record = nativeInputRecord(
      1,
      {
        type: "mouse",
        action: "release",
        button: "primary",
        column: 12,
        row: 2,
        delta: 0,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-1",
      },
      {
        ...nativeHitTest(2n, 1),
        column: 12,
        visibleRect: { column: 10, row: 1, width: 5, height: 3 },
      },
    );
    const pending = fixture.bridge.dispatchInputRecordsBatchAsync(
      [record],
      [nativeInputAdmission(1)],
    );
    await fixture.entered.promise;
    fixture.publish();
    fixture.release.resolve();
    expect(await pending).toMatchObject([
      { ok: false, error: { code: "interaction-target-invalid" } },
    ]);
    expect(fixture.continued).toEqual([]);
    fixture.bridge.close();
    await fixture.host.close();
  });
});
