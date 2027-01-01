import { createElement as h, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  latestFocusHost,
  type DirectHandle,
  type DirectPointerObservation,
} from "../src/react/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

async function unmountAll(): Promise<void> {
  await mounted?.unmount();
  mounted = null;
}

const SIZE = { columns: 30, rows: 10 };
type Refs = Record<string, DirectHandle | null>;

const refTo = (refs: Refs, name: string) => (next: DirectHandle | null) => {
  refs[name] = next;
};

/** A one-row anchor `gap` rows and `indent` columns into the viewport, with an overlay anchored to it. */
function anchored(
  refs: Refs,
  options: { gap?: number; indent?: number; overlay?: Record<string, unknown>; body?: ReactNode },
): ReactElement {
  return h(
    "view",
    { className: "flex flex-col" },
    ...Array.from({ length: options.gap ?? 0 }, (_, index) =>
      h("text", { key: index, className: "block" }, " "),
    ),
    h(
      "view",
      {
        key: "trigger",
        id: "trigger",
        className: "w-[32px] h-[16px]",
        style: { marginLeft: `${(options.indent ?? 0) * 8}px` },
        ref: refTo(refs, "trigger"),
      },
      h("text", null, "open"),
    ),
    h(
      "overlay",
      {
        key: "pop",
        layer: "popover",
        anchorId: "trigger",
        ref: refTo(refs, "overlay"),
        ...options.overlay,
      },
      options.body ?? h("text", null, "popover"),
    ),
  );
}

const popoverRow = (view: RenderResult): number =>
  view
    .frame()
    .split("\n")
    .findIndex((line) => line.includes("popover"));

/** A button that can be unmounted from outside React. */
function unmountable(): { Button: () => ReactElement | null; hide: () => void } {
  let setVisible: ((visible: boolean) => void) | undefined;
  function Button(): ReactElement | null {
    const [shown, setShown] = useState(true);
    setVisible = setShown;
    return shown ? h("view", { id: "button" }, h("text", null, "button")) : null;
  }
  return { Button, hide: () => setVisible?.(false) };
}

/** Records press and release observations, and hands each press to `onPress`. */
function observePointer(
  seen: string[],
  onPress: (event: DirectPointerObservation) => void,
): () => void {
  const host = latestFocusHost();
  if (host === undefined) throw new Error("no host");
  return host.subscribePointer((event: DirectPointerObservation) => {
    if (event.phase === "press" || event.phase === "release") {
      seen.push(`${event.phase}:${event.target?.kind ?? "none"}`);
    }
    if (event.phase === "press") onPress(event);
  });
}

