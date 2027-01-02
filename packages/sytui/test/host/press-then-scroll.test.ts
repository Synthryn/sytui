import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import type { CommitPlaces } from "../../src/host/commit-places.ts";
import { PlacementItems } from "../../src/host/placement-items.ts";
import {
  InputInteractionHost,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/interaction-host.ts";
import { accessibilityFixture } from "./interaction-host-support.ts";
import { commitOf, portFrame, storedPlacement, VIEWPORT } from "./stored-geometry-fixtures.ts";

const FIELD = 1n;
const ROW = 2n;

const port = storedPlacement(3, 0, {
  rect: { column: 0, row: 0, width: 9, height: 10 },
  scrollExtent: { width: 9, height: 40 },
  portFrame: 1,
});
const items = PlacementItems.of([port, storedPlacement(2, 5, { frame: 1 })]);

/** A field and the row, which shows at `places` and can take focus when it is `focusable`. */
function shown(places: CommitPlaces, focusable: boolean): InputInteractionArtifactSnapshot {
  const target = { parentId: null, layer: "content", visible: true, disabled: false } as const;
  const focusOrder = focusable ? [FIELD, ROW] : [FIELD];
  return {
    places,
    focusOrder,
    accessibility: accessibilityFixture(),
    bindings: [],
    focusScopes: [{ id: "root", nodeIds: focusOrder }],
    parents: [FIELD, ROW].map((childId) => ({ childId, parentId: null })),
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [
      { ...target, nodeId: FIELD, pointerEvents: "auto", focusable: true },
      { ...target, nodeId: ROW, pointerEvents: "auto", focusable },
    ],
    hitRegions: [
      {
        targetId: ROW,
        ownerId: ROW,
        layer: "content",
        paintOrder: 0,
        pointerEvents: "auto",
        place: { placement: "1002", owner: null },
      },
    ],
  };
}

/** What has focus after a press on the row, `scrolls` scrolled lines and the row turning focusable. */
function focusAfter(scrolls: number): bigint | null {
  const focus = new FocusManager();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus,
    hitTester: new HitTester(),
  });
  let { places } = commitOf(items, [VIEWPORT, portFrame(port, 0)]);
  const publish = (next: InputInteractionArtifactSnapshot): void => {
    expect(host.replaceArtifacts(next)).toEqual({ ok: true, value: true });
  };
  publish(shown(places, false));
  const press = { type: "mouse", action: "press", button: "primary", column: 2, row: 5 } as const;
  expect(host.dispatch({ ...press, delta: 0, modifiers: [], routeGeneration: "0" })).toMatchObject({
    ok: true,
    value: { targetId: ROW },
  });
  for (let rows = 1; rows <= scrolls; rows += 1) {
    ({ places } = commitOf(items, [VIEWPORT, portFrame(port, rows)], places));
    publish(shown(places, false));
  }
  publish(shown(places, true));
  return focus.state.focusedNodeId;
}

describe("a press on a row that cannot take focus yet", () => {
  it("gives it focus when it can soon, and not after the page scrolled on", () => {
    expect(focusAfter(1)).toBe(ROW);
    expect(focusAfter(4)).toBe(FIELD);
  });
});
