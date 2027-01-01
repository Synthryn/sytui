import type { NativeGeometryHitRegion, NativeGeometryRect } from "../host/index.ts";
import { elementRecord } from "./elements.ts";
import {
  idOf,
  isPageElement,
  type Instance,
  type Page,
  type PageElement,
} from "./elements-tree.ts";
import { holdersOf } from "./query-text.ts";
import { PageStyles } from "./styles.ts";
import type { ElementQuery, ElementRecord } from "./schema.ts";

/** The elements `query` asks for, in page order, each read when it is taken. */
export function* queryElements(page: Page, query: ElementQuery): Generator<ElementRecord> {
  const { limit } = query;
  const styles = new PageStyles(page);
  const record = (element: PageElement): ElementRecord =>
    elementRecord(page, styles, element, query.styles);
  if (query.at !== null) {
    const element = topmost(page, query.at);
    if (element !== undefined) yield { ...record(element), pointer: pressAt(page, query.at) };
    return;
  }
  const wanted = (["testId", "role", "name"] as const).filter((field) => query[field] !== null);
  if (wanted.length === 0) {
    for (const element of candidates(page, query).slice(0, limit)) yield record(element);
    return;
  }
  let found = 0;
  for (const element of page.elements) {
    if (found >= limit) return;
    if (!mayMatch(page, element, query)) continue;
    const one = record(element);
    // What is compared is what an answer shows: a question about hidden text finds nothing.
    if (!wanted.every((field) => one[field] === query[field])) continue;
    found += 1;
    yield one;
  }
}

function candidates(page: Page, { id, text }: ElementQuery): readonly PageElement[] {
  if (id !== null) return page.elements.filter((element) => element.id === id);
  return text === null ? page.elements : holdersOf(page, text);
}

/** Leaves out at no cost what has no such field at all. */
function mayMatch(
  { view, accessibility }: Page,
  { id, instance }: PageElement,
  query: ElementQuery,
) {
  if (query.testId !== null) return view.direct.testIdOf(instance.handle.node) !== undefined;
  return accessibility.has(id);
}

const contains = (rect: NativeGeometryRect, column: number, row: number): boolean =>
  column >= rect.column &&
  column < rect.column + rect.width &&
  row >= rect.row &&
  row < rect.row + rect.height;

function covers({ rect, clipRect, parts }: NativeGeometryHitRegion, column: number, row: number) {
  if (!contains(rect, column, row)) return false;
  if (clipRect !== null && !contains(clipRect, column, row)) return false;
  return (
    parts === undefined ||
    parts.length === 0 ||
    parts.some((part) => contains(part, column - rect.column, row - rect.row))
  );
}

/** The element drawn last over a cell, whether or not it takes the pointer. */
function topmost(page: Page, cell: NonNullable<ElementQuery["at"]>): PageElement | undefined {
  const { column, row } = cell;
  let top: NativeGeometryHitRegion | null = null;
  const shown = new Map(
    page.commit.geometry?.placements.map(({ node, clippedRect }) => [node, clippedRect]),
  );
  for (const region of page.commit.geometry?.hitRegions ?? []) {
    if (!region.visible || (top !== null && region.paintOrder < top.paintOrder)) continue;
    if (!covers(region, column, row)) continue;
    // A region can be larger than what is drawn, so that a small button is easier to hit.
    const drawn = shown.get(region.target.node);
    if (drawn !== undefined && drawn !== null && contains(drawn, column, row)) top = region;
  }
  return top === null ? undefined : elementAround(page, BigInt(top.target.node));
}

/** The element `node` belongs to: raw text has a node of its own. */
function elementAround(page: Page, node: bigint): PageElement | undefined {
  let instance: Instance | null = page.view.direct.elementOf(node) ?? null;
  while (instance !== null && !isPageElement(instance)) instance = instance.parent;
  return instance === null ? undefined : page.byId.get(idOf(instance));
}

/** What a press at a cell goes to, as the app itself tells; null where it does not. */
function pressAt(
  page: Page,
  { column, row }: NonNullable<ElementQuery["at"]>,
): ElementRecord["pointer"] {
  const receiver = page.view.direct.events.pressReceiver?.(column, row);
  if (receiver === undefined) return null;
  if (receiver === null) return { id: null };
  const element = elementAround(page, receiver);
  // Not on the page: the element inspector lies over the cell, or the element is gone already.
  return element === undefined ? null : { id: element.id };
}
