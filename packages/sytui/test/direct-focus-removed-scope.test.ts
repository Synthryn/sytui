import { describe, expect, it } from "vitest";
import { createFixture, h } from "./direct-events-helpers.ts";

/** A page whose modal sheet holds the focus; `open` false removes the sheet from the tree. */
const page = (open: boolean, log: string[]) =>
  h(
    "view",
    { id: "root", onKeyDownCapture: (event: { key: string }) => log.push(`root:${event.key}`) },
    h("view", { id: "opener", focusable: true }),
    open
      ? h("overlay", { layer: "modal", id: "sheet" }, h("view", { id: "field", focusable: true }))
      : null,
  );

describe("a key that arrives after a modal scope left the tree, before it is published", () => {
  it("reaches the restore target's handlers instead of being dropped", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(page(false, log));
    fixture.render(page(true, log));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("field"));
    // React commits the close; the host has not published it yet.
    fixture.root.flushSync(() => fixture.root.render(page(false, log)));
    await fixture.key("p");
    expect(log).toEqual(["root:p"]);
  });

  it("moves host focus off the removed node in the same commit", () => {
    const fixture = createFixture();
    fixture.render(page(false, []));
    fixture.render(page(true, []));
    fixture.render(page(false, []));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("opener"));
  });
});
