import { createElement as h, type ReactElement } from "react";
import type { QueuedToast } from "react-stately";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Text } from "../../src/components/text/index.ts";
import toastDoc from "../../../../showcase/src/docs/toast/toast.doc.tsx";
import {
  Toast,
  ToastContent,
  ToastQueue,
  ToastRegion,
  type ToastPlacement,
} from "../../src/components/toast/index.ts";
import { focusedText } from "./list-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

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

async function tick(view: Mounted, queue: ToastQueue<Content>, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  // A fresh element: the same one would let React skip the render the queue change asked for.
  await view.rerender(app(queue));
}

// The clock also follows real time, so the harness's own waits resolve; steps keep a wide margin around each delay.
const FAKE: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout", "Date"],
  shouldAdvanceTime: true,
};

async function at(placement: ToastPlacement): Promise<{ row: number; column: number }> {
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
    // The toast reaches the right edge: its close button sits in the last few columns.
    expect(view.getByText("x").column).toBeGreaterThan(SIZE.columns - 8);
    const nodes = view.accessibility().nodes;
    expect(nodes.find((entry) => entry.role === "region")?.name).toBe("Notifications");
    const alert = nodes.find((entry) => entry.role === "alert");
    expect(alert?.name).toBe("Saved");
  });

  it("places the stack in the requested corner or centred, start and end ahead of each other", async () => {
    const top = [await at("top start"), await at("top center"), await at("top end")];
    const bottom = [await at("bottom start"), await at("bottom center"), await at("bottom end")];
    for (const place of top) expect(place.row).toBeLessThan(4);
    for (const place of bottom) expect(place.row).toBeGreaterThan(SIZE.rows - 5);
    for (const [start, centre, end] of [top, bottom] as const) {
      expect(start.column).toBeLessThan(centre.column);
      expect(centre.column).toBeLessThan(end.column);
    }
  });

  it("leaves the page beside a centred stack pressable beside it", async () => {
    const queue = new ToastQueue<Content>();
    const pressed: string[] = [];
    const page = (): ReactElement =>
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h(Button, { onPress: () => pressed.push("page") }, "go"),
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
    vi.useFakeTimers(FAKE);
    queue.add({ title: "Saved" }, { timeout: 1000 });
    await view.rerender(app(queue));
    await tick(view, queue, 800);
    expect(view.getByText("Saved", { exact: false })).toBeDefined();
    await tick(view, queue, 400);
    expect(view.queryByText("Saved", { exact: false })).toBeNull();
  });

  it("pauses the timeout while the pointer is over the region", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(app(queue), SIZE);
    vi.useFakeTimers(FAKE);
    queue.add({ title: "Saved" }, { timeout: 1000 });
    await view.rerender(app(queue));
    await view.user.hover(view.getByText("Saved", { exact: false }));
    await tick(view, queue, 5000);
    expect(view.getByText("Saved", { exact: false })).toBeDefined();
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
    vi.useFakeTimers(FAKE);
    queue.add({ title: "First" });
    const second = queue.add({ title: "Second" });
    await view.rerender(app(queue));
    expect(view.queryByText("First", { exact: false })).toBeNull();
    expect(view.getByText("Second", { exact: false })).toBeDefined();
    queue.close(second);
    await tick(view, queue, 0);
    expect(view.getByText("First", { exact: false })).toBeDefined();
  });

  it("moves focus into the region on F6 and back out on the next F6", async () => {
    const queue = new ToastQueue<Content>();
    const view = await mount(
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h(Button, null, "Main"),
        h(ToastRegion<Content>, { queue, children: Item }),
      ),
      SIZE,
    );
    await view.user.keyboard("{Tab}");
    expect(focusedText()).toBe("Main");
    queue.add({ title: "Saved" });
    await view.rerender(
      h(
        "view",
        { className: "w-full h-full flex-col" },
        h(Button, null, "Main"),
        h(ToastRegion<Content>, { queue, children: Item }),
      ),
    );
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
});
