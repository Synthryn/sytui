import { shownRect } from "./elements-clip.ts";
import { pixelsOf } from "./elements.ts";
import type { Page, PageElement } from "./elements-tree.ts";
import { PageStyles } from "./styles.ts";
import type { Resolved } from "./styles-cascade.ts";
import { scaled, tag, type Cell } from "./svg-tag.ts";

type Styles = ReadonlyMap<string, Resolved>;

/** A line whose colour is not known. */
const LINE = "#808080";
const COLOR =
  /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgba?|hsla?|oklab|oklch)\([\d\s.,%/a-z-]+\)|black|white)$/iu;
const VARIABLE = /^var\((--[\w-]+)\)$/u;

/** A colour a picture can name, with the theme's own value for a theme colour; null without one. */
function colorOf(page: Page, { instance }: PageElement, styles: Styles, name: string) {
  let value = styles.get(name)?.value.trim() ?? "";
  const variable = VARIABLE.exec(value)?.[1];
  if (variable !== undefined) {
    const defaults = page.view.direct
      .classRecords(instance.handle.node)
      .flatMap(({ customPropertyDefaults }) => customPropertyDefaults);
    value = defaults.find((one) => one.name === variable)?.value.trim() ?? "";
  }
  return COLOR.test(value) ? value : null;
}

function hasBorder(styles: Styles): boolean {
  const width = Number.parseFloat(styles.get("border-top-width")?.value ?? "0");
  return width > 0 && !/^(?:none|hidden)$/u.test(styles.get("border-top-style")?.value ?? "none");
}

function roundingOf(styles: Styles, height: number): number | null {
  const value = styles.get("border-top-left-radius")?.value ?? "0";
  if (/^0(?:px|rem)?$/u.test(value)) return null;
  return /infinity|9999/u.test(value) ? height / 2 : Math.min(4, height / 2);
}

/**
 * The grounds and frames of the elements, in page order. For a terminal that draws them as
 * graphics: the cells then hold none of them.
 */
export function boxes(page: Page, cell: Cell): string {
  const all = new PageStyles(page);
  const parts: string[] = [];
  for (const element of page.elements) {
    const { placement, instance, id } = element;
    const shown = shownRect(placement);
    const styles = shown === null ? null : all.of(instance);
    if (shown === null || styles === null) continue;
    const ground = colorOf(page, element, styles, "background-color");
    const border = hasBorder(styles);
    if (ground === null && !border) continue;
    const { rect } = placement;
    const exact = page.view.pixelLayout ? pixelsOf(placement) : null;
    const box = exact ?? scaled(rect, cell);
    const isWhole = shown.width === rect.width && shown.height === rect.height;
    const clip = `box-${id}`;
    if (!isWhole) {
      parts.push(
        `${tag("clipPath", { id: clip })}>${tag("rect", scaled(shown, cell))}/></clipPath>`,
      );
    }
    const inset = border ? 0.5 : 0;
    const attributes = {
      x: box.x + inset,
      y: box.y + inset,
      width: Math.max(0, box.width - 2 * inset),
      height: Math.max(0, box.height - 2 * inset),
      rx: roundingOf(styles, box.height),
      fill: ground ?? "none",
      stroke: border ? (colorOf(page, element, styles, "border-top-color") ?? LINE) : null,
      "clip-path": isWhole ? null : `url(#${clip})`,
    };
    parts.push(`${tag("rect", attributes)}/>`);
  }
  return parts.join("");
}
