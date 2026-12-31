import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { render, type RenderResult } from "../src/testing.ts";

const ring = (name: string) => ({
  children: (state: { isFocused: boolean; isFocusVisible: boolean }) =>
    h(
      "text",
      null,
      `${name}${state.isFocused ? " focused" : ""}${state.isFocusVisible ? "+" : ""}`,
    ),
});

const pair = (): ReactElement =>
  h(
    "view",
    { className: "flex-col" },
    h(Button, { key: "a", ...ring("one") }),
    h(Button, { key: "b", ...ring("two") }),
  );

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return h(Button, { onPress: () => setCount((n) => n + 1) }, `count ${String(count)}`);
}

describe("the first Tab", () => {
  let view: RenderResult | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it.each(["{Tab}", "{Shift>}{Tab}{/Shift}"])(
    "%s shows focus on the first control before moving",
    async (keys) => {
      view = await render(pair(), { columns: 30, rows: 6 });
      expect(view.frame()).not.toContain("+");
      await view.user.keyboard(keys);
      expect(view.frame()).toContain("one focused+");
      await view.user.keyboard(keys);
      expect(view.frame()).toContain("two focused+");
    },
  );

  it("shows focus on a clicked control instead of leaving it", async () => {
    view = await render(pair(), { columns: 30, rows: 6 });
    await view.user.press(view.getByText("two"));
    await view.user.keyboard("{Tab}");
    expect(view.frame()).toContain("two focused+");
  });

  it("moves on from a control the keyboard has already been shown on", async () => {
    view = await render(pair(), { columns: 30, rows: 6 });
    await view.user.keyboard("{Enter}");
    await view.user.press(view.getByText(/^one/));
    await view.user.keyboard("{Tab}");
    expect(view.frame()).toContain("two focused+");
  });

  it("counts once with Tab then Enter", async () => {
    view = await render(h(Counter), { columns: 30, rows: 4 });
    await view.user.keyboard("{Tab}{Enter}");
    expect(view.frame()).toContain("count 1");
  });

  it("types into the first field without a click, and Tab then leaves it", async () => {
    view = await render(
      h(
        "view",
        { className: "flex-col" },
        h("input", { "aria-label": "name", className: "focus-visible:underline" }),
        h(Button, ring("go")),
      ),
      { columns: 30, rows: 6 },
    );
    await view.user.keyboard("hi{Tab}");
    expect(view.frame()).toContain("hi");
    expect(view.frame()).toContain("go focused+");
  });

  it("leaves the first field after a paste into it", async () => {
    view = await render(
      h(
        "view",
        { className: "flex-col" },
        h("input", { "aria-label": "name" }),
        h(Button, ring("go")),
      ),
      { columns: 30, rows: 6 },
    );
    await view.user.keyboard("\u001b[200~Ada\u001b[201~");
    await view.user.keyboard("{Tab}");
    expect(view.frame()).toContain("Ada");
    expect(view.frame()).toContain("go focused+");
  });
});

describe("a key that is not about the focus, pressed first", () => {
  let view: RenderResult | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it.each(["{PageDown}", "{Home}", "{Control>}k{/Control}", "{Escape}", "x"])(
    "%s draws no ring on the control that holds the focus unasked",
    async (keys) => {
      view = await render(pair(), { columns: 30, rows: 6 });
      await view.user.keyboard(keys);
      expect(view.frame()).not.toContain("+");
    },
  );
});

/** A header of controls, whose first one holds the focus, over a page that scrolls. */
const headed = (): ReactElement =>
  h(
    "view",
    { className: "flex flex-col h-full" },
    h(Button, { size: "small", ...ring("menu") }),
    h(
      "view",
      { className: "flex flex-col flex-1 overflow-y-auto" },
      Array.from({ length: 30 }, (_, at) =>
        h("text", { key: at, className: "shrink-0" }, `line ${String(at)}.`),
      ),
    ),
  );

describe("page keys, pressed while no focus shows", () => {
  let view: RenderResult | null = null;
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it("scroll the page, although the focus is held outside of it", async () => {
    view = await render(headed(), { columns: 30, rows: 8 });
    await view.user.keyboard("{PageDown}");
    expect(view.frame()).not.toContain("line 0.");
    await view.user.keyboard("{Home}");
    expect(view.frame()).toContain("line 0.");
    await view.user.keyboard("{End}");
    expect(view.frame()).toContain("line 29.");
    await view.user.keyboard("{PageUp}");
    expect(view.frame()).not.toContain("line 29.");
    expect(view.frame()).not.toContain("+");
  });

  it("stay with the focus once it shows", async () => {
    view = await render(headed(), { columns: 30, rows: 8 });
    await view.user.keyboard("{Tab}{PageDown}");
    expect(view.frame()).toContain("line 0.");
  });
});