describe("direct overlay host", () => {
  afterEach(unmountAll);

  it("follows an anchor inside a natively scrolled container without a commit of the tree", async () => {
    mounted = await render(
      h(
        "view",
        { className: "h-[80px] overflow-y-auto flex flex-col" },
        h("text", { key: "a", className: "block" }, "row0"),
        h("text", { key: "b", className: "block" }, "row1"),
        h(
          "view",
          { key: "trigger", id: "trigger", className: "w-[32px] h-[16px]" },
          h("text", null, "open"),
        ),
        h(
          "overlay",
          { key: "pop", layer: "popover", anchorId: "trigger" },
          h("text", null, "popover"),
        ),
        ...Array.from({ length: 10 }, (_, index) =>
          h("text", { key: `t${index}`, className: "block" }, `tail${index}`),
        ),
      ),
      SIZE,
    );
    const view = mounted;
    const before = popoverRow(view);
    expect(before).toBeGreaterThan(0);
    await view.user.scroll(view.getByText("row0"), 2);
    expect(popoverRow(view)).toBe(before - 2);
    // Two notches, once: planning the overlay must not replay the wheel.
    expect(view.frame().split("\n")[0]).toContain("open");
  });

  it("places an overlay below its anchor", async () => {
    const refs: Refs = {};
    mounted = await render(anchored(refs, { gap: 1 }), SIZE);
    expect(refs.trigger?.getRect()).toEqual({ column: 0, row: 1, width: 4, height: 1 });
    // Centred on the anchor and clamped into the viewport.
    expect(refs.overlay?.getRect()).toMatchObject({ column: 0, row: 2, width: 7, height: 1 });
    expect(mounted.frame()).toContain("popover");
  });

  it("flips above the anchor near the bottom edge", async () => {
    const refs: Refs = {};
    const body = h(
      "view",
      { className: "flex flex-col" },
      h("text", null, "a"),
      h("text", null, "b"),
    );
    mounted = await render(
      anchored(refs, { gap: 9, overlay: { placement: "bottom" }, body }),
      SIZE,
    );
    expect(refs.trigger?.getRect()?.row).toBe(9);
    expect(refs.overlay?.getRect()).toMatchObject({ row: 7, height: 2 });
  });

  it("does not flip when shouldFlip is false", async () => {
    const refs: Refs = {};
    const body = h(
      "view",
      { className: "flex flex-col" },
      h("text", null, "a"),
      h("text", null, "b"),
    );
    mounted = await render(anchored(refs, { gap: 9, overlay: { shouldFlip: false }, body }), SIZE);
    // Clamped to the last rows instead.
    expect(refs.overlay?.getRect()).toMatchObject({ row: 8, height: 2 });
  });

  it("shifts along the cross axis to stay inside the viewport", async () => {
    const refs: Refs = {};
    mounted = await render(
      anchored(refs, { indent: 27, overlay: { placement: "bottom start" } }),
      SIZE,
    );
    expect(refs.trigger?.getRect()?.column).toBe(27);
    const rect = refs.overlay?.getRect();
    expect(rect?.column).toBe(30 - Number(rect?.width));
  });

  it("places on the side of the anchor with offsets", async () => {
    const refs: Refs = {};
    mounted = await render(
      anchored(refs, { gap: 3, overlay: { placement: "right", offset: 2, crossOffset: 1 } }),
      SIZE,
    );
    expect(refs.overlay?.getRect()).toMatchObject({ column: 6, row: 4 });
  });

  it("keeps an owner-relative overlay at its offsets", async () => {
    const refs: Refs = {};
    mounted = await render(
      h(
        "view",
        { className: "flex flex-col" },
        h("overlay", {
          layer: "system",
          placementRight: 1,
          placementBottom: 1,
          ref: refTo(refs, "overlay"),
        }),
      ),
      SIZE,
    );
    expect(refs.overlay?.getRect()).not.toBeNull();
  });

  it("hides an owner-relative overlay whose owner scrolled out of its container", async () => {
    mounted = await render(
      h(
        "view",
        { className: "h-[80px] overflow-y-auto flex flex-col" },
        h(
          "view",
          { key: "demo", className: "flex flex-col" },
          h("text", null, "demo"),
          h(
            "overlay",
            { layer: "system", placementRight: 0, placementBottom: 0 },
            h("text", null, "toast"),
          ),
        ),
        ...Array.from({ length: 20 }, (_, index) =>
          h("text", { key: `t${index}`, className: "block" }, `tail${index}`),
        ),
      ),
      SIZE,
    );
    const view = mounted;
    expect(view.frame()).toContain("toast");
    await view.user.scroll(view.getByText("demo"), 5);
    expect(view.frame()).not.toContain("toast");
  });

  it("hides an anchored overlay whose anchor scrolled out of its container", async () => {
    mounted = await render(
      h(
        "view",
        { className: "h-[80px] overflow-y-auto flex flex-col" },
        h(
          "view",
          { key: "trigger", id: "trigger", className: "w-[32px] h-[16px]" },
          h("text", null, "open"),
        ),
        h(
          "overlay",
          { key: "pop", layer: "popover", anchorId: "trigger" },
          h("text", null, "popover"),
        ),
        ...Array.from({ length: 20 }, (_, index) =>
          h("text", { key: `t${index}`, className: "block" }, `tail${index}`),
        ),
      ),
      SIZE,
    );
    const view = mounted;
    expect(view.frame()).toContain("popover");
    await view.user.scroll(view.getByText("open"), 5);
    expect(view.frame()).not.toContain("popover");
  });

  it("follows the anchor when it moves", async () => {
    const refs: Refs = {};
    mounted = await render(anchored(refs, { gap: 1 }), SIZE);
    expect(refs.overlay?.getRect()?.row).toBe(2);
    await mounted.rerender(anchored(refs, { gap: 3 }));
    expect(refs.overlay?.getRect()?.row).toBe(4);
  });

  it("removes the overlay with its element", async () => {
    const refs: Refs = {};
    mounted = await render(anchored(refs, { gap: 1 }), SIZE);
    expect(mounted.frame()).toContain("popover");
    await mounted.rerender(h("view", null, h("text", null, "gone")));
    expect(mounted.frame()).not.toContain("popover");
  });

  it("stays where it was while its anchor is gone, and follows it again after", async () => {
    const refs: Refs = {};
    mounted = await render(h(RowsWithMenu, { refs }), SIZE);
    const view = mounted;
    const placed = refs.menu?.getRect();
    expect(placed).toEqual({ column: 0, row: 2, width: 7, height: 1 });
    expect(view.frame()).toContain("^");

    await view.user.keyboard("r");
    expect(view.frame()).not.toContain("open");
    expect(view.frame()).toContain("popover");
    expect(view.frame()).toContain("more");
    expect(refs.menu?.getRect()).toEqual(placed);

    await view.user.keyboard("r");
    expect(view.frame()).toMatch(/open[^]*\^/u);
    expect(refs.menu?.getRect()).toEqual(placed);
  });

  it("keeps the keys of a modal overlay in sight when its anchor goes", async () => {
    const pressed: string[] = [];
    mounted = await render(h(RowsWithDialog, { onKey: (key) => pressed.push(key) }), SIZE);
    const view = mounted;
    await view.user.keyboard("r");
    expect(view.frame()).not.toContain("open");
    expect(view.frame()).toContain("dialog");

    await view.user.keyboard("{Escape}");
    expect(view.frame()).not.toContain("dialog");
    await view.user.keyboard("p");
    expect(pressed).toEqual(["dialog r", "dialog Escape", "page p"]);
  });

  it("opens beside its owner in the step that removes its anchor", async () => {
    mounted = await render(h("view", { id: "trigger" }, h("text", null, "open")), SIZE);
    await mounted.rerender(
      h(
        "view",
        null,
        h("text", { className: "block" }, "end"),
        h("overlay", { layer: "popover", anchorId: "trigger" }, h("text", null, "popover")),
      ),
    );
    expect(mounted.frame()).toContain("popover");
  });

  it("rejects a missing anchor", async () => {
    await expect(
      render(h("overlay", { layer: "popover", anchorId: "nothing" }, h("text", null, "x")), SIZE),
    ).rejects.toThrow("references a missing anchor");
  });
});

