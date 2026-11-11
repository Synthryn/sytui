/** @jsxImportSource @sytui/react */
import { createElement, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
async function mount(
  element: ReactElement,
  options?: Parameters<typeof render>[1],
): Promise<RenderResult> {
  mounted = await render(element, options);
  return mounted;
}

function Field(): ReactElement {
  const [value, setValue] = useState("");
  return createElement(
    "view",
    null,
    createElement("input", { value, placeholder: "type", onChange: setValue }),
    createElement("text", null, `echo:${value}`),
  );
}

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return createElement(
    "view",
    null,
    createElement("text", null, `count ${count}`),
    createElement(
      "view",
      { onPress: () => setCount(count + 1), className: "p-1" },
      createElement("text", null, "Increment"),
    ),
  );
}

describe("sytui/testing render", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("presses a button found by role and name, and by keyboard Enter", async () => {
    const { user, getByRole, getByText, frame } = await mount(createElement(Counter));
    expect(frame()).toContain("count 0");
    await user.press(getByRole("button", { name: "Increment" }));
    expect(getByText("count 1")).toBeDefined();
    await user.keyboard("{Tab}{Enter}");
    expect(frame()).toContain("count 2");
  });

  it("orders onPressStart, onPressEnd and onPress", async () => {
    const events: string[] = [];
    const { user, getByRole } = await mount(
      createElement(
        "view",
        {
          onPressStart: () => events.push("start"),
          onPressEnd: () => events.push("end"),
          onPress: () => events.push("press"),
        },
        createElement("text", null, "Go"),
      ),
    );
    await user.press(getByRole("button", { name: "Go" }));
    expect(events).toEqual(["start", "end", "press"]);
  });

  it("fires hover start and end", async () => {
    const events: string[] = [];
    const { user, getByText } = await mount(
      createElement(
        "view",
        { onHoverStart: () => events.push("in"), onHoverEnd: () => events.push("out") },
        createElement("text", null, "Over me"),
        createElement("text", null, "Elsewhere"),
      ),
    );
    await user.hover(getByText("Over me"));
    expect(events).toEqual(["in"]);
    await user.pointer({ column: 79, row: 23 });
    expect(events).toEqual(["in", "out"]);
  });

  it("types into a controlled input", async () => {
    const { user, getByText } = await mount(createElement(Field));
    await user.keyboard("{Tab}");
    await user.type("hi");
    expect(getByText("echo:hi")).toBeDefined();
  });

  it("finds text after a rerender", async () => {
    const { rerender, queryByText, getByText } = await mount(createElement("text", null, "before"));
    expect(queryByText("after")).toBeNull();
    await rerender(createElement("text", null, "after"));
    expect(getByText("after")).toBeDefined();
    expect(queryByText("before")).toBeNull();
  });

  it("applies a resize to the rendered frame", async () => {
    const { user, frame } = await mount(createElement("text", null, "alpha beta gamma delta"), {
      columns: 40,
      rows: 6,
    });
    expect(frame()).toBe("alpha beta gamma delta");
    await user.resize(12, 6);
    expect(frame()).toBe("alpha beta g");
    await user.resize(40, 6);
    expect(frame()).toBe("alpha beta gamma delta");
  });

  it("presses a Button from the component set and reports no legacy usage", async () => {
    const pressed: string[] = [];
    const { user, getByText, legacyUsage } = await mount(
      <Button onPress={() => void pressed.push("save")}>Save it</Button>,
    );
    await user.press(getByText("Save it", { exact: false }));
    expect(pressed).toEqual(["save"]);
    expect(legacyUsage().bridgeMounts).toBe(0);
    expect(legacyUsage().byComponent).toEqual({});
  });
});
