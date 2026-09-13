import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOOLTIP_CLOSE_DELAY_MS,
  DEFAULT_TOOLTIP_OPEN_DELAY_MS,
  TooltipTimingController,
  createTooltipTriggerBridge,
  tooltipTriggerBridgeFor,
  tooltipContentSemantics,
  tooltipTriggerSemantics,
  TOOLTIP_DISMISSAL_DESCRIPTION,
  type TooltipScheduler,
  type TooltipTimer,
} from "../src/tooltip.ts";
import type { UIElement } from "@sytui/jsx";
import { Tooltip } from "../src/catalogue-phase2.ts";

class TestScheduler implements TooltipScheduler {
  readonly tasks: { callback: () => void; delayMs: number; cancelled: boolean; fired: boolean }[] =
    [];

  schedule(callback: () => void, delayMs: number): TooltipTimer {
    const task = { callback, delayMs, cancelled: false, fired: false };
    this.tasks.push(task);
    return { cancel: () => (task.cancelled = true) };
  }

  run(delayMs: number): void {
    for (const task of this.tasks) {
      if (!task.cancelled && !task.fired && task.delayMs <= delayMs) {
        task.fired = true;
        task.callback();
      }
    }
  }
}

describe("TooltipTimingController", () => {
  it("bridges rendered trigger focus and pointer entry to one timing controller", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({
      closeDelayMs: 2,
      openDelayMs: 10,
      scheduler,
    });
    const tooltip = Tooltip({ id: "help", content: "opens documentation", controller });
    const trigger = elementAt(tooltip, 0);
    const bridge = tooltipTriggerBridgeFor(trigger);
    expect(bridge).toBeDefined();
    bridge?.onFocus();
    expect(controller.snapshot).toMatchObject({ focused: true, open: false, pending: "open" });
    scheduler.run(9);
    expect(controller.snapshot.open).toBe(false);
    scheduler.run(10);
    expect(controller.snapshot.open).toBe(true);
    bridge?.onPointerEnter();
    bridge?.onBlur();
    bridge?.onPointerLeave();
    expect(controller.snapshot.pending).toBe("close");
    scheduler.run(2);
    expect(controller.snapshot.open).toBe(false);
  });

  it("routes keyboard and pointer dismissal through the controller", () => {
    const controller = new TooltipTimingController({ open: true });
    expect(controller.dispatch({ kind: "keyboard", key: "Escape" })).toMatchObject({
      ok: true,
      value: { commandId: "tooltip.close", snapshot: { open: false } },
    });
    controller.hover();
    expect(controller.dispatch({ kind: "pointer", gesture: "context" })).toMatchObject({
      ok: true,
      value: { commandId: "tooltip.close", snapshot: { open: false } },
    });
    controller.leave();
    expect(controller.dispatch({ kind: "pointer", gesture: "activate" })).toMatchObject({
      ok: true,
      value: { commandId: "tooltip.open", snapshot: { open: true } },
    });
  });

  it("provides the same bridge shape directly and does not serialize callbacks", () => {
    const controller = new TooltipTimingController();
    const bridge = createTooltipTriggerBridge(controller);
    expect(bridge.onBlur).toEqual(expect.any(Function));
    expect(bridge.onFocus).toEqual(expect.any(Function));
    expect(bridge.onPointerEnter).toEqual(expect.any(Function));
    expect(bridge.onPointerLeave).toEqual(expect.any(Function));
    const trigger = elementAt(Tooltip({ id: "help", content: "text", controller }), 0);
    expect(trigger.props).not.toHaveProperty("onFocus");
    expect(trigger.props).not.toHaveProperty("onPointerEnter");
  });

  it("delays focus and hover discovery, then keeps either trigger alive", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ scheduler });

    controller.focus();
    expect(controller.snapshot).toMatchObject({ focused: true, open: false, pending: "open" });
    expect(scheduler.tasks[0]?.delayMs).toBe(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS - 1);
    expect(controller.snapshot.open).toBe(false);
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    expect(controller.snapshot.open).toBe(true);

    controller.hover();
    controller.blur();
    expect(controller.snapshot).toMatchObject({ hovered: true, open: true });
    controller.leave();
    expect(controller.snapshot.pending).toBe("close");
    expect(scheduler.tasks.at(-1)?.delayMs).toBe(DEFAULT_TOOLTIP_CLOSE_DELAY_MS);
    scheduler.run(DEFAULT_TOOLTIP_CLOSE_DELAY_MS);
    expect(controller.snapshot.open).toBe(false);
  });

  it("cancels an abandoned open and does not let a stale timer reopen", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ scheduler });

    controller.hover();
    controller.leave();
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    expect(controller.snapshot.open).toBe(false);
    expect(controller.snapshot.pending).toBe(null);
  });

  it("dismisses without immediately rediscovering while a trigger remains active", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ scheduler });

    controller.focus();
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    controller.dismiss();
    expect(controller.snapshot).toMatchObject({ focused: true, open: false });
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    expect(controller.snapshot.open).toBe(false);

    controller.blur();
    controller.focus();
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    expect(controller.snapshot.open).toBe(true);
  });

  it("makes reduced-motion discovery and dismissal immediate", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ reducedMotion: true, scheduler });

    controller.hover();
    expect(controller.snapshot).toMatchObject({ open: true, pending: null });
    controller.leave();
    expect(controller.snapshot).toMatchObject({ open: false, pending: null });
    expect(scheduler.tasks).toHaveLength(0);
  });

  it("uses immediate discovery on a remote route without dropping the tooltip", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({
      environment: { route: "bandwidth-constrained" },
      scheduler,
    });

    controller.hover();
    expect(controller.snapshot).toMatchObject({ open: true, pending: null });
    controller.leave();
    expect(controller.snapshot).toMatchObject({ open: false, pending: null });
    expect(scheduler.tasks).toHaveLength(0);
  });

  it("keeps ordinary remote timing instead of treating every remote route as constrained", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({
      environment: { route: "remote" },
      scheduler,
    });

    controller.hover();
    expect(controller.snapshot).toMatchObject({ open: false, pending: "open" });
    expect(scheduler.tasks[0]?.delayMs).toBe(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
  });

  it("cancels delayed discovery on route changes and stays inert after unmount", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ routeGeneration: "one", scheduler });

    controller.focus();
    controller.routeChanged("two");
    scheduler.run(DEFAULT_TOOLTIP_OPEN_DELAY_MS);
    expect(controller.snapshot).toMatchObject({ focused: false, open: false, pending: null });

    controller.dispose();
    controller.hover();
    expect(controller.snapshot).toMatchObject({ open: false, hovered: false, pending: null });
    expect(scheduler.tasks[0]?.cancelled).toBe(true);
  });

  it("cleans scheduled work on disposal", () => {
    const scheduler = new TestScheduler();
    const controller = new TooltipTimingController({ scheduler });
    controller.focus();
    controller.dispose();
    expect(scheduler.tasks[0]?.cancelled).toBe(true);
  });
});

