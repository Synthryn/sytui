import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, ButtonContext, type ButtonProps } from "../../src/components/button/index.ts";
import { Provider, provide } from "../../src/components/shared/index.ts";
import doc from "../../../../showcase/src/docs/button/button.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import * as rootContext from "../../src/react/root-context.ts";
import { boxOf } from "./layout-support.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll } from "./support.ts";

/** The default classes a `Button` of `variant` is drawn with. */
const buttonClasses = async (variant: "primary" | "secondary"): Promise<string> => {
  const seen: (string | undefined)[] = [];
  const className = (values: { defaultClassName: string | undefined }): string => {
    seen.push(values.defaultClassName);
    return "";
  };
  const view = await mount(h(Button, { variant, className }, "Save"));
  await view.unmount();
  return String(seen.at(-1));
};

const stop = (id: string): ReactElement =>
  h("view", { key: id, id, focusable: true }, h("text", null, id));

const pressText = ({ isPressed }: { isPressed: boolean }) =>
  h("text", null, isPressed ? "down" : "up");

const ringText = ({ isFocused, isFocusVisible }: { isFocused: boolean; isFocusVisible: boolean }) =>
  h("text", null, `${isFocused ? "focused" : "idle"}${isFocusVisible ? "-visible" : ""}`);

function Saving({ log }: { log: string[] }): ReactElement {
  const [pending, setPending] = useState(false);
  return h(Button, {
    isPending: pending,
    onPress: () => {
      log.push("press");
      setPending(true);
    },
    children: ({ isPending }) => h("text", null, isPending ? "Saving" : "Save"),
  });
}