let toggleRow = (): void => undefined;

/** A row with its own state, so that removing it does not render what is anchored to it. */
function RemovableRow(): ReactElement {
  const [removed, setRemoved] = useState(false);
  toggleRow = () => setRemoved((was) => !was);
  return h(
    "view",
    { className: "h-[16px]" },
    removed ? null : h("view", { id: "trigger", className: "w-[64px]" }, h("text", null, "open")),
  );
}

/** "r" removes the row under an open menu with an arrow and a submenu, and brings it back. */
function RowsWithMenu({ refs }: { refs: Refs }): ReactElement {
  return h(
    "view",
    { className: "flex flex-col", tabIndex: 0, autoFocus: true, onKeyDown: () => toggleRow() },
    h(RemovableRow, { key: "rows" }),
    h(
      "overlay",
      {
        key: "menu",
        layer: "popover",
        anchorId: "trigger",
        offset: 1,
        ref: refTo(refs, "menu"),
        "data-arrow-gap": true,
      },
      h("text", { id: "item", className: "block" }, "popover"),
      h("overlay", { arrow: true }, h("text", null, "^")),
      h("overlay", { layer: "popover", anchorId: "item" }, h("text", null, "more")),
    ),
  );
}

/** "r" removes the row under an open dialog and Escape closes the dialog. */
function RowsWithDialog({ onKey }: { onKey: (key: string) => void }): ReactElement {
  const [open, setOpen] = useState(true);
  return h(
    "view",
    { className: "flex flex-col" },
    h(
      "view",
      {
        key: "page",
        tabIndex: 0,
        onKeyDown: (event: { key: string }) => onKey(`page ${event.key}`),
      },
      h(RemovableRow),
    ),
    open
      ? h(
          "overlay",
          { key: "dialog", layer: "modal", anchorId: "trigger" },
          h("view", { stacking: "backdrop", className: "absolute inset-0" }),
          h(
            "view",
            {
              tabIndex: 0,
              autoFocus: true,
              onKeyDown: (event: { key: string }) => {
                onKey(`dialog ${event.key}`);
                if (event.key === "r") toggleRow();
                if (event.key === "Escape") setOpen(false);
              },
            },
            h("text", null, "dialog"),
          ),
        )
      : null,
  );
}

/** A modal overlay: a full-viewport container with a passive backdrop and its content. */
function modal(content: ReactNode, props: Record<string, unknown> = {}): ReactElement {
  return h(
    "overlay",
    { layer: "modal", className: "w-full h-full flex items-center justify-center", ...props },
    h("view", { stacking: "backdrop", className: "absolute inset-0" }),
    h("view", { className: "flex flex-col" }, content),
  );
}

/** A page whose "o" key opens a modal invoked from the opener and whose "x" key closes it. */
function InvokerPage({ refs }: { refs: Refs }): ReactElement {
  const [open, setOpen] = useState(false);
  return h(
    "view",
    { className: "flex flex-col" },
    h(
      "view",
      {
        id: "opener",
        focusable: true,
        onKeyDown: (event: { key: string }) => event.key === "o" && setOpen(true),
        ref: refTo(refs, "opener"),
      },
      h("text", null, "opener"),
    ),
    h(
      "view",
      { id: "other", focusable: true, ref: refTo(refs, "other") },
      h("text", null, "other"),
    ),
    open
      ? modal(
          h(
            "view",
            {
              id: "close",
              focusable: true,
              ref: refTo(refs, "close"),
              onKeyDown: (event: { key: string }) => event.key === "x" && setOpen(false),
            },
            h("text", null, "close"),
          ),
          { invokerId: "opener" },
        )
      : null,
  );
}

