import { shownRect } from "./elements-clip.ts";
import { pixelsOf } from "./elements.ts";
import type { Page } from "./elements-tree.ts";
import { ComputedReader, type Computed } from "./styles-computed.ts";
import { INK, scaled, tag, type Cell } from "./svg-tag.ts";

/** CSS pixels to the height of a cell. */
const CELL_PIXELS = 16;
/** The length of `#rrggbb`; a colour with alpha is longer. */
const OPAQUE = 7;
const DRAWN = ["opacity", "background-color", "border-top-style"];

/** A colour of the element; null where it has none or the terminal decides. */
function colorOf(used: Computed, property: string): string | null {
  const color = used(property);
  return color?.kind !== "color" || /^#.{6}00$/u.test(color.text) ? null : color.text;
}

const hasBorder = (used: Computed): boolean =>
  !["none", "hidden"].includes(used("border-top-style")?.text ?? "none");

function roundingOf(used: Computed, cell: Cell, height: number): number | null {
  const radius = used("border-top-left-radius");
  if (radius?.kind !== "length" || radius.pixels === null || radius.pixels <= 0) return null;
  return Math.min((radius.pixels * cell.height) / CELL_PIXELS, height / 2);
}

interface Boxes {
  readonly svg: string;
  /** The colours that cover what is under them. */
  readonly fills: ReadonlySet<string>;
}

/** Nothing is drawn: the cells hold all of it. */
export const NO_BOXES: Boxes = { svg: "", fills: new Set() };

/**
 * The grounds and frames of the elements, the lowest first. For a terminal that draws them as
 * graphics: the cells then hold only the grounds that fill them, and no frame.
 */
export function boxes(page: Page, cell: Cell): Boxes {
  const computed = new ComputedReader(page);
  const opacities = new Map<string, number>();
  const painted = new Map(
    page.commit.geometry?.hitRegions.map(({ target, paintOrder }) => [target.node, paintOrder]),
  );
  const fills = new Set<string>();
  const drawn: { readonly order: number; readonly svg: string }[] = [];
  let order = 0;
  for (const element of page.elements) {
    const { placement, instance, id } = element;
    order = painted.get(id) ?? order;
    const shown = shownRect(placement);
    if (shown === null) continue;
    const used = computed.of(instance, DRAWN);
    const own = used("opacity");
    const around = opacities.get(element.parent?.id ?? "") ?? 1;
    const opacity = around * (own?.kind === "number" ? own.number : 1);
    opacities.set(id, opacity);
    const ground = colorOf(used, "background-color");
    const border = hasBorder(used);
    if (ground === null && !border) continue;
    if (ground?.length === OPAQUE && opacity === 1) fills.add(ground);
    const { rect } = placement;
    const exact = page.view.pixelLayout ? pixelsOf(placement) : null;
    const box = exact ?? scaled(rect, cell);
    const isWhole = shown.width === rect.width && shown.height === rect.height;
    const clip = `box-${id}`;
    const inset = border ? 0.5 : 0;
    const attributes = {
      x: box.x + inset,
      y: box.y + inset,
      width: Math.max(0, box.width - 2 * inset),
      height: Math.max(0, box.height - 2 * inset),
      rx: roundingOf(used, cell, box.height),
      fill: ground ?? "none",
      stroke: border ? (colorOf(used, "border-top-color") ?? INK) : null,
      opacity: opacity === 1 ? null : opacity,
      "clip-path": isWhole ? null : `url(#${clip})`,
    };
    const cut = isWhole
      ? ""
      : `${tag("clipPath", { id: clip })}>${tag("rect", scaled(shown, cell))}/></clipPath>`;
    drawn.push({ order, svg: `${cut}${tag("rect", attributes)}/>` });
  }
  const sorted = drawn.toSorted((a, b) => a.order - b.order);
  return { svg: sorted.map(({ svg }) => svg).join(""), fills };
}
