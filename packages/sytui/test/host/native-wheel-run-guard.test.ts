import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { InputInteractionHost, NativeInteractionRouteBridge } from "../../src/host/index.ts";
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
  target,
} from "./native-interaction-fixtures.ts";

const REPORTS = 5;
/** The report whose handler changes the scene: the host has taken the whole run by then. */
const CHANGED_AFTER = 2;

/**
 * Five queued wheel reports over node 2 on the native record route. `claimed` gives node 2 a wheel
 * command; otherwise the host's mouse handler takes every report. `change` runs once, inside the
 * command or inside the handler of report `CHANGED_AFTER`.
 */
function fixture(claimed: boolean) {
  /** `wheel:<rows>` per dispatch to node 2, `command:<rows>` per command, `mouse` per handled report. */
  const trace: string[] = [];
  const scene: { change: () => void } = { change: () => undefined };
  let handled = 0;
  const dispatcher = new EventDispatcher();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher,
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      trace.push(`command:${String(invocation.pointer?.deltaRow)}`);
      scene.change();
    },
    onMouse: () => {
      trace.push("mouse");
      handled += 1;
      if (handled === CHANGED_AFTER) scene.change();
    },
  });
  const base = artifacts();
  const current = {
    ...base,
    bindings: claimed
      ? [
          ...base.bindings,
          {
            id: "two.scroll",
            title: "Scroll two",
            source: "focused-component" as const,
            targetId: 2n,
            pointerRoutes: [{ gesture: "scroll" as const, button: null }],
          },
        ]
      : base.bindings,
  };
  expect(host.replaceArtifacts(current)).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });
  expect(
    dispatcher.addListener(2n, "target", (event) => {
      if (event.kind === "wheel" && event.input.kind === "wheel")
        trace.push(`wheel:${event.input.deltaRow}`);
    }),
  ).toMatchObject({ ok: true });
  const records = Array.from({ length: REPORTS }, (_, index) =>
    nativeInputRecord(
      index + 1,
      {
        type: "mouse",
        action: "wheel",
        button: "none",
        column: 2,
        row: 2,
        delta: 1,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-source",
      },
      nativeHitTest(2n, index + 1),
    ),
  );
  const cancellation = new NativeInputRouteCancellation();
  const fourth = records[3];
  if (fourth === undefined) throw new Error("the fixture has no fourth report");
  attachNativeRecordRouteCancellation(fourth, cancellation);

  /** What can end a run the host has already taken, and what the refused reports then say. */
  const changes = {
    "a later report is cancelled": {
      apply: (): void => cancellation.cancel(),
      received: "route cancelled",
    },
    "a commit lands, as when a modal opens": {
      apply: (): void => {
        const next = evidence();
        expect(bridge.publish({ ...next, commit: { ...next.commit, transaction: "2" } })).toEqual({
          ok: true,
          value: true,
        });
      },
      received: "authority changed before dispatch",
    },
    "the target is unmounted": {
      apply: (): void => {
        expect(
          host.replaceArtifacts({
            ...current,
            bindings: base.bindings,
            focusOrder: [1n],
            focusScopes: [{ id: "root", nodeIds: [1n] }],
            hitRegions: current.hitRegions.filter((region) => region.targetId !== 2n),
            parents: [{ childId: 1n, parentId: null }],
            targets: [target(1n)],
          }),
        ).toEqual({ ok: true, value: true });
      },
      received: "2",
    },
  } as const;

  const route = async (change: keyof typeof changes) => {
    scene.change = changes[change].apply;
    const results = await bridge.dispatchInputRecordsBatchAsync(
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
    return results.map((result) =>
      result.ok
        ? { ok: true, command: result.value.command?.commandId ?? null }
        : { ok: false, received: result.error.received },
    );
  };
  return { changes, route, trace };
}

const CHANGES = [
  "a later report is cancelled",
  "a commit lands, as when a modal opens",
  "the target is unmounted",
] as const;

describe("a wheel run whose guard starts failing after the host has taken it", () => {
  it.each(CHANGES)(
    "hands the old target no report after %s, and reports each refused one",
    async (change) => {
      const { changes, route, trace } = fixture(false);
      const results = await route(change);
      // The run reached node 2 once, summed, and the handler took two reports before the change.
      expect(trace).toEqual([`wheel:${REPORTS}`, "mouse", "mouse"]);
      const refused = { ok: false, received: [changes[change].received] };
      expect(results).toEqual([
        { ok: true, command: null },
        { ok: true, command: null },
        refused,
        refused,
        refused,
      ]);
    },
  );

  it.each(CHANGES)(
    "leaves every report claimed when the command that took the run is where %s",
    async (change) => {
      const { route, trace } = fixture(true);
      const results = await route(change);
      expect(trace).toEqual([`wheel:${REPORTS}`, `command:${REPORTS}`]);
      expect(results).toEqual(
        Array.from({ length: REPORTS }, () => ({ ok: true, command: "two.scroll" })),
      );
    },
  );
});
