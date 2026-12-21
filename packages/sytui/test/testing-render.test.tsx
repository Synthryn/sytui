/** @jsxImportSource @synthryn/sytui */
import { Component, createElement, useState, type ReactElement, type ReactNode } from "react";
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

class Boundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  override state = { failed: false };

  override render(): ReactNode {
    return this.state.failed ? createElement("text", null, "recovered") : this.props.children;
  }
}

function Broken(): ReactElement {
  throw new Error("boom");
}

/** A cell-route edge glyph in its own colour run, as a rounded fill draws it. */
const edge = (glyph: string) => createElement("text", { className: "text-red-500" }, glyph);

describe("@synthryn/sytui/testing render", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("presses a button found by role and name, and by keyboard Enter", async () => {
    const { user, getByRole, getByText, frame } = await mount(createElement(Counter));
    expect(frame()).toContain("count 0");
    await user.press(getByRole("button", { name: "Increment" }));
    getByText("count 1");
    await user.keyboard("{Tab}{Enter}");
    expect(frame()).toContain("count 2");
  });

  it("renders an error boundary's fallback and keeps its siblings", async () => {
    const { frame } = await mount(
      createElement(
        "view",
        null,
        createElement(Boundary, null, createElement(Broken)),
        createElement("text", null, "sibling"),
      ),
    );
    expect(frame()).toContain("recovered");
    expect(frame()).toContain("sibling");
  });

  it("fails the application when no boundary catches a render error", async () => {
    await expect(render(createElement(Broken))).rejects.toThrow("boom");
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

  it("presses with the requested pointer button", async () => {
    const buttons: string[] = [];
    const { user, getByText } = await mount(
      createElement(
        "view",
        { onPointerDown: (event: { button: string }) => buttons.push(event.button) },
        createElement("text", null, "Target"),
      ),
    );
    const target = getByText("Target");
    await user.pointer({ target });
    await user.pointer({ target, button: "secondary" });
    await user.pointer({ target, button: "middle" });
    expect(buttons).toEqual(["primary", "secondary", "middle"]);
  });

  it("types into a controlled input", async () => {
    const { user, getByText } = await mount(createElement(Field));
    await user.keyboard("{Tab}");
    await user.type("hi");
    expect(getByText("echo:hi")).toMatchObject({ text: "echo:hi" });
  });

  it("types into a target it presses first", async () => {
    const { user, getByText } = await mount(createElement(Field));
    await user.type(getByText("type"), "hi");
    expect(getByText("echo:hi")).toMatchObject({ text: "echo:hi" });
  });

  it("rejects a call that is neither (text) nor (target, text)", async () => {
    const { user, getByText } = await mount(createElement(Field));
    const untrustedType = async (...args: readonly unknown[]): Promise<void> => {
      await Reflect.apply(user.type, user, args);
    };
    await expect(untrustedType(1, "hi")).rejects.toThrow(
      "user.type: expected (text) or (target, text)",
    );
    await expect(untrustedType(getByText("type"))).rejects.toThrow(TypeError);
    getByText("echo:");
  });

  it("finds text after a rerender", async () => {
    const { rerender, queryByText, getByText } = await mount(createElement("text", null, "before"));
    expect(queryByText("after")).toBeNull();
    await rerender(createElement("text", null, "after"));
    getByText("after");
    expect(queryByText("before")).toBeNull();
  });

  it("applies a resize to the rendered frame", async () => {
    const { user, frame } = await mount(createElement("text", null, "alpha beta gamma delta"), {
      columns: 40,
      rows: 6,
    });
    expect(frame()).toBe("alpha beta gamma delta");
    await user.resize(12, 6);
    expect(frame()).toBe("alpha beta\ngamma delta");
    await user.resize(40, 6);
    expect(frame()).toBe("alpha beta gamma delta");
  });

  it("presses a Button from the component set", async () => {
    const pressed: string[] = [];
    const { user, getByText } = await mount(
      <Button onPress={() => void pressed.push("save")}>Save it</Button>,
    );
    await user.press(getByText("Save it", { exact: false }));
    expect(pressed).toEqual(["save"]);
  });
  it("finds a label by its exact text when a border line touches it", async () => {
    const { getByText, frame } = await mount(
      createElement(
        "view",
        { className: "border border-white w-fit" },
        createElement("text", null, "Save"),
      ),
    );
    // The frame draws the box; the phrase is the label alone.
    expect(frame()).toContain("│Save│");
    getByText("Save");
  });
  it("finds a label by its exact text between cell-route edges", async () => {
    const { getByText, frame } = await mount(
      createElement(
        "view",
        { className: "flex flex-col w-fit" },
        createElement(
          "view",
          { className: "flex flex-row" },
          edge("▐"),
          createElement("text", null, "Save"),
          edge("▌"),
        ),
        createElement(
          "view",
          { className: "flex flex-row" },
          edge("\u{E0B6}"),
          createElement("text", null, "Open"),
          edge("\u{E0B4}"),
        ),
        createElement("view", { className: "flex flex-row" }, edge("▀▀▀▀▀▀")),
        createElement(
          "view",
          { className: "flex flex-row" },
          createElement("text", null, "Close"),
          edge(" ▄▄▄▄"),
        ),
      ),
    );
    expect(frame()).toContain("▐Save▌");
    getByText("Save");
    getByText("Open");
    getByText("Close");
  });
});
