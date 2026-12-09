import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { InputInteractionHost, NativeInteractionRouteBridge } from "../src/host/index.ts";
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

// The fixture host publishes nodes 1 and 2; the app's elements are nodes 2 and 3.
const UNDER = 2n;
const MODAL = 3n;
const shifted = (node: bigint): bigint => node + 1n;

/**
 * The real direct hooks on the real record route. Node 2 is a modal that opens in frame 2 over
 * the point node 1 ("under") owned in frame 1 (the fixture host geometry publishes both as targets).
 */
function fixture() {
  const seen: string[] = [];
  const observed: string[] = [];
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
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
  const events = createDirectEvents({ graph, batch: (run) => root.flushSync(run) });
  const watch = (id: string): Record<string, unknown> => ({
    id,
    onPointerDown: () => seen.push(`${id}:pointerdown`),
    onPressStart: () => seen.push(`${id}:pressstart`),
    onPress: () => seen.push(`${id}:press`),
  });
  root.render(h("view", { id: "wrap" }, h("view", watch("under")), h("view", watch("modal"))));
  const handles = defined(root.take() ?? undefined, "the first commit").handles;
  expect(defined(handles.get("under"), "under").node).toBe(UNDER);
  expect(defined(handles.get("modal"), "modal").node).toBe(MODAL);
  graph.subscribePointer((event) => {
    if (event.phase === "press") observed.push(event.target?.id ?? "nothing");
  });
  const base = artifacts();
  expect(
    host.replaceArtifacts({
      ...base,
      targets: base.targets.map((target) => ({ ...target, nodeId: shifted(target.nodeId) })),
      hitRegions: base.hitRegions.map((region) => ({
        ...region,
        targetId: shifted(region.targetId),
        ownerId: shifted(region.ownerId),
      })),
      focusOrder: base.focusOrder.map(shifted),
      focusScopes: [{ id: "root", nodeIds: base.focusOrder.map(shifted) }],
      parents: base.parents.map((link) => ({ ...link, childId: shifted(link.childId) })),
    }),
  ).toEqual({ ok: true, value: true });
  const bridge = new NativeInteractionRouteBridge({
    interaction: host,
    sessionGeneration: 1n,
    routeGeneration: "native-1",
  });
  // The point (column 12, row 2) lies over whichever of the two nodes `coverOne` selects.
  const frame = (transaction: string, coverOne: boolean) => {
    const base = evidence();
    return {
      ...base,
      commit: { ...base.commit, transaction },
      targets: (base.targets ?? []).map((target) => ({ ...target, node: shifted(target.node) })),
      hitRegions: (base.hitRegions ?? []).map((region) => ({
        ...region,
        target: { ...region.target, node: shifted(region.target.node) },
        owner: { ...region.owner, node: shifted(region.owner.node) },
        rect: {
          column: (region.target.node === 1n) === coverOne ? 10 : 30,
          row: 1,
          width: 5,
          height: 3,
        },
      })),
    };
  };
  expect(bridge.publish(frame("1", true))).toEqual({ ok: true, value: true });

  const press = async (rustHit: boolean, publishModal: boolean): Promise<void> => {
    const record = nativeInputRecord(
      1,
      {
        type: "mouse",
        action: "press",
        button: "primary",
        column: 12,
        row: 2,
        delta: 0,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-source",
      },
      rustHit
        ? {
            ...nativeHitTest(UNDER, 1),
            column: 12,
            visibleRect: { column: 12, row: 2, width: 1, height: 1 },
          }
        : undefined,
    );
    if (publishModal) expect(bridge.publish(frame("2", false)).ok).toBe(true);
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
      [record],
      [nativeInputAdmission(1)],
    );
  };
  return { seen, observed, press };
}

describe("a press admitted under a superseded commit through the direct hooks", () => {
  it.each([
    { name: "with a Rust hit receipt", rustHit: true },
    { name: "without one (phone tap)", rustHit: false },
  ])("reaches the modal, never the node beneath it, $name", async ({ rustHit }) => {
    const { seen, observed, press } = fixture();
    await press(rustHit, true);
    expect(seen.filter((entry) => entry.startsWith("under:"))).toEqual([]);
    // An outside-press observer must see the modal, not nothing and not the old node.
    expect(observed).toEqual(["modal"]);
    expect(seen).toContain("modal:pointerdown");
  });

  it("still routes a current press by the Rust witness", async () => {
    const { seen, observed, press } = fixture();
    await press(true, false);
    expect(observed).toEqual(["under"]);
    expect(seen).toContain("under:pointerdown");
  });
});
