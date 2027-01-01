import type { NativeGeometryPlacement, NativeGeometryRect } from "../host/index.ts";
import { clippedBy, isWhole, scrollOf, shownRect } from "./elements-clip.ts";
import { isMasked, ownText, type Instance, type Page, type PageElement } from "./elements-tree.ts";
import type { PageStyles } from "./styles.ts";
import { CONSOLE_VERSION, type ConsoleBox, type ElementRecord } from "./schema.ts";

const boxOf = ({ column, row, width, height }: NativeGeometryRect): ConsoleBox => ({
  column,
  row,
  width,
  height,
});

export function pixelsOf({ rect, pixelBox }: NativeGeometryPlacement): ElementRecord["pixels"] {
  if (pixelBox === undefined) return null;
  const { left, top, width, height, cellWidth, cellHeight } = pixelBox;
  return { x: rect.column * cellWidth + left, y: rect.row * cellHeight + top, width, height };
}

/** The number of the frame a page comes from. */
export const frameOf = ({ commit }: Pick<Page, "commit">): string =>
  commit.frame ?? commit.transaction;

/** Everything about one element of the page; its styles only where asked for. */
export function elementRecord(
  page: Page,
  styles: PageStyles,
  element: PageElement,
  withStyles: boolean,
): ElementRecord {
  const { view, accessibility, clean, cleanStart } = page;
  const { id, instance, placement } = element;
  const published = accessibility.get(id);
  const redacted = published?.redacted === true || isMasked(instance);
  const shown = shownRect(placement);
  const text = ownText(instance);
  const cleaned = (value: string | null | undefined): string | null =>
    value === null || value === undefined ? null : cleanStart(value);
  return {
    v: CONSOLE_VERSION,
    type: "element",
    frame: frameOf(page),
    id,
    parent: element.parent?.id ?? null,
    tag: clean(instance.tag),
    component: clean(instance.owner),
    testId: cleaned(view.direct.testIdOf(instance.handle.node)),
    role: cleaned(published?.role),
    name: cleaned(published?.name),
    text: cleaned(text),
    value: redacted ? null : cleaned(published?.value ?? fieldValue(page, instance)),
    redacted,
    state: published === undefined ? null : { ...published.state },
    focused: page.focused === id,
    box: boxOf(placement.rect),
    shown: shown === null ? null : boxOf(shown),
    // In cell layout the pixels of a box only say where the pointer meets it.
    pixels: view.pixelLayout ? pixelsOf(placement) : null,
    visibility: shown === null ? "hidden" : isWhole(placement.rect, shown) ? "visible" : "clipped",
    clippedBy: clippedBy(page, styles, element),
    scroll: scrollOf(styles, element),
    pointer: null,
    styles: withStyles ? styles.list(instance) : null,
    classes: withStyles ? styles.classes(instance) : null,
  };
}

/** What a text field holds that keeps its own value: the accessibility data has the app's only. */
export function fieldValue({ view }: Page, instance: Instance): string | null {
  if (instance.kind !== "input") return null;
  const field = view.direct.events.fields?.field(instance.handle.node);
  return field === undefined || field === null || field.masked ? null : field.value;
}
