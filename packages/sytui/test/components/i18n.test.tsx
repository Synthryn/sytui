import { isDeepStrictEqual } from "node:util";
import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Checkbox } from "../../src/components/checkbox/index.ts";
import { Switch } from "../../src/components/switch/index.ts";
import { Group } from "../../src/components/group/group.ts";
import { Markdown } from "../../src/components/markdown/index.ts";
import { Chart } from "../../src/components/chart/index.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { TextField } from "../../src/components/text-field/index.ts";
import { TextArea } from "../../src/components/text-area/index.ts";
import { Meter } from "../../src/components/meter/index.ts";
import { NumberField } from "../../src/components/number-field/index.ts";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { Radio, RadioGroup } from "../../src/components/radio-group/index.ts";
import { Slider, SliderThumb, SliderTrack } from "../../src/components/slider/index.ts";
import { Toolbar } from "../../src/components/toolbar/index.ts";
import { I18nProvider, directionOf, useLocale } from "../../src/components/shared/i18n.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { find } from "./centering-support.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const within = (locale: string, child: ReactElement): ReactElement =>
  h(I18nProvider, { locale }, child);

const spin = (view: Mounted) => {
  const node = view.accessibility().nodes.find((entry) => entry.role === "spinbutton");
  if (node === undefined) throw new Error("no spinbutton");
  return node;
};

const amount = (props: object = {}): ReactElement =>
  h(
    NumberField,
    { "aria-label": "Amount", defaultValue: 1234.5, ...props },
    h(Group, null, h(Input)),
  );

const sliderValue = (view: Mounted): string | null =>
  view.accessibility().nodes.find((node) => node.role === "slider")?.value ?? null;

/** The first column of the thumb, which covers parts of two cells when it stands between them. */
const thumbColumn = (view: Mounted): number =>
  view
    .frame()
    .split("\n")
    .map((line) => line.search(/[▏▎▍▌▋▊▉█◆]/u))
    .find((column) => column >= 0) ?? -1;

const focusAfter = async (view: Mounted, keys: string): Promise<string | null | undefined> => {
  await view.user.keyboard(keys);
  return getFocused()?.id;
};

function Probe(): ReactElement {
  const { locale, direction } = useLocale();
  return h("text", null, `${locale}:${direction}`);
}

describe("directionOf", () => {
  it.each([
    ["en-US", "ltr"],
    ["de-DE", "ltr"],
    ["ar-EG", "rtl"],
    ["he", "rtl"],
    ["fa-IR", "rtl"],
    ["az-Arab", "rtl"],
    ["sr-Latn", "ltr"],
    ["not a locale", "ltr"],
  ])("%s is %s", (locale, expected) => {
    expect(directionOf(locale)).toBe(expected);
  });
});

describe("I18nProvider", () => {
  afterEach(unmountAll);

  it("defaults to en-US left to right and follows the nearest provider", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h(Probe),
        within(
          "ar-EG",
          h("view", { className: "flex flex-col" }, h(Probe), within("de-DE", h(Probe))),
        ),
      ),
    );
    expect(view.queryByText("en-US:ltr")).not.toBeNull();
    expect(view.queryByText("ar-EG:rtl")).not.toBeNull();
    expect(view.queryByText("de-DE:ltr")).not.toBeNull();
  });

  it("formats a NumberField for the provider's locale, and the prop overrides it", async () => {
    const view = await mount(within("de-DE", amount()));
    expect(spin(view).value).toBe("1.234,5");
    await view.rerender(within("de-DE", amount({ locale: "en-US" })));
    expect(spin(view).value).toBe("1,234.5");
  });

  it("parses typed text for the provider's locale", async () => {
    const changes: number[] = [];
    const view = await mount(
      within(
        "de-DE",
        amount({ defaultValue: undefined, onChange: (n: number) => changes.push(n) }),
      ),
    );
    await view.user.keyboard("{Tab}");
    await view.user.type("2,5");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([2.5]);
  });

  it("switches locale without remounting", async () => {
    const view = await mount(within("en-US", amount()));
    await view.user.keyboard("{Tab}");
    const focused = getFocused();
    expect(spin(view).value).toBe("1,234.5");
    await view.rerender(within("de-DE", amount()));
    expect(spin(view).value).toBe("1.234,5");
    expect(getFocused()).toBe(focused);
  });

  it("formats Slider, ProgressBar and Meter value text", async () => {
    const view = await mount(
      within(
        "de-DE",
        h(
          "view",
          { className: "flex flex-col" },
          h(
            Slider,
            { "aria-label": "S", defaultValue: 1234.5, maxValue: 5000, step: 0.5 },
            h(SliderTrack, null, h(SliderThumb)),
          ),
          h(ProgressBar, {
            "aria-label": "P",
            value: 1234.5,
            maxValue: 5000,
            formatOptions: { style: "decimal" },
          }),
          h(Meter, {
            "aria-label": "M",
            value: 1234.5,
            maxValue: 5000,
            formatOptions: { style: "decimal" },
          }),
        ),
      ),
    );
    expect(sliderValue(view)).toBe("1.234,5");
    const texts = view
      .accessibility()
      .nodes.filter((node) => ["progressbar", "meter"].includes(node.role))
      .map((node) => node.value);
    expect(texts).toEqual(["1.234,5", "1.234,5"]);
  });
});

