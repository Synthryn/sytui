import { describe, expect, it } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "../src/core/index.ts";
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

const REPORTS = 3;

/**
 * The real direct event hooks on the real native record route: an `inner` view inside an `outer`
 * scroll container with more content than fits. `claimed` gives `inner` a wheel command.
 */
function fixture(claimed: boolean) {
  /** The wheel rows each command invocation received. */
  const commandRows: number[] = [];
  /** Every scroll the direct hooks asked for, as `id:row`. */
  const scrolled: string[] = [];
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: (invocation) => {
      commandRows.push(invocation.pointer?.deltaRow ?? 0);
    },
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
    scrollTo: (instance, row) => {
      scrolled.push(`${String(instance.props["id"])}:${String(row)}`);
    },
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
      placements: [placement(outer, null, 40), placement(inner, outer, rect.height)],
    },
  });

  const wheelOverInner = async (): Promise<void> => {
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
        nativeHitTest(inner, index + 1),
      ),
    );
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
  return { commandRows, scrolled, wheelOverInner };
}

describe("a queued wheel run through the direct event hooks", () => {
  it("scrolls only the component whose command claimed it, not the container around it", async () => {
    const { commandRows, scrolled, wheelOverInner } = fixture(true);
    await wheelOverInner();
    expect(commandRows).toEqual([REPORTS]);
    expect(scrolled).toEqual([]);
  });

  it("scrolls the container once per report when nothing claims it", async () => {
    const { commandRows, scrolled, wheelOverInner } = fixture(false);
    await wheelOverInner();
    expect(commandRows).toEqual([]);
    expect(scrolled).toEqual(["outer:1", "outer:2", "outer:3"]);
  });
});
