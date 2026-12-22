import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  NativeInteractionRouteBridge,
  type NativeGeometryPlacement,
} from "../src/host/index.ts";
import type { SliceHandle } from "../src/jsx/index.ts";
import { createDirectRoot } from "../src/react/index.ts";
import { createDirectEvents } from "../src/direct-events.ts";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { routeNativeInputRecords } from "../src/native-facade-input.ts";
import { defined, h } from "./direct-events-helpers.ts";
import {
  artifacts,
  evidence,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
} from "./host/native-interaction-fixtures.ts";
import {
  attachNativeRecordRouteCancellation,
  NativeInputRouteCancellation,
} from "../src/host/native-input-private.ts";

const REPORTS = 3;
/** One queued wheel gesture per report, aimed at the node under the pointer. */
const WHEEL_INNER = Array.from({ length: 5 }, () => "wheel:2:1");

/**
 * The real direct event hooks on the real native record route: an `inner` view inside an `outer`
 * scroll container with more content than fits. `claimed` gives `inner` a wheel command.
 * `commitLandsMidRun` gives the host a mouse handler for unclaimed reports and lands a native
 * commit once the host has taken the run: inside the command that claimed it, or inside the
 * handler of its second report. The host refuses the reports it has not delivered by then.
 */
function fixture(claimed: boolean, commitLandsMidRun = false) {
  /** The wheel rows each command invocation received. */
  const commandRows: number[] = [];
  /** Reports the host's mouse handler received. */
  let handled = 0;
  const landCommit = (): void => {
    const next = evidence();
    expect(bridge.publish({ ...next, commit: { ...next.commit, transaction: "2" } })).toEqual({
      ok: true,
      value: true,
    });
  };
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      commandRows.push(invocation.pointer?.deltaRow ?? 0);
      if (commitLandsMidRun) landCommit();
    },
    ...(commitLandsMidRun
      ? {
          onMouse: (): void => {
            handled += 1;
            if (handled === 2) landCommit();
          },
        }
      : {}),
  });
  const graph = createDirectInteractionGraph({
    focusedNode: () => host.snapshot.focusedNodeId,
    requestFocus: () => undefined,
    releaseFocus: () => undefined,
  });
  let nodes = 1n;
  let transactions = 1n;
  const root = createDirectRoot({
    nodeAllocator: { next: (): SliceHandle => ({ session: 1n, node: nodes++, generation: 1n }) },
    transactionAllocator: { allocate: (): bigint => transactions++ },
    interactionGraph: graph,
    onError: (error) => {
      throw error;
    },
  });
  const events = createDirectEvents({
    graph,
    batch: (run) => root.flushSync(run),
  });
  root.render(h("view", { id: "outer" }, h("view", { id: "inner" })));
  const handles = defined(root.take() ?? undefined, "the first commit").handles;
  const outer = defined(handles.get("outer"), "outer").node;
  const inner = defined(handles.get("inner"), "inner").node;
  // The shared host fixtures publish node 2 as a pointer target.
  expect(inner).toBe(2n);

  const base = artifacts();
  expect(
    host.replaceArtifacts({
      ...base,
      bindings: claimed
        ? [
            ...base.bindings,
            {
              id: "inner.scroll",
              title: "Scroll inner",
              source: "focused-component",
              targetId: inner,
              pointerRoutes: [{ gesture: "scroll", button: null }],
            },
          ]
        : base.bindings,
    }),
  ).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  expect(bridge.publish(evidence())).toEqual({ ok: true, value: true });

  const rect = { column: 0, row: 0, width: 4, height: 4 };
  const placement = (
    node: bigint,
    owner: bigint | null,
    contentRows: number,
  ): NativeGeometryPlacement => ({
    node: String(node),
    generation: "1",
    owner: owner === null ? null : String(owner),
    nativeNode: String(node),
    nativeOwner: owner === null ? null : String(owner),
    rect,
    contentRect: rect,
    clippedRect: rect,
    scrollExtent: { width: rect.width, height: contentRows },
    scrollOffset: { columns: 0, rows: 0 },
    visible: true,
    isOverlay: false,
    zIndex: 0,
    sourceOrder: 0,
  });
  events.acceptCommit({
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
    geometry: {
      geometryHash: "1",
      witness: {
        transaction: "1",
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 80,
        rows: 24,
      },
      hitRegions: [],
      placements: [placement(outer, null, 40), placement(inner, outer, rect.height)],
    },
  });

  let sequence = 0;
  /** Routes one read of wheel reports over `inner`; the report at index `withdrawn` has its route cancelled first. */
  const wheelOverInner = async (reports = REPORTS, withdrawn = -1): Promise<void> => {
    const first = sequence + 1;
    sequence += reports;
    const records = Array.from({ length: reports }, (_, index) =>
      nativeInputRecord(
        first + index,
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
        nativeHitTest(inner, first + index),
      ),
    );
    const cancelled = records[withdrawn];
    if (cancelled !== undefined) {
      const cancellation = new NativeInputRouteCancellation();
      cancellation.cancel();
      attachNativeRecordRouteCancellation(cancelled, cancellation);
    }
    await routeNativeInputRecords(
      {
        routeBridge: bridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending: () => undefined,
        directEvents: events,
      },
      records,
      records.map((record) => nativeInputAdmission(Number(record.sequence))),
    );
  };
  /** The wheel gestures queued for Rust, as `node:rows`; Rust picks the container and the notch. */
  const queued = (): string[] =>
    (events.takeScroll()?.commands ?? []).map(
      (command) => `${command.kind}:${command.node}:${String(command.amount)}`,
    );
  return { commandRows, handled: () => handled, queued, wheelOverInner };
}

describe("a queued wheel run through the direct event hooks", () => {
  it("scrolls only the component whose command claimed it, not the container around it", async () => {
    const { commandRows, queued, wheelOverInner } = fixture(true);
    await wheelOverInner();
    expect(commandRows).toEqual([REPORTS]);
    expect(queued()).toEqual([]);
  });

  it("queues one wheel gesture per report for the container when nothing claims it", async () => {
    const { commandRows, queued, wheelOverInner } = fixture(false);
    await wheelOverInner();
    expect(commandRows).toEqual([]);
    expect(queued()).toEqual(WHEEL_INNER.slice(0, 3));
  });

  it("hands the handler no report after a commit landed mid-run, and still queues one wheel gesture per report for the container", async () => {
    const { handled, queued, wheelOverInner } = fixture(false, true);
    await wheelOverInner(5);
    expect(handled()).toBe(2);
    // A refused report still belongs to the container under the pointer: a list that remounts
    // its rows as it scrolls must not lose it.
    expect(queued()).toEqual(WHEEL_INNER.slice(0, 5));
  });

  it("keeps the container still when a commit landed inside the command that claimed the run", async () => {
    const { commandRows, queued, wheelOverInner } = fixture(true, true);
    await wheelOverInner(5);
    expect(commandRows).toEqual([5]);
    expect(queued()).toEqual([]);
  });

  it("keeps the container still for a report refused inside a claimed run", async () => {
    const { commandRows, queued, wheelOverInner } = fixture(true);
    await wheelOverInner(5, 2);
    expect(commandRows).toEqual([2, 2]);
    expect(queued()).toEqual([]);
  });

  it("scrolls the container for a refused report when the run around it is unclaimed", async () => {
    const { queued, wheelOverInner } = fixture(false);
    await wheelOverInner(5, 2);
    expect(queued()).toEqual(WHEEL_INNER.slice(0, 5));
  });
});