const bar = (locale: string): ReactElement =>
  within(
    locale,
    h(ProgressBar, { "aria-label": "P", value: 25, formatOptions: { style: "decimal" } }),
  );

const toolbar = (locale: string): ReactElement =>
  within(
    locale,
    h(
      Toolbar,
      { "aria-label": "T" },
      ...["a", "b", "c"].map((id) => h(Button, { id, key: id }, id)),
    ),
  );

const slider = (locale: string): ReactElement =>
  within(
    locale,
    h(
      Slider,
      { "aria-label": "Volume", defaultValue: 50, step: 10 },
      h(SliderTrack, null, h(SliderThumb)),
    ),
  );

describe("right-to-left", () => {
  afterEach(unmountAll);

  it("a Slider's ArrowLeft increases and ArrowRight decreases", async () => {
    const view = await mount(slider("he"), { columns: 40, rows: 4 });
    await view.user.keyboard("{Tab}{ArrowLeft}");
    expect(sliderValue(view)).toBe("60");
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(sliderValue(view)).toBe("40");
    await view.user.keyboard("{ArrowUp}");
    expect(sliderValue(view)).toBe("50");
  });

  it("a Slider's thumb sits mirrored, and a locale switch moves it without remounting", async () => {
    const view = await mount(slider("en-US"), { columns: 40, rows: 4 });
    await view.user.keyboard("{Tab}");
    const ltr = thumbColumn(view);
    expect(ltr).toBeGreaterThan(10);
    await view.rerender(slider("he"));
    expect(thumbColumn(view)).toBeGreaterThan(10);
    await view.user.keyboard("{End}");
    expect(thumbColumn(view)).toBe(0);
    await view.rerender(slider("en-US"));
    expect(thumbColumn(view)).toBeGreaterThan(30);
  });

  it("a Toolbar's ArrowLeft moves forward and ArrowRight backward", async () => {
    const view = await mount(toolbar("he"));
    expect(await focusAfter(view, "{Tab}")).toBe("a");
    expect(await focusAfter(view, "{ArrowLeft}")).toBe("b");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("a");
    expect(await focusAfter(view, "{ArrowRight}")).toBe("c");
    await view.rerender(toolbar("en-US"));
    expect(await focusAfter(view, "{ArrowRight}")).toBe("a");
  });

  it("a vertical Toolbar keeps Up and Down", async () => {
    const view = await mount(
      within(
        "ar",
        h(
          Toolbar,
          { "aria-label": "T", orientation: "vertical" },
          ...["a", "b"].map((id) => h(Button, { id, key: id }, id)),
        ),
      ),
    );
    expect(await focusAfter(view, "{Tab}")).toBe("a");
    expect(await focusAfter(view, "{ArrowDown}")).toBe("b");
  });

  it("a RadioGroup's ArrowLeft selects the next radio", async () => {
    const view = await mount(
      within(
        "ar",
        h(
          RadioGroup,
          { "aria-label": "R", defaultValue: "a", orientation: "horizontal" },
          ...["a", "b", "c"].map((id) => h(Radio, { id, key: id, value: id }, id)),
        ),
      ),
    );
    await view.user.keyboard("{Tab}{ArrowLeft}");
    expect(getFocused()?.id).toBe("b");
    view.getByRole("radio", { name: "b" });
    await view.user.keyboard("{ArrowRight}{ArrowRight}");
    expect(getFocused()?.id).toBe("c");
  });

  it("a ProgressBar fills from the right", async () => {
    const view = await mount(bar("en-US"), { columns: 40, rows: 3 });
    const row = (): string =>
      view
        .frame()
        .split("\n")
        .filter((line) => line.includes("█"))
        .join("");
    expect(row().indexOf("█")).toBe(0);
    await view.rerender(bar("ar"));
    // 25% of the 20-cell bar, which stands at the right: the five cells nearest that edge.
    expect([row().indexOf("█"), row().lastIndexOf("█")]).toEqual([35, 39]);
  });
});

