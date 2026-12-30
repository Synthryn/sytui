import {
  createElement as h,
  createRef,
  type CSSProperties,
  type ReactElement,
  type Ref,
} from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle, DirectRect } from "../../src/react/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { DialogTrigger } from "../../src/components/popover/index.ts";
import { Sheet, type SheetSide } from "../../src/components/sheet/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const SIZE = { columns: 40, rows: 14 };

/** Runs the pending slide and lets the panel's transition end on the motion clock. */
async function elapse(view: Mounted): Promise<void> {
  await view.user.advanceTime(400);
}

function page(
  side: SheetSide | undefined,
  refs: { panel?: DirectHandle | null },
  log: string[],
): ReactElement {
  return h(
    "view",
    { className: "flex-col" },
    h(Button, { id: "underlay", onPress: () => log.push("underlay") }, "underlay"),
    h(
      DialogTrigger,
      null,
      h(Button, { id: "open" }, "open"),
      h(
        Sheet,
        {
          ...(side === undefined ? {} : { side }),
          isDismissable: true,
          ref: (next: DirectHandle | null) => {
            refs.panel = next;
          },
        },
        h(Dialog, { "aria-label": "Panel" }, h(Button, { id: "inner", slot: "close" }, "Close")),
      ),
    ),
  );
}