/** A modal holding a focusable row, a popover anchored to it and two body lines. */
function dialogWithPopover(refs: Refs): ReactElement {
  return h(
    "view",
    { className: "flex flex-col" },
    h("text", null, "page"),
    modal([
      h(
        "view",
        { key: "row", className: "flex flex-col" },
        h(
          "view",
          { key: "b", id: "inner", focusable: true, ref: refTo(refs, "inner") },
          h("text", null, "inner"),
        ),
        h("text", null, "dialog body line one"),
        h("text", null, "dialog body line two"),
      ),
      h(
        "overlay",
        { key: "pop", layer: "popover", anchorId: "inner", ref: refTo(refs, "pop") },
        h("text", null, "POPOVER"),
      ),
    ]),
  );
}

describe("direct overlay layers and scopes", () => {
  afterEach(unmountAll);

  it("paints a popover opened inside a modal above it and keeps the modal scope", async () => {
    const refs: Refs = {};
    mounted = await render(dialogWithPopover(refs), SIZE);
    const rect = refs.pop?.getRect();
    expect(rect).not.toBeNull();
    // The popover covers part of the dialog's first line instead of being painted under it.
    const lines = mounted.frame().split("\n");
    expect(lines.some((line) => line.includes("POPOVER"))).toBe(true);
    expect(lines.filter((line) => line.includes("dialog body line one"))).toHaveLength(0);
    expect(lines.filter((line) => line.includes("dialog body line two"))).toHaveLength(1);
    // The modal scope holds: focus stays inside it.
    refs.inner?.focus();
    await mounted.user.pointer({ column: 0, row: 0, action: "move" });
    await mounted.user.keyboard("{Tab}{Tab}");
    expect(getFocused()).toBe(refs.inner);
  });

  it("returns focus to the explicit invoker when a modal closes", async () => {
    const refs: Refs = {};
    mounted = await render(h(InvokerPage, { refs }), SIZE);
    refs.other?.focus();
    refs.opener?.focus();
    await mounted.user.pointer({ column: 0, row: 0, action: "move" });
    await mounted.user.keyboard("o");
    refs.close?.focus();
    await mounted.user.pointer({ column: 0, row: 0, action: "move" });
    expect(getFocused()).toBe(refs.close);
    // Focus cannot leave the modal.
    await mounted.user.keyboard("{Tab}{Tab}");
    expect(getFocused()).toBe(refs.close);
    await mounted.user.keyboard("x");
    expect(getFocused()).toBe(refs.opener);
  });
});

const consumeWhile = (state: { consuming: boolean }) => (event: DirectPointerObservation) => {
  if (state.consuming) event.consume();
};

describe("global pointer observer", () => {
  afterEach(unmountAll);

  it("reports presses and keeps a consumed one from the element under it", async () => {
    const seen: string[] = [];
    const log: string[] = [];
    mounted = await render(
      h(
        "view",
        { className: "flex flex-col" },
        h(
          "view",
          {
            id: "button",
            onPress: () => log.push("press"),
            onPointerDown: () => log.push("down"),
          },
          h("text", null, "button"),
        ),
      ),
      SIZE,
    );
    const state = { consuming: true };
    const stop = observePointer(seen, consumeWhile(state));
    await mounted.user.pointer({ column: 1, row: 0 });
    expect(seen).toEqual(["press:text", "release:text"]);
    expect(log).toEqual([]);
    state.consuming = false;
    await mounted.user.pointer({ column: 1, row: 0 });
    expect(log).toEqual(["down", "press"]);
    stop();
    await mounted.user.pointer({ column: 1, row: 0 });
    expect(seen).toHaveLength(4);
  });

  it("never reports a target the app already unmounted", async () => {
    const seen: string[] = [];
    const target = unmountable();
    mounted = await render(h("view", { className: "flex flex-col" }, h(target.Button)), SIZE);
    // The press unmounts its own target.
    const stop = observePointer(seen, () => target.hide());
    await mounted.user.pointer({ column: 1, row: 0, action: "move" });
    // The release is hit on the old frame, and ignored, or on the next one, where nothing is left.
    await Promise.all([
      mounted.user.pointer({ column: 1, row: 0, action: "down" }),
      mounted.user.pointer({ column: 1, row: 0, action: "up" }),
    ]);
    stop();
    expect(seen[0]).toBe("press:text");
    expect(["", "release:none"]).toContain(seen.slice(1).join());
  });
});
