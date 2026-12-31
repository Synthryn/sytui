import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizableHandleProps,
  type ResizablePanelGroupProps,
  type ResizablePanelProps,
} from "../../src/components/resizable-panes/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { find } from "./centering-support.ts";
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

const failing: () => unknown = async () => Promise.reject(new Error("no"));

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

  it("shows the sizes the app holds and only proposes a change", async () => {
    const seen: number[][] = [];
    const group = { sizes: [25, 75], onLayout: (sizes: number[]) => seen.push(sizes) };
    const view = await open(group);
    expect(rightColumn(view)).toBe(11);
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(seen).toEqual([[35, 65]]);
    expect(separator(view).value).toBe("25");
    await view.rerender(panes({ ...group, sizes: [50, 50] }));
    expect(rightColumn(view)).toBe(21);
  });

  it("folds a collapsible panel with the keys and unfolds it to what it had", async () => {
    const view = await open({}, { collapsible: true, minSize: 30, defaultSize: 40 });
    await view.user.keyboard("{Tab}{ArrowLeft}");
    expect(separator(view).value).toBe("30");
    await view.user.keyboard("{ArrowLeft}");
    expect(separator(view).value).toBe("0");
    expect(rightColumn(view)).toBe(1);
    await view.user.keyboard("{ArrowRight}");
    expect(separator(view).value).toBe("30");
    await view.user.keyboard("{Enter}");
    expect(separator(view).value).toBe("0");
    await view.user.keyboard("{Enter}");
    expect(separator(view).value).toBe("30");
  });

  it("folds a collapsible panel when the handle is dragged past half its minimum", async () => {
    const view = await open({}, { collapsible: true, minSize: 30, defaultSize: 40 });
    await view.user.pointer({ column: 16, row: 3, action: "down" });
    // 20% is more than half of the minimum: the panel holds at 30%.
    await view.user.pointer({ column: 8, row: 3, action: "move" });
    expect(separator(view).value).toBe("30");
    await view.user.pointer({ column: 2, row: 3, action: "move" });
    expect(separator(view).value).toBe("0");
    expect(rightColumn(view)).toBe(1);
    await view.user.pointer({ column: 14, row: 3, action: "move" });
    expect(separator(view).value).toBe("35");
    await view.user.pointer({ column: 14, row: 3, action: "up" });
  });

  it("goes back to the default sizes on a double click of the handle", async () => {
    const view = await open({}, { defaultSize: 25 });
    await view.user.keyboard("{Tab}{ArrowRight}{ArrowRight}");
    expect(separator(view).value).toBe("45");
    const handle = view.getByRole("separator");
    await view.user.dblClick(handle);
    expect(separator(view).value).toBe("25");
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

  it("lays the panels out from the right in a right-to-left locale", async () => {
    const view = await mount(h(I18nProvider, { locale: "he-IL" }, panes()), {
      columns: 41,
      rows: 10,
    });
    expect(find(view, "right").column).toBeLessThan(find(view, "left").column);
  });

  it("holds the initial sizes to the panels' limits", async () => {
    const view = await open({}, { defaultSize: 80, maxSize: 50 });
    expect(separator(view).value).toBe("50");
    expect(rightColumn(view)).toBe(21);
  });

  it("reports an onLayout that rejects", async () => {
    const errors: unknown[] = [];
    const view = await mount(panes({ onLayout: failing }), {
      columns: 41,
      rows: 10,
      onError: (error) => errors.push(error),
    });
    await view.user.keyboard("{Tab}{ArrowRight}");
    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });

  it("draws the handle in ASCII and names it in the locale's language", async () => {
    const view = await mount(
      h(I18nProvider, { locale: "de-DE" }, panes({}, {}, { withHandle: true })),
      { columns: 41, rows: 10, styleEnvironment: { ascii: true } },
    );
    expect(view.frame()).not.toContain("┃");
    expect(separator(view).name).toBe("Bereiche anpassen");
  });
});