const labelsOf = (view: Mounted): string =>
  view
    .frame()
    .split("\n")
    .filter((line) => line.includes("a") && line.includes("c"))
    .join("")
    .replace(/\s+/gu, "");

describe("layout mirroring", () => {
  afterEach(unmountAll);

  it.each([
    [
      "Toolbar",
      (locale: string) =>
        within(
          locale,
          h(
            Toolbar,
            { "aria-label": "T" },
            ...["a", "b", "c"].map((id) => h("text", { key: id }, id)),
          ),
        ),
    ],
    [
      "RadioGroup",
      (locale: string) =>
        within(
          locale,
          h(
            RadioGroup,
            { "aria-label": "R", orientation: "horizontal" },
            ...["a", "b", "c"].map((id) => h(Radio, { key: id, value: id }, id)),
          ),
        ),
    ],
  ])("%s lays a horizontal row out right to left", async (_name, make) => {
    const view = await mount(make("en-US"), { columns: 40, rows: 3 });
    expect(labelsOf(view).replace(/[^a-c]/gu, "")).toBe("abc");
    await view.rerender(make("ar"));
    expect(labelsOf(view).replace(/[^a-c]/gu, "")).toBe("cba");
  });
});

const logicalRow = (name: string): ReactElement =>
  h("view", { className: "flex flex-col w-[12ch]" }, h("text", { className: name }, "ab"));

const radios = (locale: string): ReactElement =>
  within(
    locale,
    h(
      RadioGroup,
      { "aria-label": "R", orientation: "horizontal" },
      ...["one", "two", "six"].map((id) => h(Radio, { id, key: id, value: id }, id)),
    ),
  );

describe("a selection control in a right-to-left locale", () => {
  afterEach(unmountAll);

  it("selects the radio drawn under a press, before and after the locale changes", async () => {
    const view = await mount(radios("he"), { columns: 40, rows: 3 });
    expect(find(view, "one").column).toBeGreaterThan(find(view, "six").column);
    await view.user.pointer(find(view, "six"));
    view.getByRole("radio", { name: "six", checked: true });

    await view.rerender(radios("en-US"));
    expect(find(view, "one").column).toBeLessThan(find(view, "six").column);
    await view.user.pointer(find(view, "one"));
    view.getByRole("radio", { name: "one", checked: true });
  });

  it.each([
    ["checkbox", h(Checkbox, null, "Label")],
    ["switch", h(Switch, null, "Label")],
    ["radio", h(RadioGroup, { "aria-label": "R" }, h(Radio, { value: "a" }, "Label"))],
  ])("puts the box of a %s at the right of its label", async (_name, control) => {
    const view = await mount(within("ar-EG", control), { columns: 20, rows: 3 });

    expect(view.frame().split("\n")[0]?.trimEnd()).toMatch(/^ *Label \S/u);
  });
});

/** Every cell of `element` in a view of 40 by 16 cells. */
async function drawnIn(locale: string, element: ReactElement) {
  const view = await mount(
    within(locale, h("view", { className: "flex flex-col w-full" }, element)),
    { columns: 40, rows: 16, painted: true },
  );
  return Array.from({ length: 16 }, (_row, row) =>
    Array.from({ length: 40 }, (_column, column) => {
      const { text, foreground, background } = view.cellAt(row, column);
      return { text, foreground, background };
    }),
  );
}

/** The columns between the left edge of a checked task box and its tick. */
async function tickIn(locale: string): Promise<number> {
  const [row = []] = await drawnIn(locale, h(Markdown, { source: "- [x] ab" }));
  const tick = row.findIndex(({ text }) => text === "✓");
  return (
    tick - row.findIndex(({ background }) => isDeepStrictEqual(background, row[tick]?.background))
  );
}