describe("Button", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await unmountAll();
  });
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/button/button.doc.tsx", import.meta.url)
      .pathname,
    element: h(Button, null, "Save"),
    text: "Save",
    token: "primary",
    property: "background",
    long: h(Button, null, "x".repeat(1000)),
  });

  it("does not part a label where a child draws nothing", async () => {
    const view = await mount(h(Button, null, "Save ", false, "all ", null, "now"));
    expect(view.frame()).toContain("Save all now");
  });

  it("keeps a gap between a filled button and its focus ring where the ring is pixels", async () => {
    expect(await buttonClasses("primary")).not.toContain("ring-offset");
    vi.spyOn(rootContext, "useDrawing").mockReturnValue("pixels");
    expect(await buttonClasses("primary")).toContain(
      "data-[focus-visible]:ring-offset-2 data-[focus-visible]:ring-offset-background",
    );
    expect(await buttonClasses("secondary")).not.toContain("ring-offset");
  });

  it("presses with Enter and Space and publishes a named button", async () => {
    const presses: string[] = [];
    const view = await mount(
      h(Button, { onPress: (event) => presses.push(event.pointerType) }, "Save"),
    );
    view.getByRole("button", { name: "Save" });
    await view.user.keyboard("{Enter} ");
    expect(presses).toEqual(["keyboard", "keyboard"]);
  });

  it("names a button from its visible label and leaves aria-hidden subtrees out of the tree", async () => {
    const view = await mount(
      h(
        Button,
        null,
        h("text", { "aria-hidden": true }, "[ "),
        h("text", null, "Save"),
        h("view", { "aria-hidden": "true" }, h("view", { role: "img", "aria-label": "Icon" })),
      ),
    );
    const nodes = view.accessibility().nodes;
    expect(nodes.filter((node) => node.role === "button").map((node) => node.name)).toEqual([
      "Save",
    ]);
    expect(nodes.some((node) => node.name === "Icon")).toBe(false);
  });

  it("presses with a click, and not when released away from it", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, {
          onPress: () => log.push("press"),
          onPressStart: () => log.push("start"),
          onPressEnd: () => log.push("end"),
          onPressChange: (pressed) => log.push(`change:${String(pressed)}`),
          children: pressText,
        }),
        h("text", null, "away"),
      ),
    );
    await view.user.press(view.getByText("up"));
    expect(log).toEqual(["start", "change:true", "end", "change:false", "press"]);
    log.length = 0;
    await view.user.pointer({ target: view.getByText("up"), action: "down" });
    view.getByText("down");
    await view.user.pointer({ target: view.getByText("away"), action: "up" });
    expect(log).toEqual(["start", "change:true", "end", "change:false"]);
    view.getByText("up");
  });

  it("reports hover to className and the callbacks", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, {
          onHoverChange: (hovering) => log.push(String(hovering)),
          className: (values) => (log.push(`class:${values.isHovered}`), "bg-muted"),
          children: "Save",
        }),
        h("text", null, "away"),
      ),
    );
    await view.user.hover(view.getByText("Save"));
    expect(log).toContain("class:true");
    await view.user.hover(view.getByText("away"));
    expect(log.at(-1)).toBe("class:false");
    expect(log).toContain("true");
    expect(log).toContain("false");
  });

  it("shows the focus ring for keyboard focus and not after a mouse press", async () => {
    const view = await mount(
      h("view", { className: "flex-col" }, stop("lead"), h(Button, { children: ringText })),
    );
    expect(getFocused()?.id).toBe("lead");
    await view.user.keyboard("{Tab}{Tab}");
    view.getByText("focused-visible");
    await view.user.keyboard("{Tab}");
    view.getByText("idle");
    await view.user.press(view.getByText("idle"));
    view.getByText("focused");
    expect(view.queryByText("focused-visible")).toBeNull();
  });

  it("is three rows tall by default and one row at the small size", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Button, null, "Large"),
        h("text", null, "between"),
        h(Button, { size: "small" }, "Small"),
        h("text", null, "after"),
      ),
    );
    // A row of padding above and below the large label; the small button is its label's row.
    expect(view.getByText("Large").row).toBe(1);
    expect(view.getByText("between").row).toBe(3);
    expect(view.getByText("Small").row).toBe(4);
    expect(view.getByText("after").row).toBe(5);
  });

  it("publishes disabled for disabled and pending buttons", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, null, "Save"),
        h(Button, { isDisabled: true }, "Off"),
        h(Button, { isPending: true }, "Busy"),
      ),
    );
    const states = view.accessibility().nodes;
    expect(states.find((node) => node.name === "Off")?.state).toMatchObject({ disabled: true });
    expect(states.find((node) => node.name?.includes("Busy"))?.state).toMatchObject({
      disabled: true,
    });
    expect(states.find((node) => node.name === "Save")?.state).toMatchObject({ disabled: false });
  });

  it("publishes aria-expanded, aria-haspopup and a combobox role for a trigger", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, { "aria-expanded": true, "aria-haspopup": "menu" }, "Menu"),
        h(Button, { role: "combobox", "aria-expanded": false, "aria-haspopup": "listbox" }, "Pick"),
      ),
    );
    const nodes = view.accessibility().nodes;
    expect(nodes.find((node) => node.name === "Menu")).toMatchObject({
      role: "button",
      state: { expanded: true },
    });
    expect(nodes.find((node) => node.role === "combobox")).toMatchObject({
      // What a combobox shows is its value, not its name.
      name: "",
      value: "Pick",
      state: { expanded: false },
    });
  });

  it("disabled: no events, skipped by Tab, published disabled", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("lead"),
        h(
          Button,
          {
            isDisabled: true,
            onPress: () => log.push("press"),
            onHoverStart: () => log.push("hover"),
            onFocus: () => log.push("focus"),
            className: (values) => (log.push(`class:${values.isDisabled}`), "bg-muted"),
          },
          "Off",
        ),
        stop("tail"),
      ),
    );
    await view.user.hover(view.getByText("Off"));
    await view.user.press(view.getByText("Off"));
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(getFocused()?.id).toBe("tail");
    expect(log.filter((entry) => !entry.startsWith("class:"))).toEqual([]);
    expect(log.at(-1)).toBe("class:true");
    view.getByRole("button", { name: "Off" });
  });

  it("pending: stays focusable, ignores presses, reports isPending", async () => {
    const log: string[] = [];
    const view = await mount(h(Saving, { log }));
    await view.user.keyboard("{Enter}");
    view.getByText("Saving", { exact: false });
    await view.user.keyboard("{Enter}");
    await view.user.press(view.getByText("Saving", { exact: false }));
    expect(log).toEqual(["press"]);
    expect(getFocused()).not.toBeNull();
  });

  it("a small pending button shows its spinner before the label", async () => {
    const view = await mount(h(Button, { size: "small", isPending: true }, "Save"));
    expect(view.frame()).toMatch(/[\u2800-\u28ff]Save/u);
  });

  it("a pending button renders its spinner without a React warning", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const view = await mount(h(Button, { isPending: true }, "Saving"), {
        styleEnvironment: { noColor: true },
      });
      view.getByText("Saving", { exact: false });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("className, style and children replace the defaults and receive the render props", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(Button, {
        className: (values) => (seen.push(values.defaultClassName), "bg-muted"),
        style: (values) => (seen.push(values.isDisabled), {}),
        children: (values) =>
          h("text", null, `has-default:${String(values.defaultChildren === undefined)}`),
      }),
    );
    view.getByText("has-default:true");
    expect(seen[0]).toContain("bg-primary");
    expect(seen).toContain(false);
  });

  it("reads props from ButtonContext by slot", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        Provider,
        {
          values: [
            provide(ButtonContext, {
              slots: { close: { onPress: () => log.push("close"), "aria-label": "Close" } },
            }),
          ],
        },
        h(Button, { slot: "close" }, "x"),
      ),
    );
    await view.user.keyboard("{Enter}");
    expect(log).toEqual(["close"]);
    view.getByRole("button", { name: "Close" });
  });

  it("survives 200 rapid presses", async () => {
    let presses = 0;
    const view = await mount(h(Button, { onPress: () => (presses += 1) }, "Go"));
    for (let count = 0; count < 200; count += 1) await view.user.keyboard("{Enter}");
    expect(presses).toBe(200);
  });
});

