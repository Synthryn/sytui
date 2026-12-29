import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { createFixture } from "./direct-events-helpers.ts";

const page = (rows: readonly string[]) =>
  h(
    "view",
    { id: "root" },
    h("view", { id: "first", focusable: true }),
    h(
      "view",
      { id: "list" },
      rows.map((id) => h("view", { key: id, id, focusable: true })),
    ),
  );

describe("a focused row that is removed", () => {
  it.each([
    ["b", ["a", "c"], "c"],
    ["c", ["a", "b"], "b"],
  ])("moves focus from %s to the neighbouring row", (removed, left, neighbour) => {
    const fixture = createFixture();
    fixture.render(page(["a", "b", "c"]));
    fixture.host.focusNode(fixture.node(removed));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node(removed));
    fixture.render(page(left));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node(neighbour));
  });
});
