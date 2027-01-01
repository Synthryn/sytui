import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/components/index.ts";
import type * as DirectEvents from "../src/direct-events.ts";
import type { DirectEventsOptions, DirectInputHooks } from "../src/direct-event-types.ts";
import { render, type RenderResult } from "../src/testing.ts";

/** The input hooks of the app under test. */
const app = vi.hoisted(() => ({ hooks: null as DirectInputHooks | null }));

vi.mock("../src/direct-events.ts", async (importOriginal) => {
  const real = await importOriginal<typeof DirectEvents>();
  return {
    ...real,
    createDirectEvents: (options: DirectEventsOptions): DirectInputHooks => {
      app.hooks = real.createDirectEvents(options);
      return app.hooks;
    },
  };
});

const seen: string[] = [];
const heard = (name: string) => (): void => {
  seen.push(name);
};

/** A clickable card, one row of the page, around `child`. */
const card = (child: ReactNode, props: Record<string, unknown> = {}) =>
  createElement(
    "div",
    {
      className: "w-[20ch] h-[1lh]",
      onClick: heard("click"),
      onPressStart: heard("start"),
      onDoubleClick: heard("double"),
      onContextMenu: heard("menu"),
      ...props,
    },
    child,
  );

const disabledButton = (child: ReactNode) =>
  createElement("button", { className: "w-[6ch] h-[1lh]", isDisabled: true }, child);

const nested = createElement("span", null, createElement("span", null, "Off"));

describe("a click on a disabled control", () => {
  let mounted: RenderResult | null = null;
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    seen.length = 0;
  });

  /** A double click and a secondary click at the start of the card, and what hears them. */
  async function clicks(element: ReactNode): Promise<{ receiver: unknown; heard: string[] }> {
    mounted = await render(element, { columns: 40, rows: 6 });
    const receiver = app.hooks?.pressReceiver(1, 0) ?? null;
    const at = { column: 1, row: 0 };
    await mounted.user.pointer({ ...at, clickCount: 2 });
    await mounted.user.pointer({ ...at, button: "secondary" });
    return { receiver, heard: [...seen] };
  }

  it.each([
    ["its own text", disabledButton("Off")],
    ["a label nested in it", disabledButton(nested)],
    [
      "an element that is no button but takes a press",
      createElement("div", { role: "option", isDisabled: true }, "Off"),
    ],
    ["a Button", createElement(Button, { isDisabled: true }, "Off")],
  ])("reaches nobody around it: %s", async (_what, control) => {
    expect(await clicks(card(control))).toEqual({ receiver: null, heard: [] });
  });

  it("still gives the card its pointer events", async () => {
    const { heard: events } = await clicks(
      card(disabledButton(nested), { onPointerDown: heard("down") }),
    );
    expect(events).toEqual(["down", "down", "down"]);
  });

  it.each([
    ["text of its own", "Off"],
    ["a nested label", nested],
  ])("passes a disabled container that is no control, with %s", async (_what, child) => {
    const { receiver, heard: events } = await clicks(
      card(createElement("div", { isDisabled: true }, child)),
    );
    expect(receiver).not.toBeNull();
    expect(events).toEqual(["start", "click", "start", "click", "double", "menu"]);
  });
});
