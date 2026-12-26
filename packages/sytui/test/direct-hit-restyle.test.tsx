import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
let pressed: string[] = [];

function button(id: string): ReactElement {
  return createElement("button", { onPress: () => pressed.push(id) }, id);
}

/** Two buttons on the same cells: the upper one takes the click unless its parent's style lets it through. */
function stack(className: string): ReactElement {
  return createElement(
    "div",
    { className: "relative h-[3lh] w-[20ch]" },
    createElement("div", { className: "absolute left-0 top-0" }, button("lower")),
    createElement("div", { className: `absolute left-0 top-0 ${className}` }, button("upper")),
  );
}

describe("a restyle decides which button the next click reaches", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each([
    ["visibility", "visible", "invisible"],
    ["pointer events", "pointer-events-auto", "pointer-events-none"],
    ["stacking", "z-10", "-z-10"],
  ])("by the %s of its parent", async (_name, over, through) => {
    pressed = [];
    mounted = await render(stack(over), { columns: 30, rows: 5 });
    const { user, rerender } = mounted;
    await user.pointer({ column: 1, row: 0 });
    await rerender(stack(through));
    await user.pointer({ column: 1, row: 0 });
    await rerender(stack(over));
    await user.pointer({ column: 1, row: 0 });
    expect(pressed).toEqual(["upper", "lower", "upper"]);
  });
});