describe("Sheet", () => {
  afterEach(unmountAll);

  it.each([
    ["left", { column: 0, row: 0, width: SIZE.columns / 2, height: SIZE.rows }],
    ["right", { column: SIZE.columns / 2, row: 0, width: SIZE.columns / 2, height: SIZE.rows }],
    ["top", { column: 0, row: 0, width: SIZE.columns, height: SIZE.rows / 2 }],
    ["bottom", { column: 0, row: SIZE.rows / 2, width: SIZE.columns, height: SIZE.rows / 2 }],
  ] as const)("docks to the %s edge", async (side, expected) => {
    const refs: { panel?: DirectHandle | null } = {};
    const view = await mount(page(side, refs, []), SIZE);
    await view.user.press(view.getByText("open"));
    await elapse(view);
    expect(panelRect(refs)).toMatchObject(expected);
  });

  it.each([
    ["he-IL", {}],
    ["en-US", { dir: "rtl" }],
    ["he-IL", { dir: "ltr" }],
    ["en-US", { style: { direction: "rtl" } }],
  ] as const)("keeps its left and right sides in %s inside %j", async (locale, props) => {
    for (const [side, column] of [
      ["left", 0],
      ["right", SIZE.columns / 2],
    ] as const) {
      const refs: { panel?: DirectHandle | null } = {};
      const scope = h("div", { ...props, className: "w-full h-full" }, page(side, refs, []));
      const view = await mount(h(I18nProvider, { locale }, scope), SIZE);
      await view.user.press(view.getByText("open"));
      await elapse(view);
      expect(panelRect(refs)).toMatchObject({ column, width: SIZE.columns / 2 });
    }
  });

  it.each([
    ["left", "-100% 0px"],
    ["right", "100% 0px"],
    ["top", "0px -100%"],
    ["bottom", "0px 100%"],
  ] as const)("slides in from the %s edge: off it first, then released", async (side, from) => {
    const styles: (CSSProperties | undefined)[] = [];
    const sheet = (): ReactElement =>
      h(
        DialogTrigger,
        null,
        h(Button, { id: "open" }, "open"),
        h(
          Sheet,
          {
            side,
            style: ({ defaultStyle }) => {
              styles.push(defaultStyle);
              return { ...defaultStyle };
            },
          },
          h(Dialog, { "aria-label": "Panel" }, "body"),
        ),
      );
    const view = await mount(sheet(), SIZE);
    await view.user.press(view.getByText("open"));
    await elapse(view);
    expect(styles[0]).toEqual({ translate: from });
    expect(styles.at(-1)).toMatchObject({
      translate: "0px 0px",
      transitionProperty: "translate",
    });
  });

  it("defaults to the right edge", async () => {
    const refs: { panel?: DirectHandle | null } = {};
    const view = await mount(page(undefined, refs, []), SIZE);
    await view.user.press(view.getByText("open"));
    await elapse(view);
    const rect = panelRect(refs);
    expect(rect.column + rect.width).toBe(SIZE.columns);
  });

  it("is a modal: focus goes in, the page is inert, Escape and the close slot return focus", async () => {
    const log: string[] = [];
    const element = page("right", {}, log);
    const view = await mount(element, SIZE);
    // The scrim takes the page's text out of the frame, so it is found before the sheet opens.
    const underlay = view.getByText("underlay");
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("open");
    await view.user.keyboard("{Enter}");
    expect(getFocused()?.id).toBe("inner");
    await view.user.press(underlay);
    expect(log).toEqual([]);
    await view.user.keyboard("{Escape}");
    await elapse(view);
    expect(view.queryByText("Close")).toBeNull();
    expect(getFocused()?.id).toBe("open");
    await view.user.keyboard("{Enter}");
    await elapse(view);
    await view.user.press(view.getByText("Close"));
    await elapse(view);
    expect(view.queryByText("Close")).toBeNull();
  });

  it("keeps Tab and Shift+Tab inside the open sheet", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Button, { id: "underlay" }, "underlay"),
        h(
          DialogTrigger,
          null,
          h(Button, { id: "open" }, "open"),
          h(
            Sheet,
            null,
            h(
              Dialog,
              { "aria-label": "Panel" },
              h(Button, { id: "first" }, "first"),
              h(Button, { id: "second", slot: "close" }, "second"),
            ),
          ),
        ),
      ),
      SIZE,
    );
    await view.user.press(view.getByText("open"));
    for (const key of ["{Tab}", "{Shift+Tab}"]) {
      for (let index = 0; index < 6; index += 1) {
        await view.user.keyboard(key);
        expect(["first", "second"]).toContain(getFocused()?.id);
      }
    }
  });

  it("closes on a press beside the panel when dismissable", async () => {
    const element = page("right", {}, []);
    const view = await mount(element, SIZE);
    await view.user.press(view.getByText("open"));
    await view.user.pointer({ column: 1, row: 8 });
    await elapse(view);
    expect(view.queryByText("Close")).toBeNull();
  });

  it.each([
    ["left", "-100% 0px"],
    ["right", "100% 0px"],
    ["top", "0px -100%"],
    ["bottom", "0px 100%"],
  ] as const)("slides back out through the %s edge on close, then unmounts", async (side, to) => {
    const seen: { exiting: boolean; style: CSSProperties | undefined }[] = [];
    const sheet = (): ReactElement =>
      h(
        DialogTrigger,
        null,
        h(Button, { id: "open" }, "open"),
        h(
          Sheet,
          {
            side,
            style: ({ isExiting, defaultStyle }) => {
              seen.push({ exiting: isExiting, style: defaultStyle });
              return { ...defaultStyle };
            },
          },
          h(Dialog, { "aria-label": "Panel" }, h(Button, { slot: "close" }, "Close")),
        ),
      );
    const view = await mount(sheet(), SIZE);
    await view.user.press(view.getByText("open"));
    await elapse(view);
    expect(seen.at(-1)?.style?.translate).toBe("0px 0px");
    expect(seen.some((entry) => entry.exiting)).toBe(false);
    await view.user.press(view.getByText("Close"));
    const exit = seen.find((entry) => entry.exiting);
    expect(exit?.style).toMatchObject({ translate: to, transitionProperty: "translate" });
    await elapse(view);
    expect(view.queryByText("Close")).toBeNull();
  });

  it("stays mounted until a longer way out than the theme's default has ended", async () => {
    const panel = createRef<DirectHandle>();
    const view = await mount(slowExit(panel), SIZE);
    await view.user.press(view.getByText("open"));
    await elapse(view);
    await view.user.press(view.getByText("Close"));
    await view.user.advanceTime(450);
    // Nearly out of sight by now, so ask for the panel rather than its text.
    expect(panel.current?.getRect()?.column).toBeGreaterThan(SIZE.columns / 2);
    await view.user.advanceTime(300);
    expect(panel.current).toBeNull();
  });

  it("is removed at once with reduced motion", async () => {
    const view = await mount(slowExit(), { ...SIZE, styleEnvironment: { reducedMotion: true } });
    await view.user.press(view.getByText("open"));
    await view.user.advanceTime(0);
    await view.user.press(view.getByText("Close"));
    await view.user.advanceTime(0);
    expect(view.queryByText("Close")).toBeNull();
  });
});

function slowExit(ref?: Ref<DirectHandle>): ReactElement {
  return h(
    DialogTrigger,
    null,
    h(Button, { id: "open" }, "open"),
    h(
      Sheet,
      {
        ...(ref === undefined ? {} : { ref }),
        style: ({ isExiting, defaultStyle }) => ({
          ...defaultStyle,
          ...(isExiting ? { transitionDuration: "600ms" } : {}),
        }),
      },
      h(Dialog, { "aria-label": "Panel" }, h(Button, { slot: "close" }, "Close")),
    ),
  );
}

function panelRect(refs: { panel?: DirectHandle | null }): DirectRect {
  const found = refs.panel?.getRect();
  if (found === null || found === undefined) throw new Error("the panel has no placement");
  return found;
}
