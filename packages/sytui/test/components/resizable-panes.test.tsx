import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizableHandleProps,
  type ResizablePanelGroupProps,
  type ResizablePanelProps,
} from "../../src/components/resizable-panes/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const panes = (
  group: ResizablePanelGroupProps = {},
  first: ResizablePanelProps = {},
  handle: ResizableHandleProps = {},
): ReactElement =>
  h(
    "view",
    { className: "w-full h-[128px]" },
    h(
      ResizablePanelGroup,
      group,
      h(ResizablePanel, first, "left"),
      h(ResizableHandle, handle),
      h(ResizablePanel, null, "right"),
    ),
  );

const separator = (view: Mounted) => {
  const node = view.accessibility().nodes.find((entry) => entry.role === "separator");
  if (node === undefined) throw new Error("no separator published");
  return node;
};

/** Where the second panel's text starts: one past the handle's column. */
const rightColumn = (view: Mounted): number =>
  view
    .frame()
    .split("\n")
    .find((line) => line.includes("right"))
    ?.indexOf("right") ?? -1;

/** 40 cells for the two panels and one for the handle. */
const open = (...parts: Parameters<typeof panes>) =>
  mount(panes(...parts), { columns: 41, rows: 10 });

describe("ResizablePanelGroup", () => {
  afterEach(unmountAll);

  it("lays the panels out by their default sizes and publishes the handle", async () => {
    const view = await open({}, { defaultSize: 25 });
    expect(rightColumn(view)).toBe(11);
    expect(separator(view)).toMatchObject({
      name: "Resize panels",
      value: "25",
      state: { orientation: "vertical" },
    });
    expect(view.frame()).toContain("│");
  });

  it("moves the handle with the arrow keys, Home and End, within both panels' limits", async () => {
    const seen: number[][] = [];
    const view = await open(
      { onLayout: (sizes) => seen.push(sizes) },
      { minSize: 20, maxSize: 70 },
    );
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(separator(view).value).toBe("60");
    expect(rightColumn(view)).toBe(25);
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(separator(view).value).toBe("70");
    await view.user.keyboard("{Home}");
    expect(separator(view).value).toBe("20");
    await view.user.keyboard("{End}");
    expect(separator(view).value).toBe("70");
    expect(seen).toEqual([
      [60, 40],
      [70, 30],
      [20, 80],
      [70, 30],
    ]);
  });

  it("follows a pointer drag and stops at the limit", async () => {
    const view = await open({}, { maxSize: 75 });
    await view.user.pointer({ column: 20, row: 3, action: "down" });
    await view.user.pointer({ column: 10, row: 5, action: "move" });
    expect(separator(view).value).toBe("25");
    expect(rightColumn(view)).toBe(11);
    await view.user.pointer({ column: 39, row: 5, action: "up" });
    expect(separator(view).value).toBe("75");
    // Released: further motion moves nothing.
    await view.user.pointer({ column: 5, row: 5, action: "move" });
    expect(separator(view).value).toBe("75");
  });

  it("resizes a vertical group with the up and down keys", async () => {
    const view = await open({ orientation: "vertical" });
    expect(separator(view).state.orientation).toBe("horizontal");
    await view.user.keyboard("{Tab}{ArrowDown}");
    expect(separator(view).value).toBe("60");
    await view.user.keyboard("{ArrowUp}{ArrowUp}");
    expect(separator(view).value).toBe("40");
  });

  it("ignores keys and drags on a disabled handle", async () => {
    const view = await open({}, {}, { isDisabled: true });
    await view.user.keyboard("{Tab}{ArrowRight}");
    await view.user.pointer({ column: 20, row: 3, action: "down" });
    await view.user.pointer({ column: 5, row: 3, action: "up" });
    expect(separator(view).value).toBe("50");
  });
});