describe("Button without configuration", () => {
  afterEach(unmountAll);

  it("is coloured by the default theme and accepted under strictUtilities", async () => {
    const view = await mount(h(Button, null, "Go"), { painted: true, strictUtilities: true });
    const { background, foreground } = view.cell("Go");
    expect(background).not.toBeNull();
    expect(foreground).not.toBeNull();
    expect(background).not.toEqual(foreground);
  });
});

describe("Button without colour", () => {
  afterEach(unmountAll);

  it("draws its label in brackets", async () => {
    const view = await mount(h(Button, null, "Save"), { styleEnvironment: { noColor: true } });
    expect(view.frame()).toContain("[ Save ]");
  });

  it("draws no brackets with colour", async () => {
    const view = await mount(h(Button, null, "Save"));
    expect(view.frame()).toContain("Save");
    expect(view.frame()).not.toContain("[");
  });
});

describe("Button in a column", () => {
  afterEach(unmountAll);
  it("a quiet small button stands where the other small buttons do", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col w-full" },
        h(Button, { size: "small" }, "Filled"),
        h(Button, { size: "small", variant: "quiet" }, "Quiet"),
      ),
      { columns: 30, rows: 4, painted: true },
    );
    const at = (row: number, label: string): number =>
      Array.from({ length: 30 }, (_, column) => view.cellAt(row, column).text)
        .join("")
        .indexOf(label);
    expect(at(1, "Quiet")).toBe(at(0, "Filled"));
  });
});

const line = (text: string): ReactElement => h("div", null, text);

const SIZES = ["small", "default", "large", "icon"] as const;

const keepsDefaults: ButtonProps["className"] = ({ defaultClassName }) =>
  `${String(defaultClassName)} h-auto`;

/** The rows of a `Button` of `size` around `lines` lines of text. */
const rowsOf = async (
  size: (typeof SIZES)[number],
  renderer: "cell" | "kitty",
  lines: number,
  className: NonNullable<ButtonProps["className"]> = "",
): Promise<number> => {
  const words = Array.from({ length: lines }, (_, index) => line(index === 0 ? "A" : "B"));
  await mount(
    h(
      "div",
      { className: "flex flex-col items-start pt-4" },
      h(Button, { size, className }, h("div", { className: "flex flex-col" }, ...words)),
    ),
    { renderer, columns: 30, rows: 12 },
  );
  const { height } = boxOf("button");
  await unmountAll();
  return height;
};

/** Where a button stands around terminal text of the pixel route. */
const boxFor = async (label: string, className = "") => {
  await mount(
    h("div", { className: "flex flex-col items-start" }, h(Button, { className }, label)),
    { renderer: "kitty", columns: 30, rows: 12 },
  );
  const box = boxOf("button");
  await unmountAll();
  return box;
};

describe('Button with className="h-auto"', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await unmountAll();
  });

  it.each(["cell", "kitty"] as const)(
    "is as high as its size with one line (%s route)",
    async (renderer) => {
      for (const size of SIZES)
        expect(await rowsOf(size, renderer, 1, "h-auto"), size).toBe(
          await rowsOf(size, renderer, 1),
        );
    },
  );

  it.each([
    ["cell", { small: 2, default: 4, large: 4, icon: 4 }],
    ["kitty", { small: 2, default: 3, large: 4, icon: 3 }],
  ] as const)("grows with a second line (%s route)", async (renderer, rows) => {
    for (const size of SIZES)
      expect(await rowsOf(size, renderer, 2, "h-auto"), size).toBe(rows[size]);
  });

  it.each(["cell", "kitty"] as const)(
    "counts in a function that keeps the default classes, and not in one that drops them (%s route)",
    async (renderer) => {
      for (const size of SIZES)
        for (const lines of [1, 2])
          expect(
            await rowsOf(size, renderer, lines, keepsDefaults),
            `${size}, ${String(lines)}`,
          ).toBe(await rowsOf(size, renderer, lines, "h-auto"));
      expect(await rowsOf("large", renderer, 1, () => "h-auto")).toBe(1);
    },
  );

  it("stands where the plain button does around terminal text, and grows", async () => {
    vi.spyOn(rootContext, "useDrawing").mockReturnValue("mixed");
    expect(await boxFor("Go", "h-auto")).toEqual(await boxFor("Go"));
    expect(await boxFor("Go\nOn", "h-auto whitespace-pre")).toMatchObject({ row: 1, height: 3 });
  });
});
