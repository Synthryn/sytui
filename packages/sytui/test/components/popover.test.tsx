import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as rootContext from "../../src/react/root-context.ts";
import { instanceOfHandle, type DirectHandle, type DirectRect } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/index.ts";
import {
  DialogTrigger,
  OverlayArrow,
  Popover,
  type PopoverProps,
} from "../../src/components/popover/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { useHandleRef } from "../../src/components/shared/utils.ts";
import { resolvePlacement } from "../../src/components/shared/overlay/use-overlay-position.ts";
import doc from "../../../../showcase/src/docs/popover/popover.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { waitFor } from "../../src/testing.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

type Refs = Record<string, DirectHandle | null>;

const refTo = (refs: Refs, name: string) => (next: DirectHandle | null) => {
  refs[name] = next;
};

const SIZE = { columns: 30, rows: 12 };

function handleOf(refs: Refs, name: string): DirectHandle {
  const handle = refs[name];
  if (handle === null || handle === undefined) throw new Error(`no ${name} handle`);
  return handle;
}

function rect(refs: Refs, name: string): DirectRect {
  const found = handleOf(refs, name).getRect();
  if (found === null) throw new Error(`${name} has no placement`);
  return found;
}

const bottomOf = (box: DirectRect): number => box.row + box.height;
const rightOf = (box: DirectRect): number => box.column + box.width;

/** The `data-placement` the popover published after the host placed it. */
const placementOf = (refs: Refs): unknown =>
  instanceOfHandle(handleOf(refs, "popover"))?.props["data-placement"];

function NoIdPage(): ReactElement {
  const anchor = useHandleRef();
  return h(
    "view",
    null,
    h("view", { ref: anchor, focusable: true }, h("text", null, "anchor")),
    h(Popover, { triggerRef: anchor, isOpen: true }, h("text", null, "x")),
  );
}

interface PageOptions {
  /** Rows above the trigger. */
  gap?: number;
  /** Columns left of the trigger. */
  indent?: number;
  popover?: PopoverProps;
  body?: ReactNode;
  /** Presses on the button beside the trigger. */
  log?: string[];
  refs: Refs;
}

/** A trigger with a popover, and a second button beside it that the popover leaves uncovered. */
function page(options: PageOptions): ReactElement {
  const { refs, gap = 0, indent = 0, log = [] } = options;
  return h(
    "view",
    { className: "flex flex-col" },
    ...Array.from({ length: gap }, (_, index) => h("text", { key: index }, " ")),
    h(
      "view",
      { className: "flex flex-row" },
      h(
        "view",
        { style: { marginInlineStart: `${indent * 8}px` } },
        h(
          DialogTrigger,
          null,
          h(Button, { id: "trigger", className: "w-[48px]", ref: refTo(refs, "trigger") }, "open"),
          h(
            Popover,
            { ref: refTo(refs, "popover"), ...options.popover },
            options.body ?? h(Button, { id: "inside" }, "inside"),
          ),
        ),
      ),
      h(Button, { id: "beside", size: "small", onPress: () => log.push("beside") }, "beside"),
    ),
  );
}

async function open(view: Mounted): Promise<void> {
  await view.user.press(view.getByText("open"));
}

/** Presses the first cell where `text` shows on screen, whatever covers the rest of its node. */
async function pressShown(view: Mounted, text: string): Promise<void> {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  await view.user.pointer({ row, column: lines[row]?.indexOf(text) ?? -1 });
}

const nested = (refs: Refs, log: string[]): ReactElement =>
  h(
    "view",
    { className: "flex flex-row" },
    h(
      DialogTrigger,
      null,
      h(Button, { id: "trigger" }, "open"),
      h(
        Popover,
        { ref: refTo(refs, "outer"), placement: "bottom" },
        h(
          DialogTrigger,
          null,
          h(Button, { id: "inner-trigger" }, "more"),
          h(
            Popover,
            { ref: refTo(refs, "inner"), placement: "right" },
            h(Button, { id: "deep" }, "deep"),
          ),
        ),
        h("text", null, "outer body"),
      ),
    ),
    h(Button, { id: "beside", onPress: () => log.push("beside") }, "beside"),
  );

