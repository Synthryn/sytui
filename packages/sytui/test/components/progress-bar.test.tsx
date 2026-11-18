import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Label } from "../../src/components/label/label.ts";
import { BarTrack, ProgressBar, trackGlyphs } from "../../src/components/progress-bar/index.ts";
import doc from "../../../../showcase/src/docs/progress-bar/progress-bar.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

const node = (view: Awaited<ReturnType<typeof mount>>) =>
  view.accessibility().nodes.find((entry) => entry.role === "progressbar");

describe("trackGlyphs", () => {
  it("fills to an eighth of a cell and keeps the width", () => {
    expect(trackGlyphs(0, 4)).toEqual({ filled: "", rest: "    " });
    expect(trackGlyphs(1, 4)).toEqual({ filled: "████", rest: "" });
    expect(trackGlyphs(0.5, 4)).toEqual({ filled: "██", rest: "  " });
    expect(trackGlyphs(0.3, 4)).toEqual({ filled: "█▎", rest: "  " });
    for (let eighth = 0; eighth <= 40; eighth += 1) {
      const { filled, rest } = trackGlyphs(eighth / 40, 5);
      expect(filled.length + rest.length).toBe(5);
    }
  });

  it("clamps and falls back to ASCII", () => {
    expect(trackGlyphs(2, 3)).toEqual({ filled: "███", rest: "" });
    expect(trackGlyphs(-1, 3)).toEqual({ filled: "", rest: "   " });
    expect(trackGlyphs(Number.NaN, 3)).toEqual({ filled: "", rest: "   " });
    expect(trackGlyphs(0.5, 4, "ascii")).toEqual({ filled: "##", rest: "--" });
  });
});

describe("ProgressBar", () => {
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/progress-bar/progress-bar.doc.tsx",
      import.meta.url,
    ).pathname,
    // Stacked so the value text is a run of its own (a row's equally styled cells form one run).
    element: h(ProgressBar, {
      "aria-label": "P",
      value: 50,
      locale: "en-US",
      className: "flex-col",
    }),
    text: "50%",
    token: "primary",
    themeLabel: "█",
    long: h(ProgressBar, { "aria-label": "P", value: 50, barWidth: 200 }),
  });

  it("publishes role, name and the value text", async () => {
    const view = await mount(
      h(ProgressBar, { "aria-label": "Upload", value: 42, locale: "en-US" }),
    );
    expect(view.getByRole("progressbar", { name: "Upload" })).toBeDefined();
    expect(node(view)?.value).toBe("42%");
    expect(view.getByText("42%", { exact: false })).toBeDefined();
  });

  it("formats with Intl options and a string valueLabel wins for the accessible text", async () => {
    const view = await mount(
      h(ProgressBar, {
        "aria-label": "Size",
        value: 5,
        maxValue: 20,
        formatOptions: { style: "unit", unit: "megabyte" },
        locale: "en-US",
      }),
    );
    expect(node(view)?.value).toBe("5 MB");
    const labelled = await mount(
      h(ProgressBar, { "aria-label": "Steps", value: 3, maxValue: 4, valueLabel: "3 of 4" }),
    );
    expect(node(labelled)?.value).toBe("3 of 4");
    expect(labelled.getByText("3 of 4", { exact: false })).toBeDefined();
  });

  it("clamps the value into the range", async () => {
    const over = await mount(h(ProgressBar, { "aria-label": "A", value: 500, locale: "en-US" }));
    expect(node(over)?.value).toBe("100%");
    const under = await mount(h(ProgressBar, { "aria-label": "B", value: -5, locale: "en-US" }));
    expect(node(under)?.value).toBe("0%");
  });

  it("is named by a rendered Label and hands render props to children", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(ProgressBar, {
        value: 25,
        locale: "en-US",
        children: ({ percentage, valueText, isIndeterminate }) => {
          seen.push([percentage, valueText, isIndeterminate]);
          return h("view", { className: "flex-col" }, h(Label, null, "Loading"), h(BarTrack));
        },
      }),
    );
    expect(view.getByRole("progressbar", { name: "Loading" })).toBeDefined();
    expect(seen.at(-1)).toEqual([25, "25%", false]);
  });

  it("indeterminate: no value, undefined percentage", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      h(ProgressBar, {
        "aria-label": "Wait",
        isIndeterminate: true,
        className: ({ percentage, valueText }) => (seen.push([percentage, valueText]), "flex"),
      }),
    );
    expect(view.getByRole("progressbar", { name: "Wait" })).toBeDefined();
    expect(node(view)?.value).toBeFalsy();
    expect(seen.at(-1)).toEqual([undefined, ""]);
  });

  it("paints the fill with partial glyphs and the ASCII fallback", async () => {
    const block = await mount(
      h(ProgressBar, { "aria-label": "B", value: 33, barWidth: 10, locale: "en-US" }),
    );
    expect(block.frame()).toContain("███");
    expect(block.frame()).toContain("▎");
    const ascii = await mount(
      h(ProgressBar, { "aria-label": "A", value: 30, barWidth: 10, glyphs: "ascii" }),
    );
    expect(ascii.frame()).toContain("###-------");
  });

  it("className and style functions receive the render values", async () => {
    let received: unknown;
    await mount(
      h(ProgressBar, {
        "aria-label": "R",
        value: 10,
        className: (values) => ((received = values.percentage), "flex"),
      }),
    );
    expect(received).toBe(10);
  });

  it("survives rapid value updates", async () => {
    const view = await mount(h(ProgressBar, { "aria-label": "U", value: 0, locale: "en-US" }));
    for (let value = 0; value <= 100; value += 7) {
      await view.rerender(h(ProgressBar, { "aria-label": "U", value, locale: "en-US" }));
    }
    await view.rerender(h(ProgressBar, { "aria-label": "U", value: 100, locale: "en-US" }));
    expect(node(view)?.value).toBe("100%");
  });
});
