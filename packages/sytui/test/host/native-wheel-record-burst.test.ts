import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputMouseEvent,
  type InputEvent,
  type NativeInputRecord,
} from "../../src/host/index.ts";
import type { InputModifier } from "../../src/host/input-types.ts";
import type { KeyRun } from "../../src/direct-event-records.ts";
import type { DirectInputHooks } from "../../src/direct-event-types.ts";
import { routeNativeInputRecords } from "../../src/native-facade-input.ts";
import {
  attachNativeRecordRouteCancellation,
  NativeInputRouteCancellation,
} from "../../src/host/native-input-private.ts";
import {
  artifacts,
  evidence,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

function defined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("fixture value is missing");
  return value;
}

function fixture(onMouse?: (event: InputMouseEvent) => void) {
  const dispatcher = new EventDispatcher();
  const trace: string[] = [];
  const host = new InputInteractionHost(
    omitUndefined({
      commands: new CommandRegistry(),
      dispatcher,
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: () => {
        trace.push("key");
      },
      onMouse,
    }),
  );
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
  expect(
    dispatcher.addListener(2n, "target", (event) => {
      if (event.kind === "wheel" && event.input.kind === "wheel") {
        trace.push(`wheel:${event.input.deltaRow}/${event.input.deltaColumn}`);
      }
    }),
  ).toMatchObject({ ok: true });
  return { bridge, host, trace };
}

type Wheel = Readonly<{ delta?: -1 | 0 | 1; deltaColumn?: -1 | 0 | 1; column?: number }>;

function wheel(sequence: number, { delta = 1, deltaColumn, column = 2 }: Wheel = {}) {
  const event: InputEvent = {
    type: "mouse",
    action: "wheel",
    button: "none",
    column,
    row: 2,
    delta,
    ...(deltaColumn === undefined ? {} : { deltaColumn }),
    modifiers: [],
    pointerId: 1,
    routeGeneration: "native-source",
  };
  return nativeInputRecord(sequence, event, { ...nativeHitTest(2n, sequence), column });
}

function key(
  sequence: number,
  name = "q",
  modifiers: readonly InputModifier[] = [],
): NativeInputRecord {
  return nativeInputRecord(sequence, {
    type: "key",
    key: name,
    modifiers,
    routeGeneration: "native-source",
  });
}

async function route(
  bridge: NativeInteractionRouteBridge,
  records: readonly NativeInputRecord[],
): Promise<void> {
  const results = await bridge.dispatchInputRecordsBatchAsync(
    records,
    records.map((record) => nativeInputAdmission(Number(record.sequence))),
  );
  expect(results).toHaveLength(records.length);
  expect(results.every((result) => result.ok)).toBe(true);
}

/** Routes `records` the way the facade does, with `hooks` as the direct tree's event seams. */
function routeWithHooks(
  bridge: NativeInteractionRouteBridge,
  records: readonly NativeInputRecord[],
  hooks: Partial<DirectInputHooks>,
): Promise<void> {
  return routeNativeInputRecords(
    {
      routeBridge: bridge,
      pending: null,
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending: () => undefined,
      directEvents: {
        acceptCommit: () => undefined,
        announceLayouts: () => undefined,
        preRouteEvent: () => false,
        preRouteRecord: () => false,
        capturesInterrupt: () => false,
        pressReceiver: () => null,
        preRouteKey: () => false,
        watchSuspendKey: () => undefined,
        revealByText: () => undefined,
        keyboardContext: (published) => published,
        focusedNode: (published) => published,
        postRouteKey: () => undefined,
        postRouteEvent: () => undefined,
        postRouteRecord: () => undefined,
        syncFocus: () => undefined,
        cancelPointers: () => undefined,
        releasePointers: () => undefined,
        focusAhead: () => undefined,
        blurCovered: () => undefined,
        takeScroll: () => undefined,
        returnScroll: () => undefined,
        pressKeepsText: () => false,
        selectableBoxes: () => [],
        selectionStarted: () => undefined,
        pointerHeld: () => false,
        focusStaysPut: () => false,
        styleNodes: () => ({ hovered: null, active: null }),
        ...hooks,
      },
    },
    records,
    records.map((record) => nativeInputAdmission(Number(record.sequence))),
  );
}

/** The key and the strokes behind it that each delivery offered. */
async function deliveries(
  records: readonly NativeInputRecord[],
  take: (run: KeyRun) => void,
): Promise<unknown[]> {
  const seen: unknown[] = [];
  await routeWithHooks(fixture().bridge, records, {
    preRouteRecord: (record, run = { count: 1, taken: false }) => {
      take(run);
      seen.push([record.sequence, run.count]);
      return true;
    },
  });
  return seen;
}

const takeAll = (run: KeyRun): void => {
  run.taken = true;
};

describe("held keys that waited together", () => {
  it("are delivered once to a handler that takes them all", async () => {
    const down = [1, 2, 3, 4].map((sequence) => key(sequence, "down"));
    expect(await deliveries([...down, key(5, "up"), key(6, "enter")], takeAll)).toEqual([
      ["1", 4],
      ["5", 1],
      ["6", 1],
    ]);
  });

  it("are delivered one by one when no handler takes them", async () => {
    const down = [1, 2, 3].map((sequence) => key(sequence, "down"));
    expect(await deliveries(down, () => undefined)).toEqual([
      ["1", 3],
      ["2", 2],
      ["3", 1],
    ]);
  });

  it.each(["q", "enter", "tab", "escape", "backspace"])("never hold back %s", async (name) => {
    expect(await deliveries([key(1, name), key(2, name)], takeAll)).toEqual([
      ["1", 1],
      ["2", 1],
    ]);
  });

  it("never hold back a shortcut", async () => {
    const shortcut = [1, 2].map((sequence) => key(sequence, "down", ["ctrl"]));
    expect(await deliveries(shortcut, takeAll)).toEqual([
      ["1", 1],
      ["2", 1],
    ]);
  });
});

