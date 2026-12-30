import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { InputInteractionHost, NativeInteractionRouteBridge } from "../src/host/index.ts";
import type { SliceHandle } from "../src/jsx/index.ts";
import { createDirectRoot } from "../src/react/index.ts";
import { pressCommandId } from "../src/direct-interaction-props.ts";
import { createDirectEvents } from "../src/direct-events.ts";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { routeNativeInput, routeNativeInputRecords } from "../src/native-facade-input.ts";
import {
  NativeInputRouteCancellation,
  attachNativeEventRouteCancellation,
  attachNativeRecordRouteCancellation,
} from "../src/host/native-input-private.ts";
import { defined, h } from "./direct-events-helpers.ts";
import {
  artifacts,
  evidence,
  identity,
  nativeHitTest,
  nativeInputAdmission,
  nativeInputRecord,
  pointerEvent,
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
  const { promise: gate, resolve: openGate } = Promise.withResolvers<void>();
  const host = new InputInteractionHost({
    onKeyAsync: async (event) => {
      if (event.key === "blocker") await gate;
      return true;
    },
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
    onPointerUp: () => seen.push(`${id}:pointerup`),
    onPressEnd: () => seen.push(`${id}:pressend`),
    onPressStart: () => seen.push(`${id}:pressstart`),
    onPress: () => seen.push(`${id}:press`),
  });
  root.render(
    h(
      "view",
      { id: "wrap" },
      h("view", { key: "under", ...watch("under") }),
      h("view", { key: "modal", ...watch("modal") }),
    ),
  );
  const handles = defined(root.take() ?? undefined, "the first commit").handles;
  expect(defined(handles.get("under"), "under").node).toBe(UNDER);
  expect(defined(handles.get("modal"), "modal").node).toBe(MODAL);
  const observer = { consume: false };
  graph.subscribePointer((event) => {
    if (event.phase === "press") observed.push(event.target?.id ?? "nothing");
    if (observer.consume && event.phase === "press") event.consume();
  });
  const base = artifacts();
  expect(
    host.replaceArtifacts({
      ...base,
      bindings: [UNDER, MODAL].map((node) => ({
        ...defined(base.bindings[0], "binding"),
        id: pressCommandId(node),
        actionId: node,
        targetId: node,
        keyboardRoutes:
          node === UNDER ? (defined(base.bindings[0], "binding").keyboardRoutes ?? []) : [],
      })),
      commandTargets: [UNDER, MODAL].map((node) => ({
        actionId: node,
        commandId: pressCommandId(node),
        nodeId: node,
        semanticCommandId: pressCommandId(node),
      })),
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
    const current = evidence();
    return {
      ...current,
      commit: { ...current.commit, transaction },
      targets: (current.targets ?? []).map((target) => ({ ...target, node: shifted(target.node) })),
      hitRegions: (current.hitRegions ?? []).map((region) => ({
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

  // Frame 2 keeps the point over "under" but declares a topmost modal scope that owns only "modal".
  const openModalScope = (): void => {
    expect(
      host.replaceArtifacts({
        ...defined(host.artifacts ?? undefined, "artifacts"),
        focusScopes: [
          { id: "root", inert: true, nodeIds: [UNDER] },
          { id: "dialog", modal: true, parentId: "root", nodeIds: [MODAL] },
        ],
      }),
    ).toEqual({ ok: true, value: true });
    expect(bridge.publish(frame("2", true)).ok).toBe(true);
  };

  const state = {
    routeBridge: bridge,
    pending: null,
    inputAdmissions: [],
    consumeInterrupts: false,
    suppressNativeResize: undefined,
    setPending: () => undefined,
    directEvents: events,
  };
  /** `turned`: shown at column 32, where frame 2 has "under", as text that stands at column 12. */
  const mouse = (
    action: "press" | "release",
    sequence: number,
    rustHit: boolean,
    turned: boolean,
  ) =>
    nativeInputRecord(
      sequence,
      {
        type: "mouse",
        action,
        button: "primary",
        ...(turned ? { column: 32, textColumn: 12 } : { column: 12 }),
        row: 2,
        delta: 0,
        modifiers: [],
        pointerId: 1,
        routeGeneration: "native-source",
      },
      rustHit
        ? {
            ...nativeHitTest(UNDER, sequence),
            column: turned ? 32 : 12,
            visibleRect: { column: 12, row: 2, width: 1, height: 1 },
          }
        : undefined,
    );
  let moves = 1;
  const publishMoved = (): void => {
    const published = bridge.publish(frame(String(++moves), false));
    if (!published.ok) throw new Error(published.error.code);
  };
  type Via = "records" | "semantic";
  /** Routes one pointer admitted under frame 1; `failRoute` cancels it while it queues. */
  const send = async (
    via: Via,
    action: "press" | "release",
    sequence: number,
    options: {
      rustHit?: boolean;
      turned?: boolean;
      frame2?: "moved" | "modal";
      failRoute?: boolean;
    } = {},
  ): Promise<void> => {
    const cancellation = new NativeInputRouteCancellation();
    const admission = nativeInputAdmission(sequence);
    const blocker =
      options.failRoute === true
        ? host.dispatchAsync({
            type: "key",
            key: "blocker",
            modifiers: [],
            routeGeneration: "other-interaction",
          })
        : null;
    let routing: Promise<void>;
    if (via === "records") {
      const record = mouse(action, sequence, options.rustHit ?? true, options.turned ?? false);
      attachNativeRecordRouteCancellation(record, cancellation);
      if (options.frame2 === "modal") openModalScope();
      else if (options.frame2 === "moved") publishMoved();
      routing = routeNativeInputRecords(state, [record], [admission]);
    } else {
      const event = pointerEvent(UNDER, action, 12, BigInt(sequence));
      const routed = { ...event, target: identity(UNDER) };
      attachNativeEventRouteCancellation(routed, cancellation);
      if (options.frame2 === "modal") openModalScope();
      else if (options.frame2 === "moved") publishMoved();
      routing = routeNativeInput(state, { revision: { major: 0, minor: 1 }, events: [routed] }, [
        admission,
      ]);
    }
    if (blocker !== null) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      cancellation.cancel();
      openGate();
      await blocker;
    }
    await routing;
  };
  const unmountUnder = (): void => {
    root.render(h("view", { id: "wrap" }, h("view", { key: "modal", ...watch("modal") })));
    root.take();
  };
  return { seen, observed, send, events, observer, unmountUnder };
}

describe("a press admitted under a superseded commit through the direct hooks", () => {
  it.each([
    { name: "with a Rust hit receipt", rustHit: true },
    { name: "without one (phone tap)", rustHit: false },
  ])("reaches the modal, never the node beneath it, $name", async ({ rustHit }) => {
    const { seen, observed, send } = fixture();
    await send("records", "press", 1, { rustHit, frame2: "moved" });
    expect(seen.filter((entry) => entry.startsWith("under:"))).toEqual([]);
    // An outside-press observer must see the modal, not nothing and not the old node.
    expect(observed).toEqual(["modal"]);
    expect(seen).toContain("modal:pointerdown");
  });

  it.each([
    { name: "with a Rust hit receipt", rustHit: true },
    { name: "without one", rustHit: false },
  ])("reaches the element whose turned text is shown there, $name", async ({ rustHit }) => {
    const { observed, send } = fixture();
    await send("records", "press", 1, { rustHit, turned: true, frame2: "moved" });
    expect(observed).toEqual(["modal"]);
  });

  it("reaches the modal through the semantic route too", async () => {
    const { seen, observed, send } = fixture();
    await send("semantic", "press", 1, { frame2: "moved" });
    expect(seen.filter((entry) => entry.startsWith("under:"))).toEqual([]);
    expect(observed).toEqual(["modal"]);
  });

  it.each(["records", "semantic"] as const)(
    "never reaches the node beneath a modal scope that frame 2 opens over it (%s)",
    async (via) => {
      const { seen, observed, send } = fixture();
      await send(via, "press", 1, { frame2: "modal" });
      expect(seen.filter((entry) => entry.startsWith("under:"))).toEqual([]);
      expect(observed).not.toContain("under");
    },
  );

  it("still routes a current press by the Rust witness", async () => {
    const { seen, observed, send } = fixture();
    await send("records", "press", 1);
    expect(observed).toEqual(["under"]);
    expect(seen).toContain("under:pointerdown");
  });

  it.each(["records", "semantic"] as const)(
    "ends the press of a superseded release whose route failed (%s)",
    async (via) => {
      const { seen, send, events } = fixture();
      await send(via, "press", 1);
      expect(events.styleNodes().active).toBe(UNDER);
      await send(via, "release", 2, { frame2: "moved", failRoute: true });
      expect(seen).toContain("under:pressend");
      expect(seen).toContain("under:pointerup");
      expect(events.styleNodes().active).toBeNull();
      // The next tap is not swallowed by a stale press: it presses what is now under the point.
      await send(via, "press", 3);
      await send(via, "release", 4);
      expect(seen).toContain("modal:press");
    },
  );

  it("ends a consumed press whose queued release was cancelled after its node unmounted", async () => {
    const { seen, observer, send, unmountUnder } = fixture();
    observer.consume = true;
    await send("records", "press", 1);
    observer.consume = false;
    unmountUnder();
    await send("records", "release", 2, { failRoute: true });
    // The next tap is not swallowed as the release of the consumed press.
    await send("records", "press", 3, { frame2: "moved" });
    await send("records", "release", 4);
    expect(seen).toContain("modal:pointerup");
    expect(seen).toContain("modal:press");
  });

  it.each(["records", "semantic"] as const)(
    "ends an unconsumed press whose current release was cancelled while queued (%s)",
    async (via) => {
      const { seen, send, events } = fixture();
      await send(via, "press", 1);
      await send(via, "release", 2, { failRoute: true });
      expect(seen).toContain("under:pressend");
      expect(events.styleNodes().active).toBeNull();
    },
  );
});