describe("tooltip semantic contract", () => {
  it("associates the trigger and full content without a focus trap", () => {
    const trigger = tooltipTriggerSemantics({
      label: "help",
      contentId: "help:content",
      open: true,
    });
    const content = tooltipContentSemantics({
      label: "help",
      content: "opens documentation",
      triggerId: "help",
    });

    expect(trigger).toMatchObject({
      role: "button",
      state: { expanded: true },
      relationships: ["help:content"],
    });
    expect(content).toMatchObject({
      role: "status",
      name: "help details",
      value: "opens documentation",
      live: "polite",
      relationships: ["help"],
    });
    expect(TOOLTIP_DISMISSAL_DESCRIPTION).toContain("Escape");
    expect(TOOLTIP_DISMISSAL_DESCRIPTION).toContain("secondary-click");
  });

  it("keeps caller relationships and live announcements with reduced motion", () => {
    const trigger = tooltipTriggerSemantics({
      label: "help",
      contentId: "content",
      open: false,
      semantics: { relationships: ["description"] },
    });
    const content = tooltipContentSemantics({
      label: "help",
      content: "text",
      triggerId: "trigger",
      reducedMotion: true,
    });

    expect(trigger.relationships).toEqual(["description", "content"]);
    expect(content.live).toBe("polite");
  });
});

function elementAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}