describe("what keeps its sides in a right-to-left locale", () => {
  afterEach(unmountAll);

  it("draws the axes and the plot of a chart as in English", async () => {
    const chart = h(Chart, {
      label: "Load",
      width: 40,
      height: 10,
      showAxes: true,
      points: [
        { id: "a", label: "Mon", value: 1 },
        { id: "b", label: "Tue", value: 4 },
      ],
    });
    expect(await drawnIn("he-IL", chart)).toEqual(await drawnIn("en-US", chart));
  });

  it("puts the tick of a task box where English has it", async () => {
    expect(await tickIn("he-IL")).toBe(await tickIn("en-US"));
  });

  it("puts both halves of a slider thumb on their own sides", async () => {
    const [row = []] = await drawnIn(
      "he-IL",
      h(
        "view",
        { className: "flex flex-col w-[20ch]" },
        h(Slider, { "aria-label": "S", defaultValue: 40 }, h(SliderTrack, null, h(SliderThumb))),
      ),
    );
    const [left, right, ...others] = row.filter(({ text }) => /[▏▎▍▌▋▊▉]/u.test(text));
    expect(others).toEqual([]);
    // The left cell shows the thumb behind its glyph, the right one in it.
    expect(left?.background).toBeDefined();
    expect(left?.background).toEqual(right?.foreground);
    expect(left?.background).not.toEqual(right?.background);
  });
});

describe("a field in a right-to-left locale", () => {
  afterEach(unmountAll);

  const fields = {
    input: h("input", { "aria-label": "F", defaultValue: "abcdef", className: "w-[20ch]" }),
    Input: h(TextField, { "aria-label": "F", defaultValue: "abcdef" }, h(Input)),
    TextArea: h(TextField, { "aria-label": "F", defaultValue: "abcdef" }, h(TextArea)),
  };

  it.each([
    ["en-US", "input", 0],
    ["en-US", "Input", 0],
    ["en-US", "TextArea", 0],
    ["he-IL", "input", -1],
    ["he-IL", "Input", -1],
    ["he-IL", "TextArea", -1],
  ] as const)(
    "in %s keeps the text of an %s in place and types where it is pressed",
    async (locale, name, moved) => {
      const view = await mount(
        within(locale, h("view", { className: "flex flex-col w-[30ch]" }, fields[name])),
        { columns: 30, rows: 8, painted: true },
      );
      const { row, column } = find(view, "abcdef");
      await view.user.pointer({ row, column: column + 2 });
      expect(find(view, "abcdef")).toEqual({ row, column });
      expect(view.cursor()).toMatchObject({ column: column + 2, row, visible: true });
      await view.user.type("X");
      expect(find(view, "abXcdef")).toEqual({ row, column: column + moved });
      await view.user.keyboard("{End}");
      expect(view.cursor()).toMatchObject({ column: column + moved + 7, row, visible: true });
    },
  );

  // The letters of "אבג" stand from the right: its start is at the right end of what is drawn.
  it.each([
    ["the free cell at the right", 19, "Xאבג"],
    ["the blanks at the left", 2, "אבגX"],
  ])("types at the end of the text that %s is beside", async (_name, column, typed) => {
    const values: string[] = [];
    const view = await mount(
      within(
        "he-IL",
        h("input", {
          "aria-label": "F",
          className: "w-[20ch]",
          defaultValue: "אבג",
          onChange: (value: string) => values.push(value),
        }),
      ),
      { columns: 20, rows: 2, painted: true },
    );
    await view.user.pointer({ row: 0, column });
    await view.user.type("X");
    expect(values).toEqual([typed]);
  });

  it("shows the caret of an empty field where the text will start", async () => {
    const field = h("input", { "aria-label": "F", className: "w-[20ch]" });
    const view = await mount(
      within("he-IL", h("view", { className: "flex flex-col w-[20ch]" }, field)),
      { columns: 20, rows: 2, painted: true },
    );
    await view.user.keyboard("{Tab}");
    expect(view.cursor()).toMatchObject({ column: 19, row: 0, visible: true });
    await view.user.type("a");
    expect(find(view, "a").column).toBe(18);
  });
});

describe("logical edges and alignment", () => {
  afterEach(unmountAll);

  it.each([
    ["en-US", "ps-[2ch]", "  ab"],
    ["ar-EG", "ps-[2ch]", "        ab"],
    ["ar-EG", "pe-[2ch]", "          ab"],
    ["ar-EG", "ps-[2ch] text-left", "ab"],
    ["en-US", "text-end", "          ab"],
    ["ar-EG", "text-end", "ab"],
    ["ar-EG", "text-start", "          ab"],
  ])("resolves %s %s by the reading direction", async (locale, name, first) => {
    const view = await mount(within(locale, logicalRow(name)), { columns: 20, rows: 3 });

    expect(view.frame().split("\n")[0]?.trimEnd()).toBe(first);
  });

  it("follows a locale that changes under a mounted app", async () => {
    const view = await mount(within("en-US", logicalRow("ps-[2ch]")), { columns: 20, rows: 3 });
    await view.rerender(within("ar-EG", logicalRow("ps-[2ch]")));

    expect(view.frame().split("\n")[0]?.trimEnd()).toBe("        ab");
  });
});
