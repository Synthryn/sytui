import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chip } from "../../src/components/chip/index.ts";
import { PixelRouteContext } from "../../src/components/shared/route.ts";
import { find } from "./centering-support.ts";
import { mount, unmountAll } from "./support.ts";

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
});
