import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { Toolbar, ToolbarContext } from "../../src/components/toolbar/index.ts";
import { Provider, provide } from "../../src/components/shared/index.ts";
import doc from "../../../../showcase/src/docs/toolbar/toolbar.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const stop = (id: string): ReactElement =>
  h("view", { key: id, id, focusable: true }, h("text", null, id));

const buttons = (): ReactElement[] => ["a", "b", "c"].map((id) => h(Button, { id, key: id }, id));

const page = (toolbar: ReactElement): ReactElement =>
  h("view", { className: "flex-col" }, stop("lead"), toolbar, stop("tail"));

const focusAfter = async (view: Mounted, keys: string): Promise<string | null | undefined> => {
  await view.user.keyboard(keys);
  return getFocused()?.id;
};

describe("Toolbar", () => {
  afterEach(unmountAll);
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/toolbar/toolbar.doc.tsx", import.meta.url)
      .pathname,
    element: h(Toolbar, { "aria-label": "T", className: "bg-muted" }, h("text", null, "tools")),
    text: "tools",
    token: "muted",
    property: "background",
    long: h(Toolbar, { "aria-label": "T" }, h("text", null, "x".repeat(1000))),
  });

  it("publishes a named toolbar that parents its controls", async () => {
    const view = await mount(h(Toolbar, { "aria-label": "Tools" }, ...buttons()));
    expect(view.getByRole("toolbar", { name: "Tools" })).toBeDefined();
    expect(view.getByRole("toolbar", { name: "Tools", orientation: "horizontal" })).toBeDefined();
    const nodes = view.accessibility().nodes;
    const toolbar = nodes.find((node) => node.role === "toolbar");
    expect(nodes.filter((node) => node.parentId === toolbar?.id)).toHaveLength(3);
  });

  it("moves focus with Left and Right, wrapping at both ends", async () => {
    const view = await mount(page(h(Toolbar, { "aria-label": "T" }, ...buttons())));
    expect(await focusAfter(view, "{Tab}")).toBe("a");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("b");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("c");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("a");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("c");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("c");
  });

  it("vertical toolbars use Up and Down and ignore Left and Right", async () => {
    const view = await mount(
      page(h(Toolbar, { "aria-label": "T", orientation: "vertical" }, ...buttons())),
    );
    expect(view.getByRole("toolbar", { name: "T", orientation: "vertical" })).toBeDefined();
    expect(await focusAfter(view, "{Tab}")).toBe("a");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("b");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("b");
    expect(await focusAfter(view, "{ArrowUp}{ArrowUp}")).toBe("c");
  });

  it("Tab leaves the toolbar forwards and Shift+Tab backwards from any control", async () => {
    const view = await mount(page(h(Toolbar, { "aria-label": "T" }, ...buttons())));
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(getFocused()?.id).toBe("b");
    expect(await focusAfter(view, "{Tab}")).toBe("tail");
    // Coming back lands on the control that was focused, not on an end.
    expect(await focusAfter(view, "\u001b[Z")).toBe("b");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("a");
    expect(await focusAfter(view, "\u001b[Z")).toBe("lead");
    expect(await focusAfter(view, "{Tab}")).toBe("a");
  });

  it("remembers the last-focused control when Tab re-enters from either side", async () => {
    const view = await mount(page(h(Toolbar, { "aria-label": "T" }, ...buttons())));
    await view.user.keyboard("{Tab}{ArrowRight}{ArrowRight}");
    expect(getFocused()?.id).toBe("c");
    expect(await focusAfter(view, "{Tab}")).toBe("tail");
    expect(await focusAfter(view, "\u001b[Z")).toBe("c");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("b");
    expect(await focusAfter(view, "\u001b[Z")).toBe("lead");
    expect(await focusAfter(view, "{Tab}")).toBe("b");
  });

  it("skips disabled controls and works with toggle buttons", async () => {
    const view = await mount(
      page(
        h(
          Toolbar,
          { "aria-label": "T" },
          h(ToggleButton, { id: "a" }, "a"),
          h(Button, { id: "b", isDisabled: true }, "b"),
          h(ToggleButton, { id: "c" }, "c"),
        ),
      ),
    );
    expect(await focusAfter(view, "{Tab}")).toBe("a");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("c");
    await view.user.keyboard("{Enter}");
    expect(view.accessibility().nodes.find((node) => node.name === "c")?.state?.selected).toBe(
      true,
    );
  });

  it("leaves arrow keys alone in a text input and lets other keys reach ancestors", async () => {
    const keys: string[] = [];
    const view = await mount(
      h(
        "view",
        { onKeyDown: (event) => keys.push(event.key) },
        h(
          Toolbar,
          { "aria-label": "T" },
          h("input", { id: "field", value: "abc", onChange: () => undefined }),
          h(Button, { id: "go" }, "go"),
        ),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("field");
    await view.user.keyboard("{ArrowRight}");
    expect(getFocused()?.id).toBe("field");
    expect(keys).toContain("ArrowRight");
  });

  it("passes the orientation to className and style and reads ToolbarContext", async () => {
    const seen: (string | undefined)[] = [];
    const view = await mount(
      h(
        Provider,
        { values: [provide(ToolbarContext, { "aria-label": "From context" })] },
        h(Toolbar, {
          orientation: "vertical",
          className: (values) => (seen.push(values.orientation), "flex flex-col"),
          style: () => ({}),
          children: buttons(),
        }),
      ),
    );
    expect(seen.at(-1)).toBe("vertical");
    expect(view.getByRole("toolbar", { name: "From context" })).toBeDefined();
  });

  it("survives 200 rapid arrow keys with the right final focus", async () => {
    const view = await mount(page(h(Toolbar, { "aria-label": "T" }, ...buttons())));
    await view.user.keyboard("{Tab}");
    for (let count = 0; count < 200; count += 1) await view.user.keyboard("{ArrowRight}");
    expect(getFocused()?.id).toBe("c");
  });
});
