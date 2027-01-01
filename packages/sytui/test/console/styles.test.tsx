import { afterEach, describe, expect, it } from "vitest";
import type { ElementRecord, ElementStyle } from "../../src/console/schema.ts";
import { cn } from "../../src/index.ts";
import { defaultTailwindCompiler } from "../../src/tailwind/default-compiler.ts";
import { closeApps, drawnOf, open } from "./page-app.tsx";

function styleOf(records: readonly ElementRecord[], property: string): ElementStyle | undefined {
  return records[0]?.styles?.find((style) => style.property === property);
}

const pair = (classes: string, same: string) => (
  <div className="flex flex-col items-start">
    <div data-testid="one" className={`h-4 ${classes}`}>
      text
    </div>
    <div data-testid="two" className={`h-4 ${same}`}>
      text
    </div>
    <p>last</p>
  </div>
);

describe("the class a style comes from", () => {
  afterEach(closeApps);

  // The engine draws the first column as it draws the last, which has the winner alone.
  it.each([
    // The place in the sheet decides, not the place in `className`.
    ["bg-red-500 bg-blue-500", "background-color", "bg-red-500", "bg-red-500"],
    ["bg-blue-500 bg-red-500", "background-color", "bg-red-500", "bg-red-500"],
    ["pl-8 p-4", "padding-left", "pl-8", "pl-8 py-4 pr-4"],
    ["pl-8 p-4", "padding-right", "p-4", "pl-8 py-4 pr-4"],
    ["bg-blue-500! bg-red-500", "background-color", "bg-blue-500!", "bg-blue-500"],
    ["bg-blue-500 hover:bg-red-500", "background-color", "bg-blue-500", "bg-blue-500"],
    ["bg-blue-500 sm:bg-red-500", "background-color", "bg-blue-500", "bg-blue-500"],
    ["bg-blue-500 max-sm:bg-red-500", "background-color", "max-sm:bg-red-500", "bg-red-500"],
    ["bg-blue-500 dark:bg-red-500", "background-color", "dark:bg-red-500", "bg-red-500"],
    ["bg-blue-500 first:bg-red-500", "background-color", "first:bg-red-500", "bg-red-500"],
    ["bg-blue-500 last:bg-red-500", "background-color", "bg-blue-500", "bg-blue-500"],
    ["font-bold font-normal", "font-weight", "font-normal", "font-normal"],
    ["w-20 w-40", "width", "w-40", "w-40"],
    // The engine refuses `inherit`, so the class below it counts.
    ["text-blue-500 text-inherit", "color", "text-blue-500", "text-blue-500"],
    [cn("bg-red-500 w-20", "bg-blue-500"), "background-color", "bg-blue-500", "bg-blue-500 w-20"],
  ])("%s: %s comes from %s", async (classes, property, from, same) => {
    const app = await open(pair(classes, same));
    expect(styleOf(app.list({ testId: "one", styles: true }), property)?.from).toBe(from);
    expect(drawnOf(app, "one")).toEqual(drawnOf(app, "two"));
  });

  it("follows the pointer, a group and a state of the element", async () => {
    const app = await open(
      <div className="group flex flex-col items-start" data-open="">
        <button data-testid="one" className="h-4 w-16 bg-blue-500 hover:bg-red-500">
          text
        </button>
        <div data-testid="two" className="h-4 w-16 bg-red-500">
          text
        </div>
        <div data-testid="three" className="bg-blue-500 group-data-open:bg-red-500">
          text
        </div>
        <button data-testid="four" disabled className="bg-blue-500 disabled:bg-red-500">
          text
        </button>
      </div>,
    );
    const colorOf = (testId: string) =>
      styleOf(app.list({ testId, styles: true }), "background-color")?.from;
    expect(colorOf("one")).toBe("bg-blue-500");
    expect(drawnOf(app, "one")).not.toEqual(drawnOf(app, "two"));
    await app.type("\u001B[<35;2;1M");
    expect(colorOf("one")).toBe("hover:bg-red-500");
    expect(drawnOf(app, "one")).toEqual(drawnOf(app, "two"));
    expect(colorOf("three")).toBe("group-data-open:bg-red-500");
    expect(colorOf("four")).toBe("disabled:bg-red-500");
  });

  it("is `style` for a value of the style prop and the class of the element around it", async () => {
    const { list } = await open(
      <div className="space-y-4">
        <p data-testid="one" className="bg-red-500" style={{ backgroundColor: "#00ff00" }}>
          one
        </p>
        <p>two</p>
      </div>,
    );
    const records = list({ testId: "one", styles: true });
    expect(styleOf(records, "background-color")).toEqual({
      property: "background-color",
      value: "#00ff00",
      computed: { kind: "color", text: "#00ff00" },
      from: "style",
    });
    expect(styleOf(records, "margin-bottom")?.from).toBe("space-y-4");
  });

  it("is null where it is not known for sure", async () => {
    const { list } = await open(
      <div>
        <div data-testid="written" className="text-blue-500 text-[color:lab(50%_40_59)]!">
          a value the engine may refuse
        </div>
        <div data-testid="mixed" className="shadow-md ring-2">
          one value from two classes
        </div>
      </div>,
    );
    expect(styleOf(list({ testId: "written", styles: true }), "color")?.from).toBeNull();
    expect(styleOf(list({ testId: "mixed", styles: true }), "box-shadow")?.from).toBeNull();
    expect(list({ testId: "mixed" })[0]?.styles).toBeNull();
  });

  it("shows no password written into a style", async () => {
    const { list } = await open(
      <div>
        <input type="password" aria-label="Password" defaultValue="hunter22" />
        <p className="before:content-['hunter22'] font-[hunter22]" style={{ color: "hunter22" }}>
          text
        </p>
      </div>,
    );
    expect(JSON.stringify(list({ styles: true }))).not.toContain("hunter22");
  });

  it("is told without compiling anything new", async () => {
    const classes = cn("bg-red-500 w-20", "bg-blue-500 w-24");
    const { list, view } = await open(<div data-testid="one" className={classes} />);
    const { stats } = await defaultTailwindCompiler();
    const before = { ...stats };
    expect(styleOf(list({ testId: "one", styles: true }), "width")?.from).toBe("w-24");
    const ids = list({ testId: "one" }).map(({ id }) => BigInt(id));
    expect(ids.flatMap((id) => view().direct.classRecords(id))).not.toEqual([]);
    const { stats: after } = await defaultTailwindCompiler();
    for (const field of ["builds", "generation", "candidates", "strings"] as const) {
      expect(after[field]).toBe(before[field]);
    }
  });
});
