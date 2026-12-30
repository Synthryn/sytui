import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { OverlayArrow } from "../../src/components/popover/index.ts";
import { Tooltip, TooltipTrigger } from "../../src/components/tooltip/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { FROZEN_CLOCK, mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 40, rows: 10 };

function page(props: Record<string, unknown> = {}) {
  return h(
    "view",
    { className: "flex flex-col" },
    h("text", null, " "),
    h(TooltipTrigger, props, h(Button, { id: "a" }, "alpha"), h(Tooltip, null, "tip-a")),
    h(TooltipTrigger, props, h(Button, { id: "b" }, "beta"), h(Tooltip, null, "tip-b")),
  );
}

/** Moves the fake clock, then lets the host paint what the timers changed. */
async function tick(view: Mounted, element: ReturnType<typeof page>, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await view.rerender(element);
}

const away = { column: 39, row: 9 };

function rowOf(row: number | null): number {
  if (row === null) throw new Error("the element is not on screen");
  return row;
}

describe("Tooltip", () => {
  afterEach(async () => {
    // Close anything open so the global warm-up state does not leak into the next test.
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    await unmountAll();
  });

  it("draws an arrow on the border of a bordered tooltip", async () => {
    const element = h(
      TooltipTrigger,
      { isOpen: true },
      h(Button, null, "alpha"),
      h(
        Tooltip,
        { placement: "bottom", className: "border" },
        h(OverlayArrow),
        h("text", null, "tip"),
      ),
    );
    const view = await mount(element, SIZE);
    const lines = view.frame().split("\n");
    const arrowRow = lines.findIndex((line) => line.includes("▲"));
    expect(arrowRow).toBeGreaterThanOrEqual(0);
    expect(arrowRow).toBeLessThan(lines.findIndex((line) => line.includes("tip")));
  });

  it("shows after the hover delay and hides when the pointer leaves", async () => {
    const element = page();
    const view = await mount(element, SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    await tick(view, element, 400);
    expect(view.queryByText("tip-a")).toBeNull();
    await tick(view, element, 250);
    view.getByText("tip-a");
    await view.user.pointer({ ...away, action: "move" });
    await tick(view, element, 250);
    expect(view.queryByText("tip-a")).toBeNull();
  });

  it("stays open while the pointer is on it, and wraps long text", async () => {
    const text = "a tooltip long enough that one line of the screen cannot hold it";
    const element = h(
      "view",
      { className: "flex flex-col" },
      h("text", null, " "),
      h("text", null, " "),
      h("text", null, " "),
      h(TooltipTrigger, null, h(Button, { id: "a" }, "alpha"), h(Tooltip, null, text)),
    );
    const view = await mount(element, SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    await tick(view, element, 600);
    expect(view.queryByText("cannot hold it", { exact: false })).not.toBeNull();
    await view.user.hover(view.getByText("a tooltip long", { exact: false }));
    await tick(view, element, 1000);
    expect(view.queryByText("a tooltip long", { exact: false })).not.toBeNull();
  });

  it("closes on Escape while focus is elsewhere", async () => {
    const element = page();
    const view = await mount(element, SIZE);
    await view.user.keyboard("{Tab}");
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("beta"));
    await tick(view, element, 600);
    view.getByText("tip-b");
    await view.user.keyboard("{Escape}");
    await tick(view, element, 50);
    expect(view.queryByText("tip-b")).toBeNull();
  });

  it("honours delay and closeDelay", async () => {
    const element = page({ delay: 100, closeDelay: 300 });
    const view = await mount(element, SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    await tick(view, element, 150);
    view.getByText("tip-a");
    await view.user.pointer({ ...away, action: "move" });
    await tick(view, element, 100);
    view.getByText("tip-a");
    await tick(view, element, 400);
    expect(view.queryByText("tip-a")).toBeNull();
  });

  it("shows at once on keyboard focus and hides on blur", async () => {
    const view = await mount(page(), SIZE);
    // The first button holds focus from mount, without focus-visible.
    expect(getFocused()?.id).toBe("a");
    expect(view.queryByText("tip-a")).toBeNull();
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("b");
    view.getByText("tip-b");
    await view.user.keyboard("{Shift+Tab}");
    expect(view.queryByText("tip-b")).toBeNull();
    view.getByText("tip-a");
  });

  it("hides on Escape", async () => {
    const view = await mount(page(), SIZE);
    await view.user.keyboard("{Tab}{Tab}");
    view.getByText("tip-b");
    await view.user.keyboard("{Escape}");
    expect(view.queryByText("tip-b")).toBeNull();
  });

  it("describes the trigger while open", async () => {
    const view = await mount(page(), SIZE);
    const node = () => view.accessibility().nodes.find((entry) => entry.name === "beta");
    expect(node()?.description).toBeNull();
    await view.user.keyboard("{Tab}{Tab}");
    expect(node()?.description).toBe("tip-b");
    expect(view.accessibility().nodes.some((entry) => entry.role === "tooltip")).toBe(true);
  });

  it("with trigger focus ignores hover; isDisabled shows nothing", async () => {
    const element = page({ trigger: "focus" });
    const view = await mount(element, SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    await tick(view, element, 2000);
    expect(view.queryByText("tip-a")).toBeNull();
    vi.useRealTimers();
    await view.unmount();
    const disabled = await mount(page({ isDisabled: true }), SIZE);
    await disabled.user.keyboard("{Tab}");
    expect(disabled.queryByText("tip-b")).toBeNull();
  });

  it("opens the next tooltip at once while warmed up", async () => {
    const element = page();
    const view = await mount(element, SIZE);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.hover(view.getByText("alpha"));
    await tick(view, element, 600);
    await view.user.hover(view.getByText("beta"));
    await tick(view, element, 50);
    view.getByText("tip-b");
    expect(view.queryByText("tip-a")).toBeNull();
  });

  it("sits above its trigger", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h("text", null, "row0"),
        h(
          TooltipTrigger,
          { defaultOpen: true },
          h(Button, { id: "a" }, "alpha"),
          h(Tooltip, { placement: "top", defaultOpen: true }, "tip"),
        ),
      ),
      SIZE,
    );
    const tip = rowOf(view.getByText("tip", { exact: false }).row);
    const trigger = rowOf(view.getByText("alpha").row);
    expect(tip).toBeLessThan(trigger);
  });
});

describe("A tooltip over a control", () => {
  afterEach(unmountAll);

  it("passes a press on to the control it covers and closes", async () => {
    const pressed: string[] = [];
    const row = (name: string, tip: string): ReactElement =>
      h(
        TooltipTrigger,
        { delay: 0, closeDelay: 10_000 },
        h(Button, { size: "small", onPress: () => pressed.push(name) }, name),
        h(Tooltip, null, tip),
      );
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        row("Alpha", "tip Alpha"),
        row("Bravo", "tip Bravo"),
      ),
      SIZE,
    );
    await view.user.hover(view.getByText("Bravo"));
    const tip = view.getByText("tip Bravo");
    const alpha = view.getByRole("button", { name: "Alpha" });
    // The tooltip lies on the row above, over that row's button.
    expect(tip.row).toBe(alpha.row);
    const at = { column: Number(alpha.column), row: Number(alpha.row) };
    await view.user.pointer({ ...at, action: "move" });
    await view.user.pointer({ ...at, action: "click" });
    expect(pressed).toEqual(["Alpha"]);
    expect(view.queryByText("tip Bravo")).toBeNull();
  });
});
