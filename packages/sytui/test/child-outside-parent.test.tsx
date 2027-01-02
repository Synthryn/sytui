import { createElement as h, useRef, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/components/button/index.ts";
import { Dialog } from "../src/components/dialog/index.ts";
import { Modal } from "../src/components/modal/index.ts";
import { Popover } from "../src/components/popover/index.ts";
import { ListBox, ListBoxItem } from "../src/components/list-box/index.ts";
import { useDragAndDrop } from "../src/components/shared/dnd/index.ts";
import { Tooltip, TooltipTrigger } from "../src/components/tooltip/index.ts";
import type { DirectHandle } from "../src/components/shared/events.ts";
import { FROZEN_CLOCK, mount, unmountAll } from "./components/support.ts";

const SIZE = { columns: 40, rows: 14 };
const ROUTES = ["cell", "kitty"] as const;

interface CardProps extends Record<string, unknown> {
  readonly className?: string;
}

/** A card at column 4 and row 4, twelve columns by four rows. */
const card = (props: CardProps, ...children: readonly ReactElement[]): ReactElement =>
  h(
    "div",
    {
      ...props,
      className: `absolute left-[4ch] top-[4lh] w-[12ch] h-[4lh] ${props.className ?? ""}`,
    },
    ...children,
  );

const page = (...children: readonly ReactElement[]): ReactElement =>
  h("div", { className: "relative w-full h-full" }, ...children);

/** Over the top right corner of the card: columns 14 to 18, rows 3 to 5. */
const CORNER = "absolute -top-[1lh] -right-[2ch] w-[4ch] h-[2lh]";
/** A cell of it outside the card, and one inside. */
const OUTER = { column: 17, row: 3 };
const INNER = { column: 14, row: 4 };

describe.each(ROUTES)("a child that reaches out of its parent on the %s route", (renderer) => {
  const options = { ...SIZE, renderer };

  afterEach(async () => {
    vi.useRealTimers();
    await unmountAll();
  });

  it("is pressed on its outer and on its inner part", async () => {
    const pressed = vi.fn<() => void>();
    const { user } = await mount(
      page(card({}, h("button", { className: CORNER, onPress: pressed }))),
      options,
    );
    await user.pointer(OUTER);
    expect(pressed).toHaveBeenCalledTimes(1);
    await user.pointer(INNER);
    expect(pressed).toHaveBeenCalledTimes(2);
    await user.pointer({ column: 18, row: 3 });
    expect(pressed).toHaveBeenCalledTimes(2);
  });

  it("is pressed wholly outside its parent, and not where an overflow cuts it", async () => {
    const pressed: string[] = [];
    const away = (name: string, className = "") =>
      card(
        { className },
        h("button", {
          className: "absolute left-[14ch] top-0 w-[4ch] h-[1lh]",
          onPress: () => pressed.push(name),
        }),
      );
    const { user, rerender } = await mount(page(away("shown")), options);
    await user.pointer({ column: 19, row: 4 });
    expect(pressed).toEqual(["shown"]);
    await rerender(page(away("cut", "overflow-hidden")));
    await user.pointer({ column: 19, row: 4 });
    expect(pressed).toEqual(["shown"]);
  });

  it("takes the press from a painted neighbour only when it is on top of it", async () => {
    const pressed: string[] = [];
    const scene = (order: string) =>
      page(
        card(
          { className: order },
          h("button", { className: CORNER, onPress: () => pressed.push("child") }),
        ),
        h(
          "button",
          {
            className: "absolute left-[16ch] top-[2lh] w-[6ch] h-[4lh] bg-primary",
            onPress: () => pressed.push("neighbour"),
          },
          "n",
        ),
      );
    const { user, rerender } = await mount(scene("z-10"), options);
    await user.pointer(OUTER);
    await rerender(scene("z-0"));
    await user.pointer(OUTER);
    expect(pressed).toEqual(["child", "neighbour"]);
  });

  it("is hovered and focused on its outer part", async () => {
    const seen: string[] = [];
    const { user, focused } = await mount(
      page(
        card(
          {},
          h("button", {
            "aria-label": "corner",
            className: CORNER,
            onPress: () => undefined,
            onHoverStart: () => seen.push("in"),
            onHoverEnd: () => seen.push("out"),
          }),
        ),
      ),
      options,
    );
    await user.pointer({ ...OUTER, action: "move" });
    expect(seen).toEqual(["in"]);
    await user.pointer({ column: 30, row: 12, action: "move" });
    expect(seen).toEqual(["in", "out"]);
    await user.pointer(OUTER);
    expect(focused()?.name).toBe("corner");
  });

  it("opens its tooltip from its outer part", async () => {
    const scene = page(
      card({}, h(TooltipTrigger, null, h(Button, { className: CORNER }), h(Tooltip, null, "tip"))),
    );
    const view = await mount(scene, options);
    vi.useFakeTimers(FROZEN_CLOCK);
    await view.user.pointer({ ...OUTER, action: "move" });
    await vi.advanceTimersByTimeAsync(700);
    await view.rerender(scene);
    expect(view.queryByText("tip")).not.toBeNull();
  });

  it("scrolls the box around its parent from its outer part", async () => {
    const offsets: number[] = [];
    const { user } = await mount(
      h(
        "div",
        { className: "relative w-[30ch] h-[8lh]" },
        h(
          "div",
          {
            className: "w-[10ch] h-[1lh]",
            onWheel: (event: { deltaRow: number }) => offsets.push(event.deltaRow),
          },
          h("div", { className: "w-[20ch] h-[1lh] shrink-0" }),
        ),
      ),
      options,
    );
    await user.feed("\u001b[<65;16;1M");
    expect(offsets).toEqual([1]);
  });

  it("gives its parent the clicks on it, also while the parent holds the pointer", async () => {
    const seen: string[] = [];
    const { user } = await mount(
      page(
        card(
          {
            onPointerDown: () => seen.push("down"),
            onPress: () => seen.push("press"),
            onDoubleClick: () => seen.push("double"),
          },
          h("div", { className: CORNER }, "x"),
        ),
      ),
      options,
    );
    await user.pointer({ ...OUTER, clickCount: 2 });
    expect(seen).toEqual(["down", "press", "down", "press", "double"]);
    await user.pointer({ ...OUTER, action: "down" });
    await user.pointer({ column: 30, row: 12, action: "move" });
    await user.pointer({ column: 30, row: 12, action: "up" });
    expect(seen.slice(5)).toEqual(["down"]);
  });

  it("belongs to the dialog it reaches out of, and stays out of reach behind one", async () => {
    const seen: string[] = [];
    const behind = card(
      {},
      h("button", { className: CORNER, onPress: () => seen.push("behind") }, "b"),
    );
    const dialog = h(
      Modal,
      {
        isOpen: true,
        isDismissable: true,
        className: "relative",
        onOpenChange: () => seen.push("closed"),
      },
      h(Dialog, { "aria-label": "Over", className: "w-[12ch] h-[4lh] p-0" }, "body"),
      h("button", {
        "aria-label": "far",
        className: "absolute -top-[2lh] left-[8ch] w-[4ch] h-[1lh]",
        onPress: () => seen.push("inside"),
      }),
    );
    const { user, getByRole } = await mount(page(behind, dialog), options);
    await user.press(getByRole("button", { name: "far" }));
    expect(seen).toEqual(["inside"]);
    await user.pointer({ column: 17, row: 3 });
    expect(seen).toEqual(["inside", "closed"]);
  });

  it("does not close the popover it reaches out of", async () => {
    const seen: string[] = [];
    function Scene(): ReactElement {
      const trigger = useRef<DirectHandle>(null);
      return page(
        h(Button, { id: "trigger", ref: trigger }, "open"),
        h(
          Popover,
          {
            triggerRef: trigger,
            isOpen: true,
            onOpenChange: () => seen.push("closed"),
            "aria-label": "Over",
            className: "overflow-visible",
          },
          h(
            "div",
            { className: "relative w-[8ch] h-[2lh]" },
            h("button", {
              "aria-label": "far",
              className: "absolute left-[12ch] top-0 w-[4ch] h-[1lh]",
              onPress: () => seen.push("inside"),
            }),
          ),
        ),
      );
    }
    const { user, getByRole } = await mount(h(Scene), options);
    await user.press(getByRole("button", { name: "far" }));
    expect(seen).toEqual(["inside"]);
    await user.pointer({ column: 38, row: 13 });
    expect(seen).toEqual(["inside", "closed"]);
  });

  it("is a drop target on the part that reaches out of its list", async () => {
    const dropped: unknown[] = [];
    function Scene(): ReactElement {
      const { dragAndDropHooks } = useDragAndDrop({
        getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
        onReorder: ({ target }) => dropped.push(target),
      });
      return h(
        ListBox,
        { "aria-label": "Fruit", dragAndDropHooks, className: "w-[10ch] min-w-0 overflow-visible" },
        ["Apple", "Banana", "Cherry"].map((name) =>
          h(ListBoxItem, { key: name, id: name, className: "w-[18ch] shrink-0" }, name),
        ),
      );
    }
    const { user, getByText } = await mount(h(Scene), options);
    const row = Number(getByText("Cherry").row);
    await user.pointer({ target: getByText("Apple"), action: "down" });
    await user.pointer({ column: 14, row: row - 1, action: "move" });
    await user.pointer({ column: 14, row, action: "move" });
    await user.pointer({ column: 14, row, action: "up" });
    expect(dropped).toEqual([expect.objectContaining({ type: "item", key: "Cherry" })]);
  });
});
