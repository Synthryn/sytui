import { afterEach, describe, expect, it } from "vitest";
import { overlayElement } from "../../src/console/overlay-view.ts";
import type { Inspected } from "../../src/console/overlay-store.ts";
import type { ElementClass, ElementStyle } from "../../src/console/schema.ts";
import { closeApps, open } from "./page-app.tsx";
import { element } from "./start-support.ts";

const style = (
  property: string,
  value: string,
  from: string | null,
  computed: ElementStyle["computed"] = null,
): ElementStyle => ({ property, value, from, computed });

const WRITTEN = [
  style("align-items", "center", "items-center"),
  style("background-color", "var(--color-primary)", "bg-primary"),
  style("height", "calc(var(--spacing) * 8)", "h-8"),
];

const COMPUTED = [
  style("align-items", "center", "items-center", { kind: "keyword", text: "center" }),
  style("background-color", "var(--color-primary)", "bg-primary", {
    kind: "color",
    text: "#5b5bf0",
  }),
  style("height", "calc(var(--spacing) * 8)", "h-8", {
    kind: "length",
    text: "2 cells",
    cells: 2,
    pixels: null,
  }),
];

const nobody = (): void => undefined;

/** The rows of the overlay for an element with `styles`. */
async function shown(
  styles: readonly ElementStyle[],
  columns: number,
  rows = 24,
  graphics = false,
  classes: readonly ElementClass[] = [],
): Promise<readonly string[]> {
  const inspected: Inspected = {
    record: element({ name: "Pay", styles, classes }),
    cutter: null,
    grounds: [],
    columns,
    rows,
    scrolled: 0,
    graphics,
    ascii: false,
  };
  const store = { subscribe: () => nobody, snapshot: () => inspected };
  const { page } = await open(
    <>
      <main className="h-full w-full">text</main>
      {overlayElement(store, { mark: nobody, panel: nobody }, nobody)}
    </>,
    { columns, rows },
  );
  return page.screen({ kind: "screen", svg: false })?.text ?? [];
}

/** Where each of `words` begins, in the first row that has it. */
const starts = (rows: readonly string[], words: readonly string[]): readonly number[] =>
  words.map((word) => rows.find((row) => row.includes(word))?.indexOf(word) ?? -1);

const PROPERTIES = ["align-items", "background-color", "height"];
const CLASSES = ["items-center", "bg-primary", "h-8"];

describe("the styles in the element inspector", () => {
  afterEach(closeApps);

  it("stand in three columns beside the fields, with what the engine uses first", async () => {
    const rows = await shown(COMPUTED, 80);

    const [property = -1] = starts(rows, PROPERTIES);
    expect(property).toBeGreaterThan(20);
    expect(starts(rows, PROPERTIES)).toEqual([property, property, property]);
    const value = property + "background-color".length + 2;
    expect(starts(rows, ["center ", "#5b5bf0", "2 cells"])).toEqual([value, value, value]);
    const [from = -1] = starts(rows, CLASSES);
    expect(from).toBeGreaterThan(value + "2 cells".length);
    expect(starts(rows, CLASSES)).toEqual([from, from, from]);
  });

  it("have what is written behind it where it differs and there is room", async () => {
    const rows = (await shown(COMPUTED, 120)).join("\n");

    expect(rows).toMatch(/ #5b5bf0 \(var\(--color-primary\)\) +bg-primary/u);
    expect(rows).toMatch(/ 2 cells \(calc\(var\(--spacing\) \* 8\)\) +h-8/u);
    expect(rows).toMatch(/ center +items-center/u);
  });

  it("keep the whole written value while the engine tells none", async () => {
    const rows = await shown(WRITTEN, 80);

    const values = ["center ", "var(--color-primary)", "calc(var(--spacing) * 8)"];
    const [value = -1] = starts(rows, values);
    expect(starts(rows, values)).toEqual([value, value, value]);
    const [from = -1] = starts(rows, CLASSES);
    expect(from).toBeGreaterThan(value);
    expect(starts(rows, CLASSES)).toEqual([from, from, from]);
  });

  it("have each class below its value where the screen is narrow", async () => {
    const rows = await shown(WRITTEN, 40, 30);

    const at = rows.findIndex((row) => row.includes("align-items"));
    expect(rows.slice(at, at + 4)).toEqual([
      " align-items       center",
      "                   items-center",
      " background-color  var(--color-primary)",
      "                   bg-primary",
    ]);
  });

  it.each([80, 40])("are followed by the classes that lost, %i columns wide", async (columns) => {
    const rows = await shown(WRITTEN, columns, 30, false, [
      { name: "h-8", state: "applies", to: null, reason: null },
      { name: "h-4", state: "lost", to: "h-8", reason: null },
      { name: "p-4", state: "lost", to: null, reason: null },
      { name: "hover:h-2", state: "off", to: null, reason: null },
    ]);

    const at = rows.findIndex((row) => row.includes("h-4  lost to h-8"));
    expect(at).toBeGreaterThan(rows.findIndex((row) => row.includes(" height ")));
    expect(rows[at + 1]).toContain("p-4  lost to more than one class");
    expect(rows.join("\n")).not.toContain("hover:h-2");
  });

  it("leave room for letters wider than a cell where graphics draw them", async () => {
    const short = [style("height", "6lh", "h-[6lh]"), style("flex-wrap", "nowrap", "flex-nowrap")];
    const [cells = -1] = starts(await shown(short, 80), ["flex-nowrap"]);
    const [graphics = -1] = starts(await shown(short, 80, 24, true), ["flex-nowrap"]);
    expect(graphics).toBeGreaterThan(cells);
  });

  it.each([false, true])(
    "of a button stand beside its fields at 80 columns, graphics %s",
    async (graphics) => {
      const rows = await shown(
        [
          style("background-color", "var(--color-primary)", "bg-primary", {
            kind: "color",
            text: "#5b5bf0",
          }),
          style("box-shadow", `0 1px 2px ${"0 1px 2px ".repeat(12)}`, "shadow-lg"),
          style("color", "var(--color-primary-foreground)", "text-primary-foreground", {
            kind: "color",
            text: "#ffffff",
          }),
          style("display", "inline-flex", "inline-flex", { kind: "keyword", text: "inline-flex" }),
          style("justify-content", "center", "justify-center", { kind: "keyword", text: "center" }),
        ],
        80,
        24,
        graphics,
      );

      expect(rows.find((row) => row.includes(" box "))).toMatch(/ #5b5bf0 +bg-primary$/u);
      expect(rows.find((row) => row.includes("box-shadow"))).toMatch(/… +shadow-lg$/u);
      expect(rows.find((row) => row.includes("#ffffff"))).toMatch(/ text-primary.*…$/u);
    },
  );

  it("cut a value that is longer than any other before the classes", async () => {
    const shadow = `0 1px 2px ${"0 1px 2px ".repeat(12)}`;
    const rows = await shown([...WRITTEN, style("box-shadow", shadow, "shadow-lg")], 80);

    const [from = -1] = starts(rows, CLASSES);
    expect(starts(rows, [...CLASSES, "shadow-lg"])).toEqual([from, from, from, from]);
    expect(rows.find((row) => row.includes("shadow-lg"))).toMatch(
      /^ box-shadow +0 1px 2px .*… +shadow-lg$/u,
    );
  });

  it("leave clear gaps between the keys at the bottom", async () => {
    expect((await shown(WRITTEN, 80)).at(-1)).toBe(
      " ↑ around  ↓ inside  ←→ beside  Tab next  Esc close",
    );
  });
});
