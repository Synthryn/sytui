import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chip } from "../../src/components/chip/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { find } from "./centering-support.ts";
import { mount, unmountAll, withoutCaps } from "./support.ts";

describe("Chip", () => {
  afterEach(unmountAll);

  it.each([false, true])("centres its label in a wider chip (pixel route: %s)", async (pixel) => {
    const view = await mount(
      h(
        PixelRouteContext.Provider,
        { value: pixel },
        h("div", { className: "flex flex-col" }, h(Chip, { className: "w-[21ch]" }, "abc")),
      ),
      { columns: 30, rows: 4 },
    );
    expect(find(view, "abc")).toEqual({ row: 0, column: 9 });
  });

  it("presses its label and removes by its own button", async () => {
    const onPress = vi.fn<() => void>();
    const onRemove = vi.fn<() => void>();
    const view = await mount(h(Chip, { onPress, onRemove }, "draft"), { columns: 30, rows: 4 });
    await view.user.press(view.getByRole("button", { name: "draft" }));
    expect([onPress.mock.calls.length, onRemove.mock.calls.length]).toEqual([1, 0]);
    await view.user.press(view.getByRole("button", { name: "Remove draft" }));
    expect([onPress.mock.calls.length, onRemove.mock.calls.length]).toEqual([1, 1]);
  });

  it("is not pressable without handlers, and a disabled one ignores presses", async () => {
    const onRemove = vi.fn<() => void>();
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h(Chip, null, "plain"),
        h(Chip, { onRemove, isDisabled: true }, "locked"),
      ),
      { columns: 30, rows: 4 },
    );
    expect(view.queryByRole("button", { name: "plain" })).toBeNull();
    await view.user.press(view.getByRole("button", { name: "Remove locked" }));
    expect(onRemove).not.toHaveBeenCalled();
  });

  it.each([
    ["label", "{Tab}", (frame: string) => frame.indexOf("label")],
    // The remove button is the last glyph inside the rounded end.
    ["Remove label", "{Tab}{Tab}", (frame: string) => withoutCaps(frame).trimEnd().length - 1],
  ])("keeps the focus fill on %s under the pointer", async (name, keys, columnOf) => {
    const view = await mount(h(Chip, { onPress: () => {}, onRemove: () => {} }, "label"), {
      columns: 30,
      rows: 4,
      painted: true,
    });
    // The first Tab shows the focus on the label.
    await view.user.keyboard(keys);
    const column = columnOf(view.frame().split("\n", 1).join(""));
    const focused = view.cellAt(0, column).background;
    await view.user.hover(view.getByRole("button", { name }));
    expect(view.cellAt(0, column).background).toEqual(focused);
  });

  it("keeps its data attributes and aria-label, and hands out its ref", async () => {
    const handles: unknown[] = [];
    const attributes: object = { "data-testid": "mark", "aria-label": "Draft mark" };
    const view = await mount(
      h(Chip, { ...attributes, ref: (handle: unknown) => void handles.push(handle) }, "draft"),
      { columns: 30, rows: 6 },
    );
    expect(view.getAllByTestId("mark")).toHaveLength(1);
    expect(handles.length).toBeGreaterThan(0);
  });
});
