import { createElement as h, type ReactElement } from "react";
import type { QueuedToast } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Text } from "../../src/components/text/index.ts";
import toastDoc from "../../../../showcase/src/docs/toast/toast.doc.tsx";
import toastRegionDoc from "../../../../showcase/src/docs/toast/toast-region.doc.tsx";
import {
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  type ToastPlacement,
} from "../../src/components/toast/index.ts";
import { noteSuspension } from "../../src/runtime/suspension.ts";
import { publicInstanceOf, type DirectInstance, type DirectRect } from "../../src/react/index.ts";
import { focusedText } from "./list-support.ts";
import { mountedInstances } from "./media-support.ts";
import { FROZEN_CLOCK, mount, unmountAll, type Mounted } from "./support.ts";

interface Content {
  title: string;
  description?: string;
}

const SIZE = { columns: 40, rows: 12 };

function Item({ toast }: { toast: QueuedToast<Content> }): ReactElement {
  const { description, title } = toast.content;
  return h(
    Toast<Content>,
    { toast },
    h(
      ToastContent,
      null,
      h(Text, { slot: "title" }, title),
      description === undefined ? null : h(Text, { slot: "description" }, description),
    ),
    h(Button, { slot: "close" }, "x"),
  );
}

function app(queue: ToastQueue<Content>) {
  return h(
    "view",
    { className: "w-full h-full flex-col" },
    h("text", null, "page"),
    h(ToastRegion<Content>, { queue, children: Item }),
  );
}

function rectOf(instance: DirectInstance | undefined): DirectRect {
  const rect = instance === undefined ? null : publicInstanceOf(instance).getRect();
  if (rect === null) throw new Error("element has no placement");
  return rect;
}

async function tick(view: Mounted, queue: ToastQueue<Content>, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // A fresh element: the same one would let React skip the render the queue change asked for.
  await view.rerender(app(queue));
}

async function placedAt(placement: ToastPlacement): Promise<{ row: number; column: number }> {
  const queue = new ToastQueue<Content>();
  const region = (): ReactElement => h(ToastRegion<Content>, { queue, placement, children: Item });
  const view = await mount(region(), SIZE);
  queue.add({ title: "Saved" });
  await view.rerender(region());
  const { row, column } = view.getByText("Saved", { exact: false });
  await unmountAll();
  return { row: Number(row), column: Number(column) };
}