const place = async (locale: string, placement: string) => {
  const refs: Refs = {};
  const view = await mount(
    h(I18nProvider, { locale }, page({ refs, indent: 12, popover: { placement } })),
    SIZE,
  );
  await open(view);
  const popover = rect(refs, "popover");
  const trigger = rect(refs, "trigger");
  const side = placementOf(refs);
  await view.unmount();
  return {
    side,
    startGap: popover.column - trigger.column,
    endGap: rightOf(popover) - rightOf(trigger),
  };
};

describe("Popover", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await unmountAll();
  });

  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/popover/popover.doc.tsx", import.meta.url)
      .pathname,
    element: h(
      DialogTrigger,
      { defaultOpen: true },
      h(Button, null, "open"),
      h(Popover, { className: "bg-muted border border-border" }, h("text", null, "pop-body")),
    ),
    text: "pop-body",
    token: "muted",
    property: "background",
    long: h(
      DialogTrigger,
      { defaultOpen: true },
      h(Button, null, "open"),
      h(Popover, null, h("text", null, "x".repeat(1000))),
    ),
  });

  it("opens below its trigger on press and anchors to it", async () => {
    const refs: Refs = {};
    const view = await mount(page({ refs, gap: 1 }), SIZE);
    expect(view.queryByText("inside")).toBeNull();
    await open(view);
    view.getByText("inside");
    const trigger = rect(refs, "trigger");
    // One row of air between the trigger and the popover.
    expect(rect(refs, "popover").row).toBe(bottomOf(trigger) + 1);
    expect(placementOf(refs)).toBe("bottom");
    expect(instanceOfHandle(handleOf(refs, "popover"))?.props["data-trigger"]).toBe(
      "DialogTrigger",
    );
  });

  it("sits flush against the trigger with offset 0 and further off with a larger offset", async () => {
    const flush: Refs = {};
    const flushView = await mount(page({ refs: flush, gap: 1, popover: { offset: 0 } }), SIZE);
    await open(flushView);
    expect(rect(flush, "popover").row).toBe(bottomOf(rect(flush, "trigger")));
    await flushView.unmount();
    const far: Refs = {};
    const farView = await mount(page({ refs: far, gap: 1, popover: { offset: 3 } }), SIZE);
    await open(farView);
    expect(rect(far, "popover").row).toBe(bottomOf(rect(far, "trigger")) + 3);
  });

  describe("placement", () => {
    it("flips above the trigger at the bottom edge", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, gap: 9 }), SIZE);
      await open(view);
      expect(placementOf(refs)).toBe("top");
      expect(bottomOf(rect(refs, "popover"))).toBe(rect(refs, "trigger").row - 1);
    });

    it("stays below with shouldFlip false and clamps into the viewport", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, gap: 9, popover: { shouldFlip: false } }), SIZE);
      await open(view);
      expect(placementOf(refs)).toBe("bottom");
      expect(bottomOf(rect(refs, "popover"))).toBeLessThanOrEqual(SIZE.rows);
    });

    it("flips to the left at the right edge", async () => {
      const refs: Refs = {};
      const view = await mount(
        page({
          refs,
          indent: 24,
          popover: { placement: "right" },
          body: h("text", null, "wide popover"),
        }),
        SIZE,
      );
      await open(view);
      expect(placementOf(refs)).toBe("left");
      expect(rightOf(rect(refs, "popover"))).toBe(rect(refs, "trigger").column - 1);
    });

    it("shifts along the edge to stay inside the viewport", async () => {
      const refs: Refs = {};
      const view = await mount(
        page({
          refs,
          indent: 22,
          popover: { placement: "bottom start" },
          body: h("text", null, "wide popover"),
        }),
        SIZE,
      );
      await open(view);
      expect(rightOf(rect(refs, "popover"))).toBeLessThanOrEqual(SIZE.columns);
    });

    it("follows start and end through the locale direction", async () => {
      expect((await place("en-US", "start")).side).toBe("left");
      expect((await place("ar", "start")).side).toBe("right");
      expect((await place("ar", "end")).side).toBe("left");
      // `bottom start` aligns the leading edge: left edges in LTR, right edges in RTL.
      expect((await place("en-US", "bottom start")).startGap).toBe(0);
      expect((await place("ar", "bottom start")).endGap).toBe(0);
    });

    it("resolves logical placements to physical ones", () => {
      expect(resolvePlacement("start", "ltr")).toBe("left");
      expect(resolvePlacement("end top", "rtl")).toBe("left top");
      expect(resolvePlacement("top end", "rtl")).toBe("top start");
      expect(resolvePlacement("top end", "ltr")).toBe("top end");
      expect(resolvePlacement("left start", "rtl")).toBe("left start");
    });
  });

  describe("dismissal", () => {
    it("closes on Escape and returns focus to the trigger", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs }), SIZE);
      await view.user.keyboard("{Enter}");
      view.getByText("inside");
      expect(getFocused()?.id).toBe("inside");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("inside")).toBeNull();
      expect(getFocused()?.id).toBe("trigger");
    });

    it("keeps the focus of a popover with only text on Tab, and Escape then closes it", async () => {
      const view = await mount(
        h(
          "view",
          { className: "flex-col" },
          h(
            DialogTrigger,
            null,
            h(Button, { id: "trigger" }, "Open"),
            h(Popover, null, h("span", null, "only words")),
          ),
          h(Button, null, "Next"),
        ),
        SIZE,
      );
      // The first Tab only shows the focus ring.
      await view.user.keyboard("{Tab}{Enter}");
      await view.findByText("only words");
      await view.user.keyboard("{Tab}{Escape}");
      await waitFor(() => expect(view.queryByText("only words")).toBeNull());
      expect(getFocused()?.id).toBe("trigger");
    });

    it("closes on Escape pressed on the trigger", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, popover: { isNonModal: true } }), SIZE);
      await view.user.keyboard("{Enter}");
      view.getByText("inside");
      expect(getFocused()?.id).toBe("trigger");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("inside")).toBeNull();
    });

    it("ignores Escape with isKeyboardDismissDisabled", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, popover: { isKeyboardDismissDisabled: true } }), SIZE);
      await view.user.keyboard("{Enter}{Escape}");
      expect(view.getByText("inside")).toMatchObject({ text: "inside" });
    });

    it("an outside press closes it and never reaches the element underneath", async () => {
      const refs: Refs = {};
      const log: string[] = [];
      const view = await mount(page({ refs, log }), SIZE);
      await open(view);
      await view.user.press(view.getByText("beside"));
      expect(view.queryByText("inside")).toBeNull();
      expect(log).toEqual([]);
      await view.user.press(view.getByText("beside"));
      expect(log).toEqual(["beside"]);
    });

    it("a press inside does not close it", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs }), SIZE);
      await open(view);
      await view.user.press(view.getByText("inside"));
      expect(view.getByText("inside")).toMatchObject({ text: "inside" });
    });

    it("a press on the trigger counts as outside: it closes and stays closed", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs }), SIZE);
      await open(view);
      await view.user.press(view.getByText("open"));
      expect(view.queryByText("inside")).toBeNull();
      expect(getFocused()?.id).toBe("trigger");
    });

    it("a non-modal popover lets outside presses through and stays open", async () => {
      const refs: Refs = {};
      const log: string[] = [];
      const view = await mount(page({ refs, log, popover: { isNonModal: true } }), SIZE);
      await open(view);
      await view.user.press(view.getByText("beside"));
      expect(log).toEqual(["beside"]);
      view.getByText("inside");
    });

    it("restores focus after rapid open and close", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs }), SIZE);
      expect(getFocused()?.id).toBe("trigger");
      for (let index = 0; index < 20; index += 1) {
        await view.user.keyboard("{Enter}{Escape}");
        expect(getFocused()?.id).toBe("trigger");
      }
      expect(view.queryByText("inside")).toBeNull();
    });
  });

  describe("focus", () => {
    it("keeps Tab inside the popover", async () => {
      const refs: Refs = {};
      const body = [
        h(Button, { id: "one", key: "one" }, "one"),
        h(Button, { id: "two", key: "two" }, "two"),
      ];
      const view = await mount(page({ refs, body }), SIZE);
      await view.user.keyboard("{Enter}");
      expect(getFocused()?.id).toBe("one");
      await view.user.keyboard("{Tab}");
      expect(getFocused()?.id).toBe("two");
      await view.user.keyboard("{Tab}");
      expect(getFocused()?.id).toBe("one");
      await view.user.keyboard("{Shift+Tab}");
      expect(getFocused()?.id).toBe("two");
    });

    it("a non-modal popover leaves focus on the trigger", async () => {
      const refs: Refs = {};
      const view = await mount(page({ refs, popover: { isNonModal: true } }), SIZE);
      await view.user.keyboard("{Enter}");
      expect(getFocused()?.id).toBe("trigger");
    });
  });

  describe("controlled", () => {
    it("follows isOpen and reports onOpenChange", async () => {
      const changes: boolean[] = [];
      function Controlled(props: { isOpen: boolean }): ReactElement {
        const anchor = useHandleRef();
        return h(
          "view",
          { className: "flex flex-col" },
          h(Button, { id: "anchor", ref: anchor }, "anchor"),
          h(
            Popover,
            {
              triggerRef: anchor,
              isOpen: props.isOpen,
              onOpenChange: (next: boolean) => changes.push(next),
            },
            h(Button, { id: "inside" }, "inside"),
          ),
        );
      }
      const view = await mount(h(Controlled, { isOpen: false }), SIZE);
      expect(view.queryByText("inside")).toBeNull();
      await view.rerender(h(Controlled, { isOpen: true }));
      view.getByText("inside");
      await view.user.keyboard("{Escape}");
      expect(changes).toEqual([false]);
      view.getByText("inside");
    });
  });

  describe("nested popovers", () => {
    it("Escape closes only the innermost popover, in order", async () => {
      const refs: Refs = {};
      const view = await mount(nested(refs, []), SIZE);
      await open(view);
      await view.user.press(view.getByText("more"));
      view.getByText("deep");
      expect(getFocused()?.id).toBe("deep");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("deep")).toBeNull();
      view.getByText("outer body");
      expect(getFocused()?.id).toBe("inner-trigger");
      await view.user.keyboard("{Escape}");
      expect(view.queryByText("outer body")).toBeNull();
      expect(getFocused()?.id).toBe("trigger");
    });

    it("an outside press dismisses one layer at a time", async () => {
      const refs: Refs = {};
      const log: string[] = [];
      const view = await mount(nested(refs, log), SIZE);
      await open(view);
      await view.user.press(view.getByText("more"));
      await view.user.press(view.getByText("beside"));
      expect(view.queryByText("deep")).toBeNull();
      view.getByText("outer body");
      await view.user.press(view.getByText("beside"));
      expect(view.queryByText("outer body")).toBeNull();
      expect(log).toEqual([]);
    });

    it("a press in the outer popover closes only the inner one", async () => {
      const refs: Refs = {};
      const view = await mount(nested(refs, []), SIZE);
      await open(view);
      await view.user.press(view.getByText("more"));
      // The inner popover is opaque and covers the end of the outer text: press the part still showing.
      await pressShown(view, "outer");
      expect(view.queryByText("deep")).toBeNull();
      view.getByText("outer body");
    });
  });

  describe("OverlayArrow", () => {
    it("points at the trigger from the popover's border", async () => {
      const refs: Refs = {};
      const view = await mount(
        page({
          refs,
          gap: 1,
          popover: { placement: "bottom" },
          body: [h(OverlayArrow, { key: "a" }), h("text", { key: "t" }, "body text")],
        }),
        SIZE,
      );
      await open(view);
      const lines = view.frame().split("\n");
      const popover = rect(refs, "popover");
      const trigger = rect(refs, "trigger");
      const arrowRow = lines[popover.row];
      expect(arrowRow).toContain("\u25B2");
      expect(arrowRow?.indexOf("\u25B2")).toBe(trigger.column + Math.floor(trigger.width / 2));
    });

    it("stands on the popover, as a shape of its own, where the border is a line of pixels", async () => {
      vi.spyOn(rootContext, "useDrawing").mockReturnValue("pixels");
      const refs: Refs = {};
      const view = await mount(
        page({
          refs,
          gap: 1,
          popover: { placement: "bottom" },
          body: [
            h(OverlayArrow, { key: "a", ref: refTo(refs, "arrow") }),
            h("text", { key: "t" }, "body text"),
          ],
        }),
        SIZE,
      );
      await open(view);
      expect(rect(refs, "arrow").row).toBe(rect(refs, "popover").row - 1);
      // The text glyph stood clear of the box, in a colour of its own.
      expect(view.frame()).not.toContain("\u25B2");
    });

    it("stays the glyph where the app gave the popover a look of its own", async () => {
      vi.spyOn(rootContext, "useDrawing").mockReturnValue("pixels");
      const view = await mount(
        page({
          refs: {},
          gap: 1,
          popover: { placement: "bottom", className: "bg-primary" },
          body: [h(OverlayArrow, { key: "a" }), h("text", { key: "t" }, "body text")],
        }),
        SIZE,
      );
      await open(view);
      // A triangle in the default box's colours would stand on a box of another colour.
      expect(view.frame()).toContain("\u25B2");
    });

    it("renders nothing outside a popover", async () => {
      const view = await mount(h(OverlayArrow, null), SIZE);
      expect(view.frame()).not.toContain("\u25B2");
    });
  });

  it("needs an id on the trigger", async () => {
    await expect(mount(h(NoIdPage), SIZE)).rejects.toThrow("needs an id");
  });
});