describe("native wheel record bursts", () => {
  it("dispatches a queued same-direction burst once with the summed delta", async () => {
    const { bridge, trace } = fixture();
    await route(
      bridge,
      Array.from({ length: 40 }, (_, index) => wheel(index + 1)),
    );
    expect(trace).toEqual(["wheel:40/0"]);
  });

  it("ends a burst at a reversal and at a different position", async () => {
    const { bridge, trace } = fixture();
    await route(bridge, [
      wheel(1),
      wheel(2),
      wheel(3, { delta: -1 }),
      wheel(4, { delta: -1 }),
      wheel(5, { delta: -1, column: 3 }),
      wheel(6, { delta: -1, column: 3 }),
    ]);
    expect(trace).toEqual(["wheel:2/0", "wheel:-2/0", "wheel:-2/0"]);
  });

  it("keeps a key between two wheels in its place", async () => {
    const { bridge, trace } = fixture();
    await route(bridge, [wheel(1), wheel(2), key(3), wheel(4), wheel(5)]);
    expect(trace).toEqual(["wheel:2/0", "key", "wheel:2/0"]);
  });

  it("does not merge horizontal and vertical wheels", async () => {
    const { bridge, trace } = fixture();
    await route(bridge, [
      wheel(1),
      wheel(2),
      wheel(3, { delta: 0, deltaColumn: 1 }),
      wheel(4, { delta: 0, deltaColumn: 1 }),
    ]);
    expect(trace).toEqual(["wheel:2/0", "wheel:0/2"]);
  });

  it("hands every sample of an unclaimed burst to the mouse handler", async () => {
    const seen: number[] = [];
    const { bridge } = fixture((event) => {
      seen.push(event.delta);
    });
    await route(bridge, [wheel(1), wheel(2), wheel(3)]);
    expect(seen).toEqual([1, 1, 1]);
  });

  it("routes a wheel run as one burst when direct event hooks are installed", async () => {
    const { bridge, trace } = fixture();
    const posted: unknown[] = [];
    const records = [wheel(1), wheel(2), wheel(3), key(4), wheel(5), wheel(6)];
    await routeWithHooks(bridge, records, {
      postRouteRecord: (record, receipt) => {
        posted.push([record.sequence, receipt?.event.type]);
      },
    });
    expect(trace).toEqual(["wheel:3/0", "key", "wheel:2/0"]);
    expect(posted).toEqual([
      ["1", "mouse"],
      ["2", "mouse"],
      ["3", "mouse"],
      ["4", "key"],
      ["5", "mouse"],
      ["6", "mouse"],
    ]);
  });

  it("drops only the cancelled report of a run and starts a new run behind it", async () => {
    const { bridge, trace } = fixture();
    const records = Array.from({ length: 6 }, (_, index) => wheel(index + 1));
    const cancellation = new NativeInputRouteCancellation();
    attachNativeRecordRouteCancellation(defined(records[3]), cancellation);
    const routing = bridge.dispatchInputRecordsBatchAsync(
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
    // The run is admitted and queued; the cancellation lands before the host dispatches it.
    cancellation.cancel();
    const results = await routing;
    expect(results.map((result) => result.ok)).toEqual([true, true, true, false, true, true]);
    expect(results[3]).toMatchObject({
      error: { code: "interaction-target-invalid", received: ["route cancelled"] },
    });
    expect(trace).toEqual(["wheel:3/0", "wheel:2/0"]);
  });

  it("routes a wheel that hit nothing alone, between the runs around it", async () => {
    const { bridge, trace } = fixture();
    const miss = nativeInputRecord(
      3,
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 40,
        row: 20,
        delta: 1,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-source",
      },
      null,
    );
    const records = [wheel(1), wheel(2), miss, wheel(4), wheel(5)];
    const results = await bridge.dispatchInputRecordsBatchAsync(
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
    expect(results.map((result) => result.ok)).toEqual([true, true, true, true, true]);
    expect(results[2]).toMatchObject({ value: { targetId: null, command: null } });
    expect(trace).toEqual(["wheel:2/0", "wheel:2/0"]);
  });

  it("loses only the report in flight when a native commit lands under a queued run", async () => {
    const { bridge, trace } = fixture();
    const records = Array.from({ length: 4 }, (_, index) => wheel(index + 1));
    const routing = bridge.dispatchInputRecordsBatchAsync(
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
    const next = evidence();
    expect(bridge.publish({ ...next, commit: { ...next.commit, transaction: "2" } })).toEqual({
      ok: true,
      value: true,
    });
    const results = await routing;
    expect(results.map((result) => result.ok)).toEqual([false, true, true, true]);
    expect(results[0]).toMatchObject({
      error: {
        code: "interaction-target-invalid",
        received: ["authority changed before dispatch"],
      },
    });
    expect(trace).toEqual(["wheel:3/0"]);
  });

  it("splits a run longer than one burst and loses no report", async () => {
    const { bridge, trace } = fixture();
    await route(
      bridge,
      Array.from({ length: 150 }, (_, index) => wheel(index + 1)),
    );
    expect(trace).toEqual(["wheel:64/0", "wheel:64/0", "wheel:22/0"]);
  });
});