describe("Toast", () => {
  afterEach(async () => {
    // Unmount on the real clock: the host's shutdown waits on timers.
    vi.useRealTimers();
    await unmountAll();
  });

  it("renders nothing until a toast is queued, then pins it bottom-right", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    expect(view.accessibility().nodes.some((entry) => entry.role === "region")).toBe(false);
    queue.add({ title: "Saved" });
    await view.rerender(app(queue));
    const toast = view.getByText("Saved", { exact: false });
    expect(toast.row).toBeGreaterThan(SIZE.rows - 5);
    expect(view.getByText("x").column).toBeGreaterThan(SIZE.columns - 8);
    const nodes = view.accessibility().nodes;
    expect(nodes.find((entry) => entry.role === "region")?.name).toBe("Notifications");
    const alert = nodes.find((entry) => entry.role === "alert");
    expect(alert?.name).toBe("Saved");
  });

  it("places the stack at the start, centre or end of the top or bottom edge", async () => {
    const top = [
      await placedAt("top start"),
      await placedAt("top center"),
      await placedAt("top end"),
    ] as const;
    const bottom = [
      await placedAt("bottom start"),
      await placedAt("bottom center"),
      await placedAt("bottom end"),
    ] as const;
    for (const place of top) expect(place.row).toBeLessThan(4);
    for (const place of bottom) expect(place.row).toBeGreaterThan(SIZE.rows - 5);
    for (const [start, centre, end] of [top, bottom] as const) {
      expect(start.column).toBeLessThan(centre.column);
      expect(centre.column).toBeLessThan(end.column);
    }
  });

  it("leaves the page beside a centred stack pressable", async () => {
    const queue = new ToastQueue<Content>();
    const pressed: string[] = [];
    const page = (): ReactElement =>
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h(
          "view",
          { className: "flex flex-row" },
          h(Button, { onPress: () => pressed.push("page") }, "go"),
        ),
        h(ToastRegion<Content>, { queue, placement: "top center", children: Item }),
      );
    const view = await mount(page(), SIZE);
    const { row, column } = view.getByText("go");
    queue.add({ title: "Saved" });
    await view.rerender(page());
    await view.user.pointer({ column: Number(column), row: Number(row) });
    expect(pressed).toEqual(["page"]);
  });

  it("describes the toast by its description", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    queue.add({ title: "Saved", description: "All changes" });
    await view.rerender(app(queue));
    expect(view.accessibility().nodes.find((entry) => entry.role === "alert")?.description).toBe(
      "All changes",
    );
  });

  it("closes after its timeout", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    queue.add({ title: "Saved" }, { timeout: 1000 });
    await view.rerender(app(queue));
    await tick(view, queue, 800);
    view.getByText("Saved", { exact: false });
    await tick(view, queue, 400);
    expect(view.queryByText("Saved", { exact: false })).toBeNull();
  });

  it("does not count time spent suspended", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    queue.add({ title: "Saved" }, { timeout: 1000 });
    await view.rerender(app(queue));
    await tick(view, queue, 400);
    noteSuspension(true);
    await tick(view, queue, 5000);
    noteSuspension(false);
    await view.rerender(app(queue));
    await tick(view, queue, 400);
    view.getByText("Saved", { exact: false });
    await tick(view, queue, 400);
    expect(view.queryByText("Saved", { exact: false })).toBeNull();
  });

  it("pauses the timeout while the pointer is over the region", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    queue.add({ title: "Saved" }, { timeout: 1000 });
    await view.rerender(app(queue));
    await view.user.hover(view.getByText("Saved", { exact: false }));
    await tick(view, queue, 5000);
    view.getByText("Saved", { exact: false });
    await view.user.pointer({ column: 0, row: 0, action: "move" });
    await tick(view, queue, 1100);
    expect(view.queryByText("Saved", { exact: false })).toBeNull();
  });

  it("closes through the close slot button and calls onClose", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    const closed: string[] = [];
    queue.add({ title: "Saved" }, { onClose: () => closed.push("saved") });
    await view.rerender(app(queue));
    await view.user.keyboard("{Tab}{Enter}");
    await view.rerender(app(queue));
    expect(view.queryByText("Saved", { exact: false })).toBeNull();
    expect(closed).toEqual(["saved"]);
  });

  it("shows at most maxVisibleToasts, newest first, and brings the older one back when it closes", async () => {
    const queue = new ToastQueue<Content>({ maxVisibleToasts: 1 });
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    queue.add({ title: "First" });
    const second = queue.add({ title: "Second" });
    await view.rerender(app(queue));
    expect(view.queryByText("First", { exact: false })).toBeNull();
    view.getByText("Second", { exact: false });
    queue.close(second);
    await tick(view, queue, 0);
    view.getByText("First", { exact: false });
  });

  it("draws only the toasts the window has rows for, and counts the rest on screen", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), { columns: 40, rows: 20 });
    for (const title of ["one", "two", "three", "four", "five"]) {
      queue.add({ title, description: "d" });
    }
    await view.rerender(app(queue));
    await view.rerender(app(queue));
    expect(view.frame()).toContain("five");
    expect(view.frame()).toMatch(/\+3 more/u);
    expect(view.frame()).not.toContain("three");
  });

  it("moves focus into the region on F6 and back out on the next F6", async () => {
    const queue = new ToastQueue<Content>();
    const page = (): ReactElement =>
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h(Button, null, "Main"),
        h(ToastRegion<Content>, { queue, children: Item }),
      );
    const view = await mount(page(), SIZE);
    await view.user.keyboard("{Tab}");
    expect(focusedText()).toBe("Main");
    queue.add({ title: "Saved" });
    await view.rerender(page());
    await view.user.keyboard("{F6}");
    expect(focusedText()).toBe("x");
    await view.user.keyboard("{F6}");
    expect(focusedText()).toBe("Main");
  });

  it("keeps the demo's trigger button content-sized, with no fill left at the toast's edge", async () => {
    // The showcase's Stage: a centred column as wide as its widest content, at least 40 cells.
    const stage = h(
      "view",
      { className: "flex flex-col items-center py-1" },
      h("view", { className: "flex flex-col min-w-[40ch] max-w-full" }, h(toastDoc.Demo)),
    );
    const view = await mount(stage, { columns: 80, rows: 12, painted: true });
    await view.rerender(stage);
    const row = view
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("Save"));
    const fill = view.cell("Save").background;
    const marks = Array.from({ length: 80 }, (_, column) =>
      String(Number(view.cellAt(row, column).background === fill)),
    ).join("");
    // One contiguous run: a stretched button peeks out again past the toast.
    expect(marks).toMatch(/^0*1+0*$/);
  });

  it.each([
    ["Toast", toastDoc.Demo],
    ["ToastRegion", toastRegionDoc.Demo],
  ])(
    "keeps the %s demo's stacked toasts inside the demo box, each close button padded off its border",
    async (_name, Demo) => {
      const stage = h(
        "view",
        { className: "flex flex-col items-center py-1" },
        h(Text, null, "description above the demo"),
        h("view", { className: "flex flex-col min-w-[40ch] max-w-full" }, h(Demo)),
      );
      const view = await mount(stage, { columns: 80, rows: 30 });
      await view.rerender(stage);
      const save = view.getByText("Save");
      for (let press = 0; press < 3; press += 1) {
        await view.user.pointer({ column: Number(save.column), row: Number(save.row) });
        await view.rerender(stage);
      }
      const instances = mountedInstances();
      const demo = rectOf(
        instances.find((entry) => String(entry.props.className).includes("min-w-[48ch]")),
      );
      const alerts = instances.filter((entry) => entry.props.role === "alert");
      expect(alerts.length).toBeGreaterThan(1);
      for (const alert of alerts) {
        const toast = rectOf(alert);
        expect(toast.row).toBeGreaterThanOrEqual(demo.row);
        expect(toast.row + toast.height).toBeLessThanOrEqual(demo.row + demo.height);
        const close = rectOf(alert.children.find((entry) => entry.props.role === "button"));
        expect(close.column).toBeGreaterThan(toast.column);
        expect(close.column + close.width).toBeLessThan(toast.column + toast.width);
        expect(close.row).toBeGreaterThanOrEqual(toast.row);
        expect(close.row + close.height).toBeLessThanOrEqual(toast.row + toast.height);
      }
    },
  );
});

