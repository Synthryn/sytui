import { createElement as h, type CSSProperties, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import {
  SELECTION_INDICATOR_CLASS_NAME,
  SelectionIndicator,
  type SelectionIndicatorProps,
} from "../../src/components/selection-indicator/index.ts";
import selectionIndicatorDoc from "../../../../showcase/src/docs/selection-indicator/selection-indicator.doc.tsx";
import sharedElementDoc from "../../../../showcase/src/docs/shared-element-transition/shared-element.doc.tsx";
import transitionDoc from "../../../../showcase/src/docs/shared-element-transition/shared-element-transition.doc.tsx";
import {
  SharedElement,
  offsetStyle,
} from "../../src/components/shared-element-transition/index.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import { ToggleButtonGroup } from "../../src/components/toggle-button-group/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";
import { checkDoc } from "./check-doc.ts";
import { eventually } from "../support/eventually.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

const docPath = (dir: string, file: string): string =>
  new URL(`../../../../showcase/src/docs/${dir}/${file}`, import.meta.url).pathname;

/** The styles an indicator was rendered with, in order (`undefined`: none of its own). */
const styles: (CSSProperties | undefined)[] = [];

const FILL = "absolute inset-0 bg-red-500";

const watched: SelectionIndicatorProps = {
  className: FILL,
  style: ({ defaultStyle }) => {
    styles.push(defaultStyle);
    return defaultStyle ?? {};
  },
};

function tabs(indicator: SelectionIndicatorProps = watched): ReactElement {
  const tab = (id: string, label: string): ReactElement =>
    h(
      Tab,
      { id, textValue: label, className: () => "relative flex px-2", key: id },
      h(SelectionIndicator, indicator),
      label,
    );
  return h(
    Tabs,
    { defaultSelectedKey: "a" },
    h(
      TabList,
      { "aria-label": "Letters", className: "flex flex-row gap-1" },
      tab("a", "Alpha"),
      tab("b", "Bravo"),
    ),
    h(TabPanel, { id: "a" }, h("text", null, "Panel a")),
    h(TabPanel, { id: "b" }, h("text", null, "Panel b")),
  );
}

/** Which of the first row's columns are painted with a background. */
function painted(view: Mounted, row = 0): string {
  let line = "";
  for (let column = 0; column < 30; column += 1) {
    line += view.cellAt(row, column).background === null ? "." : "#";
  }
  return line;
}

/** A row of `width` columns with `length` painted from `start`. */
const bar = (start: number, length: number): string =>
  ".".repeat(start) + "#".repeat(length) + ".".repeat(30 - start - length);

const columnOf = (handle: { column: number | null }): number => handle.column ?? -1;
const isStyled = (style: CSSProperties | undefined): style is CSSProperties => style !== undefined;

const settled = (): CSSProperties | undefined => styles.at(-1);

const radio = (value: string): ReactElement =>
  h(
    Radio,
    { value, glyphs: "ascii", className: "relative flex flex-row gap-1", key: value },
    h("text", null, value),
    h(SelectionIndicator, { className: FILL }),
  );

const button = (id: string): ReactElement =>
  h(
    ToggleButton,
    { id, className: () => "relative flex px-2", key: id },
    h("text", null, id),
    h(SelectionIndicator, { className: FILL }),
  );

describe("SharedElement and SelectionIndicator", () => {
  afterEach(async () => {
    styles.length = 0;
    await unmountAll();
  });

  it("shows the default indicator inside an opaque container, under the label", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col w-full bg-slate-800" },
        // The default utilities, with a colour that needs no theme.
        tabs({ className: SELECTION_INDICATOR_CLASS_NAME.replace("bg-primary", "bg-red-500") }),
      ),
      { columns: 30, rows: 4, painted: true },
    );
    const [row = ""] = view.frame().split("\n");
    expect(row).toContain("Alpha");
    expect(row).toContain("Bravo");
    // The selected tab is filled with the indicator's colour; the other shows the container.
    const selected = view.cellAt(0, row.indexOf("Alpha")).background;
    const other = view.cellAt(0, row.indexOf("Bravo")).background;
    expect(selected).not.toBeNull();
    expect(selected).not.toEqual(other);
  });

  it("documents the three components", async () => {
    expect(
      (
        await checkDoc(
          selectionIndicatorDoc,
          docPath("selection-indicator", "selection-indicator.doc.tsx"),
        )
      ).size,
    ).toBeGreaterThan(0);
    expect(
      (
        await checkDoc(
          sharedElementDoc,
          docPath("shared-element-transition", "shared-element.doc.tsx"),
        )
      ).size,
    ).toBeGreaterThan(0);
    expect(
      (
        await checkDoc(
          transitionDoc,
          docPath("shared-element-transition", "shared-element-transition.doc.tsx"),
        )
      ).size,
    ).toBeGreaterThan(0);
  });

  it("offsets a box back to where another was: centre to centre, size ratio", () => {
    const from = { column: 2, row: 1, width: 8, height: 1 };
    const to = { column: 20, row: 3, width: 4, height: 1 };
    expect(offsetStyle(from, to)).toEqual({ translate: "-16ch -2lh", scale: "2 1" });
    expect(offsetStyle(from, { ...to, width: 0, height: 0 })).toMatchObject({ scale: "1 1" });
  });

  it("commits hidden, shifted back at once, then released over the duration", async () => {
    const view = await mount(tabs(), { columns: 30, rows: 4 });
    const alpha = view.getByRole("tab", { name: "Alpha" });
    const bravo = view.getByRole("tab", { name: "Bravo" });
    expect(styles.some(isStyled)).toBe(false);
    await view.user.press(bravo);
    await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    // React may render a commit twice before it bails out, so a repeat is not a step.
    const moved = styles
      .filter(isStyled)
      .filter((style, index, all) => JSON.stringify(style) !== JSON.stringify(all[index - 1]));
    const [hidden, shifted, released] = moved;
    expect(hidden).toEqual({ visibility: "hidden" });
    // The tabs are as wide as each other, so the indicator starts one tab to the left.
    const back = columnOf(alpha) - columnOf(bravo);
    expect(shifted).toMatchObject({
      visibility: "visible",
      translate: `${back}ch 0lh`,
      scale: "1 1",
      transitionProperty: "translate, scale",
      transitionDuration: "0ms",
    });
    expect(back).toBeLessThan(0);
    expect(released).toMatchObject({
      visibility: "visible",
      translate: "0px 0px",
      scale: "1 1",
      transitionDuration: "200ms",
    });
  });

  it("is hidden from its very first commit, never shown at its new place first", async () => {
    // Render and commit order of every indicator: a style evaluation, or its ref (false = attached).
    const log: string[] = [];
    const view = await mount(
      tabs({
        className: "absolute inset-0 bg-red-500",
        style: ({ defaultStyle }) => {
          log.push(JSON.stringify(defaultStyle));
          return { ...defaultStyle };
        },
        ref: (handle) => {
          log.push(`detached:${handle === null}`);
        },
      }),
      { columns: 30, rows: 4 },
    );
    await view.user.press(view.getByRole("tab", { name: "Bravo" }));
    await eventually(() =>
      expect(log.filter((entry) => entry === "detached:false")).toHaveLength(2),
    );
    const renders = log.filter((entry) => entry !== "detached:true");
    const attached = renders.lastIndexOf("detached:false");
    expect(renders[attached - 1]).toBe('{"visibility":"hidden"}');
  });

  it("releases over the duration it is given", async () => {
    const view = await mount(tabs({ ...watched, duration: 500 }), { columns: 30, rows: 4 });
    await view.user.press(view.getByRole("tab", { name: "Bravo" }));
    await eventually(() => expect(settled()?.transitionDuration).toBe("500ms"));
  });

  it("shows on the selected tab only and does not move on first render", async () => {
    const view = await mount(tabs(), { columns: 30, rows: 4, painted: true });
    expect(painted(view)).toBe(bar(0, 7));
    expect(styles.some(isStyled)).toBe(false);
  });

  it("glides by whole cells on the cell route", async () => {
    const view = await mount(tabs(), { columns: 30, rows: 4, painted: true });
    await view.user.press(view.getByRole("tab", { name: "Bravo" }));
    await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    expect(painted(view)).toBe(bar(0, 7));
    await view.user.advanceTime(100);
    expect(painted(view)).toBe(bar(4, 7));
    await view.user.advanceTime(200);
    expect(painted(view)).toBe(bar(8, 7));
  });

  it("starts an interrupted move from where the element had got to", async () => {
    const view = await mount(tabs(), { columns: 30, rows: 4, painted: true });
    await view.user.press(view.getByRole("tab", { name: "Bravo" }));
    await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    // Drawn half way, which the element is told as its new place.
    await view.user.advanceTime(100);
    expect(painted(view)).toBe(bar(4, 7));
    styles.length = 0;
    const now = performance.now.bind(performance);
    const later = vi.spyOn(performance, "now").mockImplementation(() => now() + 190);
    try {
      await view.user.press(view.getByRole("tab", { name: "Alpha" }));
      await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    } finally {
      later.mockRestore();
    }
    // By its clock the move was all but over, eight columns from here.
    const shifted = styles.find((style) => style?.transitionDuration === "0ms");
    expect(Number.parseFloat(String(shifted?.translate))).toBeGreaterThan(7);
  });

  it("is in place at once under reduced motion", async () => {
    const view = await mount(tabs(), {
      columns: 30,
      rows: 4,
      painted: true,
      styleEnvironment: { reducedMotion: true },
    });
    await view.user.press(view.getByRole("tab", { name: "Bravo" }));
    await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    const arrived = painted(view);
    expect(arrived).toBe(bar(8, 7));
    await view.user.advanceTime(1);
    expect(painted(view)).toBe(arrived);
  });

  it("follows the keyboard and the panel, and stays out of the tree", async () => {
    const view = await mount(tabs(), { columns: 30, rows: 4 });
    await view.user.keyboard("{Tab}{ArrowRight}");
    expect(view.queryByText("Panel b")).not.toBeNull();
    await eventually(() => expect(settled()?.transitionDuration).toBe("200ms"));
    expect(view.accessibility().nodes.filter((node) => node.role === "tab")).toHaveLength(2);
  });

  it("marks the selected button of a ToggleButtonGroup", async () => {
    const view = await mount(
      h(
        ToggleButtonGroup,
        { "aria-label": "Side", defaultSelectedKeys: ["left"], disallowEmptySelection: true },
        button("left"),
        button("right"),
      ),
      { columns: 30, rows: 4, painted: true },
    );
    const at = (name: string): boolean =>
      view.cellAt(0, columnOf(view.getByRole("radio", { name }))).background !== null;
    expect([at("left"), at("right")]).toEqual([true, false]);
    await view.user.press(view.getByRole("radio", { name: "right" }));
    await view.user.advanceTime(400);
    await eventually(() => expect([at("left"), at("right")]).toEqual([false, true]));
  });

  it("marks the selected radio of a RadioGroup", async () => {
    const view = await mount(
      h(
        RadioGroup,
        { "aria-label": "Size", defaultValue: "small" },
        radio("small"),
        radio("large"),
      ),
      { columns: 30, rows: 5, painted: true },
    );
    expect(painted(view, 0).includes("#")).toBe(true);
    expect(painted(view, 2).includes("#")).toBe(false);
    await view.user.press(view.getByRole("radio", { name: "large" }));
    await view.user.advanceTime(400);
    await eventually(() => expect(painted(view, 2).includes("#")).toBe(true));
    expect(painted(view, 0).includes("#")).toBe(false);
  });

  it("only appears, never moves, outside a group", async () => {
    const view = await mount(
      h(SharedElement, {
        name: "alone",
        className: "w-[16px] h-[16px] bg-red-500",
        ...omitUndefined({ style: watched.style }),
      }),
      { columns: 30, rows: 4, painted: true },
    );
    expect(view.cellAt(0, 0).background).not.toBeNull();
    expect(styles.some(isStyled)).toBe(false);
  });
});
