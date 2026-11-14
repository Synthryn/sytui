import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "../../src/core/index.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type InputMouseEvent,
  type InputParserEvent,
  type NativeInputRecord,
} from "../../src/host/index.ts";
import { routeNativeInputRecords } from "../../src/native-facade-input.ts";
import {
  artifacts,
  evidence,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
} from "./native-interaction-fixtures.ts";

function fixture(onMouse?: (event: InputMouseEvent) => void) {
  const dispatcher = new EventDispatcher();
  /** One entry per dispatch that reached the target or the key handler, in order. */
  const trace: string[] = [];
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher,
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKey: () => {
      trace.push("key");
    },
    onMouse,
  });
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
  const event: InputParserEvent = {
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

function key(sequence: number): NativeInputRecord {
  return nativeInputRecord(sequence, {
    type: "key",
    key: "q",
    modifiers: [],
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
    await routeNativeInputRecords(
      {
        routeBridge: bridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending: () => undefined,
        directEvents: {
          acceptCommit: () => undefined,
          preRouteEvent: () => false,
          preRouteRecord: () => false,
          preRouteKey: () => false,
          postRouteKey: () => undefined,
          postRouteEvent: () => undefined,
          postRouteRecord: (record, receipt) => {
            posted.push([record.sequence, receipt?.event.type]);
          },
          syncFocus: () => undefined,
          cancelPointers: () => undefined,
          focusAhead: () => undefined,
          styleNodes: () => ({ hovered: null, active: null }),
        },
      },
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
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
});