describe("Toast queue", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  it("closes every toast added in the same tick with the same timeout", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    queue.add({ title: "First" }, { timeout: 5000 });
    queue.add({ title: "Second" }, { timeout: 5000 });
    await tick(view, queue, 0);
    await tick(view, queue, 6000);
    expect(queue.visibleToasts).toHaveLength(0);
  });

  it("hands focus to the next toast when the focused one is closed", async () => {
    const queue = new ToastQueue<Content>();
    const pressed = vi.fn<() => void>();
    const page = h(
      "view",
      { className: "w-full h-full flex-col" },
      h(Button, { onPress: pressed }, "Approve"),
      h(ToastRegion<Content>, { queue, children: Item }),
    );
    const view = await mount(page, SIZE);
    queue.add({ title: "First" });
    queue.add({ title: "Second" });
    await view.rerender(page);
    await view.user.keyboard("{F6}");
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{Enter}");
    expect(queue.visibleToasts).toHaveLength(0);
    expect(pressed).not.toHaveBeenCalled();
  });
});

const withField = (queue: ToastQueue<Content>): ReactElement =>
  h(
    "view",
    { className: "w-full h-full flex-col" },
    h(Button, null, "Page"),
    h("input", { "aria-label": "draft" }),
    h(ToastRegion<Content>, { queue, children: Item }),
  );

describe("Toast focus", () => {
  afterEach(unmountAll);

  it("stays on its toast when another arrives", async () => {
    const queue = new ToastQueue<Content>();
    const closed: string[] = [];
    const view = await mount(withField(queue), SIZE);
    queue.add({ title: "first" }, { onClose: () => closed.push("first") });
    await view.rerender(withField(queue));
    await view.user.keyboard("{F6}");
    queue.add({ title: "second" }, { onClose: () => closed.push("second") });
    await view.rerender(withField(queue));
    await view.user.keyboard("{Enter}");
    expect(closed).toEqual(["first"]);
  });

  const ways = {
    "a press": (view: Mounted) => view.user.press(view.getByRole("button", { name: "x" })),
    Tab: (view: Mounted) => view.user.keyboard("{Tab}{Enter}"),
  };

  it.each(Object.entries(ways))("goes back to where %s took it from", async (_way, close) => {
    const queue = new ToastQueue<Content>();
    const view = await mount(withField(queue), SIZE);
    await view.user.keyboard("{Tab}{Tab}");
    queue.add({ title: "only" });
    await view.rerender(withField(queue));
    await close(view);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.focused()?.name).toBe("draft");
  });
});
