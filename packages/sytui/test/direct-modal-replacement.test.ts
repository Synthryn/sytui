import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createFixture, h } from "./direct-events-helpers.ts";

const dialog = (name: string): ReactElement =>
  h(
    "overlay",
    { key: name, layer: "modal" },
    h("view", { id: `${name}-first`, focusable: true }, h("text", null, name)),
    h("view", { id: `${name}-second`, focusable: true }, h("text", null, name)),
  );

const app = (...names: string[]): ReactElement =>
  h(
    "view",
    { className: "flex-col" },
    h("view", { id: "menu", focusable: true }, h("text", null, "menu")),
    ...names.map(dialog),
  );

describe("open dialogs changing in one render", () => {
  it("moves focus into the dialog that replaces the top one", () => {
    const fixture = createFixture();
    fixture.render(app("base", "old"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("old-first"));
    fixture.render(app("base", "new"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("new-first"));
    fixture.render(app("base"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("base-first"));
  });

  it("keeps focus in the top dialog when another opens below it", () => {
    const fixture = createFixture();
    fixture.render(app("base", "top"));
    expect(fixture.host.requestFocus(fixture.node("top-second")).ok).toBe(true);
    fixture.render(app("base", "middle", "top"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("top-second"));
    fixture.render(app("base", "middle"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("middle-first"));
  });

  it("moves focus to the dialog that comes to the top", () => {
    const fixture = createFixture();
    fixture.render(app("base", "left", "right"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("right-first"));
    fixture.render(app("base", "right", "left"));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("left-first"));
  });
});
