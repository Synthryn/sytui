import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { HoverCard, HoverCardTrigger } from "../../src/components/hover-card/index.ts";
import { Link } from "../../src/components/link/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { FROZEN_CLOCK, mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 40, rows: 12 };
const away = { column: 39, row: 11 };

function page(props: Record<string, unknown> = {}): ReactElement {
  return h(
    "view",
    { className: "flex-col items-start" },
    h(Button, null, "before"),
    h(
      HoverCardTrigger,
      props,
      h(Link, null, "@ada"),
      h(
        HoverCard,
        { "aria-label": "Ada" },
        h("text", null, "Wrote programs"),
        h(Link, null, "site"),
      ),
    ),
    h(Button, null, "after"),
  );
}

/** Moves the fake clock, then lets the host paint what the timers changed. */
async function tick(view: Mounted, element: ReactElement, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await view.rerender(element);
}

async function start(element: ReactElement): Promise<Mounted> {
  const view = await mount(element, SIZE);
  vi.useFakeTimers(FROZEN_CLOCK);
  return view;
}

const card = (view: Mounted) => view.queryByText("Wrote programs");

describe("HoverCard", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  it("opens after the hover delay, stays while pointed at, closes after leaving", async () => {
    const element = page();
    const view = await start(element);
    await view.user.hover(view.getByText("@ada"));
    await tick(view, element, 600);
    expect(card(view)).toBeNull();
    await tick(view, element, 200);
    expect(card(view)).not.toBeNull();
    await view.user.hover(view.getByText("Wrote programs"));
    await tick(view, element, 1000);
    expect(card(view)).not.toBeNull();
    await view.user.pointer({ ...away, action: "move" });
    await tick(view, element, 400);
    expect(card(view)).toBeNull();
  });

  it("opens on keyboard focus, lets Tab into the card, and closes when focus leaves", async () => {
    const element = page();
    const view = await start(element);
    // The first Tab shows the focus on "before".
    await view.user.keyboard("{Tab}{Tab}");
    await tick(view, element, 800);
    expect(card(view)).not.toBeNull();
    await view.user.keyboard("{Tab}");
    await tick(view, element, 1000);
    expect(card(view)).not.toBeNull();
    await view.user.keyboard("{Tab}");
    await tick(view, element, 400);
    expect(card(view)).toBeNull();
  });

  it("closes on Escape from inside, returns focus to the trigger and stays closed", async () => {
    const element = page();
    const view = await start(element);
    await view.user.keyboard("{Tab}{Tab}");
    const trigger = getFocused();
    await tick(view, element, 800);
    await view.user.keyboard("{Tab}");
    expect(getFocused()).not.toBe(trigger);
    await view.user.keyboard("{Escape}");
    await tick(view, element, 1500);
    expect(card(view)).toBeNull();
    expect(getFocused()).toBe(trigger);
  });

  it("closes on Escape while only hovered and reports the change", async () => {
    const changes: boolean[] = [];
    const element = page({ delay: 100, onOpenChange: (isOpen: boolean) => changes.push(isOpen) });
    const view = await start(element);
    await view.user.hover(view.getByText("@ada"));
    await tick(view, element, 150);
    await view.user.keyboard("{Escape}");
    await tick(view, element, 500);
    expect(card(view)).toBeNull();
    expect(changes).toEqual([true, false]);
  });

  it("does not ask to reopen when the app closes it while focus is in the card", async () => {
    const changes: boolean[] = [];
    const onOpenChange = (isOpen: boolean) => changes.push(isOpen);
    const element = page({ onOpenChange });
    const view = await start(element);
    await view.user.keyboard("{Tab}{Tab}");
    await tick(view, element, 800);
    await view.user.keyboard("{Tab}");
    const closed = page({ isOpen: false, onOpenChange });
    await view.rerender(closed);
    changes.length = 0;
    await tick(view, closed, 1500);
    expect(card(view)).toBeNull();
    expect(changes).toEqual([]);
  });

  it("closes once the pointer leaves after a press inside it", async () => {
    const element = page({ delay: 0 });
    const view = await start(element);
    await view.user.hover(view.getByText("@ada"));
    await tick(view, element, 10);
    await view.user.press(view.getByText("site"));
    await view.user.pointer({ ...away, action: "move" });
    await tick(view, element, 1000);
    expect(card(view)).toBeNull();
  });
});
