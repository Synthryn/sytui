import { isInlineTag } from "../react/direct/html.ts";
import { at } from "../runtime/indexed.ts";
import { fieldValue } from "./elements.ts";
import { WITHHELD } from "./elements-text.ts";
import { isPageElement, type Instance, type Page, type PageElement } from "./elements-tree.ts";

/**
 * How much around a find that runs over several pieces is looked at again: with the longest request
 * between, no more than is shown of one text.
 */
const AROUND = 3000;

interface Range {
  readonly start: number;
  readonly end: number;
}

/** A piece of text written directly in an element. */
const isRaw = (instance: Instance): boolean => !isPageElement(instance) && instance.text !== null;

/** One space for each run of blanks, as a reader of the page sees them. */
const spaced = (text: string): string => text.replace(/\s+/gu, " ");

/**
 * The text of the whole page in one string, each piece cleaned once, and where in it each element
 * stands. A space stands where a block begins or ends.
 */
class PageText {
  readonly #page: Page;
  readonly #chunks: string[] = [];
  #length = 0;
  #blank = true;
  readonly ranges = new Map<Instance, Range>();
  /** Where each piece starts, in order. */
  readonly pieces: number[] = [];

  constructor(page: Page) {
    this.#page = page;
    const roots = new Set<Instance>();
    for (const { instance, parent } of page.elements) {
      if (parent !== null) continue;
      let top = instance;
      while (top.parent !== null) top = top.parent;
      roots.add(top);
    }
    for (const root of roots) {
      this.#read(root);
      this.#add(" ");
    }
  }

  all(): string {
    return this.#chunks.join("");
  }

  #add(text: string): void {
    const line = spaced(text);
    const added = this.#blank && line.startsWith(" ") ? line.slice(1) : line;
    if (added === "") return;
    this.pieces.push(this.#length);
    this.#chunks.push(added);
    this.#length += added.length;
    this.#blank = added.endsWith(" ");
  }

  #read(instance: Instance): void {
    if (instance.hidden) return;
    const start = this.#length;
    if (instance.kind === "input") {
      this.#add(this.#page.cleanStart(fieldValue(this.#page, instance) ?? ""));
    } else {
      this.#readInside(instance);
    }
    this.ranges.set(instance, { start, end: this.#length });
  }

  #readInside(instance: Instance): void {
    const { cleanStart: clean } = this.#page;
    const raw = instance.children.filter((child) => isRaw(child) && !child.hidden);
    const texts = [instance, ...raw].map(({ text }) => text ?? "").filter((text) => text !== "");
    const own = texts.join("");
    const shown = clean(own);
    // Pieces that are a secret only together are left out together, as an answer leaves them out.
    const isWhole = texts.length > 1 && shown !== own && shown.includes(WITHHELD);
    const piece = (text: string): string => {
      if (isWhole) return "";
      if (shown === own) return text;
      return texts.length === 1 ? shown : clean(text);
    };
    if (isWhole) this.#add(shown);
    if (instance.text !== null) this.#add(piece(instance.text));
    for (const child of instance.children) {
      if (isRaw(child)) {
        if (!child.hidden) this.#add(piece(child.text ?? ""));
        continue;
      }
      const isBlock = isPageElement(child) && !isInlineTag(child.tag);
      if (isBlock) this.#add(" ");
      this.#read(child);
      if (isBlock) this.#add(" ");
    }
  }
}

/** The index of the first of the sorted `values` that is `least` or more. */
function firstFrom(values: readonly number[], least: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(values, middle) < least) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Where `wanted` stands in `text`. */
function findsOf(text: string, wanted: string): number[] {
  const finds: number[] = [];
  for (let from = text.indexOf(wanted); from >= 0; from = text.indexOf(wanted, from + 1)) {
    finds.push(from);
  }
  return finds;
}

/** The innermost elements whose text, with what is inside them, contains `wanted`. */
export function holdersOf(page: Page, wanted: string): readonly PageElement[] {
  const text = spaced(wanted).trim();
  if (text === "") return [];
  const read = new PageText(page);
  const all = read.all();
  const finds = findsOf(all, text);
  if (finds.length === 0) return [];

  /** Whether a find in `range` still stands when the pieces it runs over are cleaned as one. */
  const isShown = (find: number, { start, end }: Range): boolean => {
    const last = find + text.length;
    const next = read.pieces[firstFrom(read.pieces, find + 1)] ?? all.length;
    if (last <= next) return true;
    const around = all.slice(Math.max(start, find - AROUND), Math.min(end, last + AROUND));
    return spaced(page.clean(around)).includes(text);
  };

  const holders = new Set<PageElement>();
  const outer = new Set<PageElement>();
  const refused = new Set<number>();
  // Backwards, every element comes after what is inside it.
  for (let index = page.elements.length - 1; index >= 0; index -= 1) {
    const element = at(page.elements, index);
    const range = read.ranges.get(element.instance);
    if (range === undefined || outer.has(element)) continue;
    for (let next = firstFrom(finds, range.start); next < finds.length; next += 1) {
      const find = at(finds, next);
      if (find + text.length > range.end) break;
      if (refused.has(find)) continue;
      if (isShown(find, range)) {
        holders.add(element);
        break;
      }
      refused.add(find);
    }
    if (!holders.has(element)) continue;
    for (let up = element.parent; up !== null && !outer.has(up); up = up.parent) outer.add(up);
  }
  return page.elements.filter((element) => holders.has(element));
}
