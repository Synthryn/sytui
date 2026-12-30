import { createRef, type ReactElement, type ReactNode, type Ref } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TextArea } from "../src/components/text-area/index.ts";
import { Image } from "../src/components/image/index.ts";
import type { DirectHandle } from "../src/react/index.ts";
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

type Sized = (props: { of: Ref<DirectHandle>; className: string }) => ReactElement;

const BOXES: readonly (readonly [string, Sized])[] = [
  ["an input", ({ of, className }) => <input ref={of} className={className} value="a" />],
  ["a text area", ({ of, className }) => <textarea ref={of} className={className} value="a" />],
  [
    "an inline block",
    ({ of, className }) => (
      <div ref={of} className={`inline-block ${className}`}>
        a
      </div>
    ),
  ],
  [
    "an inline flex box",
    ({ of, className }) => (
      <div ref={of} className={`inline-flex ${className}`}>
        a
      </div>
    ),
  ],
];

const BoundedImage: Sized = ({ of, className }) => (
  <Image
    ref={of}
    alt="a"
    bounds={{ columns: 4, rows: 3 }}
    className={`inline-block ${className}`}
  />
);

/** The rows of `Box` after a word in a block of `height`. */
async function heightOf(Box: Sized, className: string, height: string): Promise<number | null> {
  const box = createRef<DirectHandle>();
  await mount(
    <div style={{ height }}>
      ab <Box of={box} className={className} />
    </div>,
    { columns: 40, rows: 12 },
  );
  return box.current?.getRect()?.height ?? null;
}

describe("a box on a line of a block", () => {
  afterEach(unmountAll);

  // Boxes with one row of content.
  describe.each(BOXES)("%s", (_name, Box) => {
    it.each([
      ["h-full", 8, 1],
      ["h-1/2", 4, 1],
      ["min-h-3/4", 6, 1],
      ["h-[6lh] max-h-1/2", 4, 6],
      ["h-[calc(100%-3lh)]", 5, 1],
    ])("%s is %i rows of eight, and %i where the content sets them", async (name, of8, own) => {
      expect(await heightOf(Box, name, "8lh")).toBe(of8);
      expect(await heightOf(Box, name, "auto")).toBe(own);
    });
  });

  // `bounds` gives an image its height; the limits of its class still hold.
  it.each([
    ["min-h-3/4", 6, 3],
    ["max-h-1/4", 2, 3],
  ])("an image with %s is %i rows of eight, and %i of its own", async (name, of8, own) => {
    expect(await heightOf(BoundedImage, name, "8lh")).toBe(of8);
    expect(await heightOf(BoundedImage, name, "auto")).toBe(own);
  });
});