/** A page of buttons in a scroll box, with an open bordered popover over it. */
function CoveredPage(props: { refs: Refs; onPagePress: () => void }): ReactElement {
  const anchor = useHandleRef();
  const names = Array.from({ length: 12 }, (_, index) => String(index));
  return h(
    "view",
    { className: "flex flex-col w-full h-full" },
    h("view", { id: "covered", ref: anchor, focusable: true }, h("text", null, "anchor")),
    h(
      "view",
      {
        ref: refTo(props.refs, "page"),
        className: "flex flex-col w-full h-[160px] overflow-y-auto",
      },
      ...names.map((name) =>
        h(Button, { key: name, className: "w-full", onPress: props.onPagePress }, `behind ${name}`),
      ),
    ),
    h(
      Popover,
      { triggerRef: anchor, isOpen: true, isNonModal: true, placement: "bottom start" },
      h(
        "view",
        {
          ref: refTo(props.refs, "box"),
          className: "flex flex-col w-[20ch] h-[96px] border border-border overflow-y-auto",
        },
        ...names.map((name) => h("text", { key: name }, `item ${name}`)),
      ),
    ),
  );
}

describe("Popover over a page of controls", () => {
  afterEach(unmountAll);

  it("keeps the wheel and presses on its border", async () => {
    const refs: Refs = {};
    let presses = 0;
    const covered = (): ReactElement =>
      h(CoveredPage, {
        refs,
        onPagePress: () => {
          presses += 1;
        },
      });
    const view = await mount(covered(), SIZE);
    await view.rerender(covered());
    const box = rect(refs, "box");
    const border = { ...view.getByText("item 1"), row: box.row + 2, column: box.column };
    await view.user.scroll(border, 3);
    await view.rerender(covered());
    expect(view.frame()).not.toContain("item 0");
    expect(view.frame()).toContain("item 3");
    await view.user.press(border);
    expect(presses).toBe(0);
  });
});
