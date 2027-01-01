import { describe, expect, it } from "vitest";
import { onlyDraws } from "../../src/console/client-svg.ts";

const svg = (inner: string): string => `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

describe("a picture an app sends", () => {
  it.each([
    "<rect fill=\"image-set('https://host/x' 1x)\"/>",
    "<rect fill=\"IMAGE-SET('https://host/x' 1x)\"/>",
    "<rect fill=\"-webkit-image-set('https://host/x' 1x)\"/>",
    "<rect fill=\"src('https://host/x')\"/>",
    "<rect fill=\"url('https://host/x')\"/>",
    '<rect fill="url(#a) url(//host/x)"/>',
    '<rect fill="rgb(1,2,url(//host/x))"/>',
    '<rect fill="var(--x)"/>',
    "<rect style=\"background-image:image-set('https://host/x' 1x)\"/>",
    '<rect style="fill:red"/>',
    '<g xml:base="https://host/"><rect fill="url(#a)"/></g>',
    '<rect filter="url(#a)"/>',
    '<g xmlns="http://www.w3.org/1999/xhtml"/>',
    '<image src="https://host/x"/>',
    '<use href="#a"/>',
  ])("is refused when it can name something outside itself: %s", (inner) => {
    expect(onlyDraws(svg(inner))).toBe(false);
  });

  it("is taken with every way to write a colour", () => {
    const colors = ["#ff0000", "rgb(95,135,175)", "RGB(1 2 3 / 50%)", "oklch(63.7% 0.237 25.331)"];
    const rects = colors.map((color) => `<rect rx="4" fill="${color}" stroke="none"/>`);

    expect(onlyDraws(svg(rects.join("")))).toBe(true);
  });
});
