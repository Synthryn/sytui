import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const LIMIT = 65_536;

const size = (instance: DirectInstance): number =>
  instance.children.reduce((sum, child) => sum + size(child), 1);
const mounted = (): number =>
  (latestFocusHost()?.roots() ?? []).reduce((sum, root) => sum + size(root), 0);

/** A field, a line that says what happened, and a scroller with `count` boxes of one line. */
function Full({ count }: { readonly count: number }): ReactElement {
  const [typed, setTyped] = useState("");
  const [hovered, setHovered] = useState(false);
  return h(
    "div",
    { className: "flex h-full flex-col" },
    h("input", { autoFocus: true, className: "w-full shrink-0", onChange: setTyped }),
    h("p", { className: "shrink-0" }, `typed ${typed} hovered ${hovered}`),
    h(
      "div",
      { className: "min-h-0 grow overflow-y-auto", "data-testid": "rows" },
      h("p", { onHoverStart: () => setHovered(true) }, `first ${typed}`),
      Array.from({ length: count }, (_, index) => h("p", { key: index }, `row ${index}`)),
    ),
  );
}

describe("an app with every element it can have", () => {
  afterEach(unmountAll);

  it.each(["cell", "kitty"] as const)("goes on after each kind of event: %s", async (renderer) => {
    const view = await mount(h(Full, { count: 1 }), { renderer, rows: 24, columns: 80 });
    const perRow = mounted();
    await view.rerender(h(Full, { count: 2 }));
    const each = mounted() - perRow;
    const count = 1 + Math.floor((LIMIT - perRow) / each);
    await view.rerender(h(Full, { count }));
    expect(mounted()).toBeGreaterThan(LIMIT - each);
    expect(view.frame()).toContain("row 3");

    await view.user.keyboard("x");
    expect(view.frame()).toContain("typed x hovered false");
    expect(view.frame()).toContain("first x");
    await view.user.hover(view.getByText("first x"));
    expect(view.frame()).toContain("hovered true");
    await view.user.scroll(view.getByTestId("rows"), 3);
    expect(view.frame()).not.toContain("first x");
    await view.user.keyboard("y");
    expect(view.frame()).toContain("typed xy");
    await view.rerender(h(Full, { count: count - 1 }));
    await view.rerender(h(Full, { count }));
    await view.user.keyboard("z");
    expect(view.frame()).toContain("typed xyz");
  });
});
