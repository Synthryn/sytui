import type { ReactElement, ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TextArea } from "../src/components/text-area/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const LINES = Array.from({ length: 8 }, (_, index) => `row${String(index + 1)}`);
const VALUE = LINES.join("\n");

/** The rows of a page with `field` in a block and a line of text after it. */
async function rowsOf(field: ReactNode, height?: string): Promise<string[]> {
  const page: ReactElement = (
    <div className="flex flex-col">
      <div {...(height === undefined ? {} : { style: { height } })}>{field}</div>
      <span>AFTER</span>
    </div>
  );
  const view = await mount(page, { columns: 30, rows: 14 });
  return view
    .frame()
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row !== "");
}

describe("a field in a block of three rows", () => {
  afterEach(unmountAll);

  it.each([
    ["h-full", 3],
    ["h-2/3", 2],
    ["max-h-full", 3],
    ["h-[calc(100%-1lh)]", 2],
    ["max-h-[calc(100%-2lh)]", 1],
    ["h-[2lh]", 2],
  ])("is as high as %s says and shows the lines at its caret", async (height, rows) => {
    const shown = [...LINES.slice(-rows), "AFTER"];
    const className = `${height} w-full`;
    expect(await rowsOf(<textarea className={className} value={VALUE} />, "3lh")).toEqual(shown);
    const component = <TextArea aria-label="a" className={() => className} value={VALUE} />;
    expect(await rowsOf(component, "3lh")).toEqual(shown);
  });

  it("is as high as its lines where the height of the block follows them", async () => {
    const field = <textarea className="h-full w-full" value={VALUE} />;
    expect(await rowsOf(field)).toEqual([...LINES, "AFTER"]);
  });
});
