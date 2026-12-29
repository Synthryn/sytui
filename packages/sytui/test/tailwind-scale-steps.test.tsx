// docs/tailwind-support.md says which steps of a scale look the same on character cells.
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { render } from "../src/testing.ts";

async function picture(className: string): Promise<string> {
  const view = await render(
    createElement(
      "div",
      { className: "flex flex-col items-start bg-black p-4" },
      createElement("div", { className: `${className} text-white` }, "xx"),
    ),
    { columns: 40, rows: 24 },
  );
  try {
    return view.ansi();
  } finally {
    await view.unmount();
  }
}

const bordered = (names: string): string[] => names.split(" ").map((name) => `border ${name}`);

describe("scale steps on cells", () => {
  it.each([
    ["border widths", "border border-2 border-4 border-8".split(" ")],
    ["ring widths", bordered("ring-1 ring ring-2 ring-4 ring-8")],
    ["shadow sizes", bordered("shadow-xs shadow-sm shadow shadow-md shadow-lg shadow-2xl")],
    ["radii", bordered("rounded-xs rounded rounded-lg rounded-3xl rounded-full")],
    ["one column of padding", bordered("px-0.5 px-1 px-2")],
    ["two columns of padding", bordered("px-3 px-4")],
    ["three columns of padding", bordered("px-5 px-6")],
    ["one row of padding", bordered("py-0.5 py-1 py-2 py-3 py-4 py-5")],
    ["two rows of padding", bordered("py-6 py-8")],
    ["three rows of padding", bordered("py-10 py-12")],
  ])("draws one picture for all %s", async (_name, classes) => {
    const pictures = new Set<string>();
    for (const className of classes) pictures.add(await picture(className));
    expect(pictures.size).toBe(1);
  });
});
