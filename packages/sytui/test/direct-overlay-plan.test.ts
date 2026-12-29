import { createElement as h, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { planDirectOverlays } from "../src/direct-overlay-plan.ts";
import type { NativeOverlayPlacement } from "../src/jsx/index.ts";
import { directSource } from "./native-facade-fixtures.ts";

const VIEWPORT = { columns: 30, rows: 10 };

/** The placements sent for the overlays of a page that has a `trigger` to anchor to, in paint order. */
async function placements(...overlays: readonly ReactNode[]): Promise<{
  readonly placed: readonly NativeOverlayPlacement[];
  readonly trigger: string;
}> {
  const page = h("view", null, h("view", { id: "trigger" }), ...overlays);
  const fixture = directSource({ current: null }, page, VIEWPORT);
  await fixture.ready;
  fixture.commit();
  const tree = fixture.source.direct.overlays();
  const plan = planDirectOverlays(tree);
  return {
    placed: (plan?.overlays ?? []).flatMap(({ placement }) => placement ?? []),
    trigger: String(tree.handles.get("trigger")?.node),
  };
}

describe("overlay placements sent to the engine", () => {
  it("names the anchor and the defaults of an anchored overlay", async () => {
    const { placed, trigger } = await placements(h("overlay", { anchorId: "trigger" }, "menu"));
    expect(placed).toEqual([
      {
        kind: "anchored",
        node: trigger,
        side: "bottom",
        align: "center",
        offset: 0,
        crossOffset: 0,
        flip: true,
        padding: 0,
      },
    ]);
  });

  it("sends the authored side, distances and flip", async () => {
    const { placed } = await placements(
      h("overlay", {
        anchorId: "trigger",
        placement: "left end",
        offset: 2,
        crossOffset: -1,
        containerPadding: 3,
        shouldFlip: false,
      }),
    );
    expect(placed).toEqual([
      expect.objectContaining({
        side: "left",
        align: "end",
        offset: 2,
        crossOffset: -1,
        padding: 3,
        flip: false,
      }),
    ]);
  });

  it("insets an overlay with offsets from its owner, and one without any from the viewport", async () => {
    const { placed } = await placements(
      h("overlay", { key: "a", placementRight: 1, placementBottom: 2 }),
      h("overlay", { key: "b", layer: "modal" }),
    );
    expect(placed).toEqual([
      expect.objectContaining({ kind: "within", right: 1, bottom: 2 }),
      { kind: "within" },
    ]);
  });

  it("points an arrow at the anchor of the overlay around it", async () => {
    const arrow = h("overlay", { arrow: true });
    const { placed, trigger } = await placements(
      h("overlay", { anchorId: "trigger", placement: "top", offset: 1, "data-arrow-gap": true }, [
        h("view", { key: "row" }, arrow),
      ]),
    );
    expect(placed[1]).toMatchObject({ kind: "arrow", node: trigger, side: "top", gap: true });
  });

  it.each<[Record<string, unknown>, string]>([
    [{ anchorId: "nothing" }, "references a missing anchor"],
    [{ placementColumn: 1, placementRight: 1 }, "cannot combine placementColumn"],
    [{ placementRow: -1 }, "non-negative integer cells"],
    [{ anchorId: "trigger", offset: 2 ** 40 }, "offset must be an integer"],
    [{ arrow: true }, "must be inside an anchored overlay"],
  ])("rejects %j", async (props, message) => {
    await expect(placements(h("overlay", props))).rejects.toThrow(message);
  });
});
