import { createElement, Fragment, type ReactElement } from "react";
import type { MarkdownNode, MarkupProvider } from "../../jsx/index.ts";
import { isWithin, NONE, rest, sum } from "../../react/direct/amounts.ts";
import type { Amounts } from "../../react/direct/load.ts";
import type { RoomSharing } from "../../react/direct/room-sharing.ts";
import { MarkdownCosts } from "./markdown-cost.ts";
import { renderBlock, type MarkdownRenderOptions } from "./markdown-render.ts";
import { lineStart } from "./markdown-stream.ts";

/** Blocks per keyed run: an unchanged run is one element React skips without visiting its blocks. */
const CHUNK = 64;
/** Where a block that is too long is cut is first looked for in this many characters. */
const FIRST_CUT = 256;
/** It is found to this many characters, or to this part of what is shown. */
const CUT_CHARACTERS = 32;
const CUT_PART = 1 / 16;

interface Run {
  readonly first: number;
  readonly nodes: readonly MarkdownNode[];
  /** Where its last block ends in the source. */
  readonly end: number;
  readonly cost: Amounts;
}

/** The blocks that are drawn. */
export interface MarkdownPart {
  readonly elements: readonly ReactElement[];
  readonly held: Amounts;
  /** Where in the source they end. */
  readonly end: number;
}

interface Cut extends Omit<MarkdownPart, "elements"> {
  readonly nodes: readonly MarkdownNode[];
}

/** Whether two option values are equal, so an inline literal does not drop the render cache. */
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([key, value]) => same(value, Reflect.get(right, key)))
  );
}

function sameRun(
  kept: Run,
  nodes: readonly MarkdownNode[],
  lo: number,
  hi: number,
  first: number,
): boolean {
  if (kept.first !== lo || kept.nodes.length !== hi - lo) return false;
  for (let index = lo; index < hi; index += 1) {
    if (kept.nodes[index - lo] !== nodes[index - first]) return false;
  }
  return true;
}

/** Where to cut `text` before `limit`: after a line, else after a word, else at the start. */
function cutBefore(text: string, limit: number): number {
  if (limit >= text.length) return text.length;
  const line = text.lastIndexOf("\n", limit - 1) + 1;
  return line > limit / 2 ? line : Math.max(line, text.lastIndexOf(" ", limit - 1) + 1);
}

/** A note in place of text, or after it, that says what is missing. */
export const noteOf = (text: string): ReactElement =>
  createElement("p", { className: "text-muted-foreground italic", "data-markdown": "cut" }, text);

/**
 * Blocks as elements, kept while the options stay the same so a closed block renders once.
 * Blocks sit in fixed runs of `CHUNK` (by position in the document), and a run whose blocks are the
 * same nodes keeps its element, so an update costs the changed runs and one entry per run rather
 * than one per block.
 */
export class MarkdownElements {
  readonly #sharing: RoomSharing;
  readonly #markup: MarkupProvider;
  #options: MarkdownRenderOptions | null = null;
  #used: MarkdownRenderOptions | null = null;
  #costs: MarkdownCosts | null = null;
  #blocks = new WeakMap<MarkdownNode, { readonly element: ReactElement; readonly cost: Amounts }>();
  #elements = new WeakMap<Run, ReactElement>();
  #runs = new Map<number, Run>();
  /** The run that a text is cut in. */
  #last: Run | null = null;
  #note: { readonly text: string; readonly cost: Amounts } | null = null;
  #cut: { readonly seen: string; readonly most: Amounts; readonly cut: Cut } | null = null;

  constructor(sharing: RoomSharing, markup: MarkupProvider) {
    this.#sharing = sharing;
    this.#markup = markup;
  }

  /** Takes the blocks to draw, the first of them at `first` in the document. Returns what they take. */
  take(nodes: readonly MarkdownNode[], first: number, options: MarkdownRenderOptions): Amounts {
    if (this.#options === null || !same(this.#options, options)) {
      this.#options = options;
      this.#used = { ...options, parts: new WeakMap() };
      this.#costs = new MarkdownCosts(this.#sharing, options);
      this.#blocks = new WeakMap();
      this.#runs.clear();
      this.#last = null;
      this.#cut = null;
    }
    const end = first + nodes.length;
    let need = NONE;
    for (let start = first - (first % CHUNK); start < end; start += CHUNK) {
      const lo = Math.max(start, first);
      const hi = Math.min(start + CHUNK, end);
      let run = this.#runs.get(start);
      if (run === undefined || !sameRun(run, nodes, lo, hi, first)) {
        run = this.#run(lo, nodes.slice(lo - first, hi - first));
        this.#runs.set(start, run);
      }
      need = sum(need, run.cost);
    }
    for (const start of this.#runs.keys()) {
      if (start + CHUNK <= first || start >= end) this.#runs.delete(start);
    }
    return need;
  }

  whole(need: Amounts): MarkdownPart {
    const elements = [...this.#inOrder()].map(([start, run]) => this.#element(start, run));
    return { elements, held: need, end: 0 };
  }

  /** As many blocks as take no more than `most`, and the beginning of the next one. */
  beginning(source: string, most: Amounts): MarkdownPart {
    const elements: ReactElement[] = [];
    let held = NONE;
    let end = 0;
    for (const [start, run] of this.#inOrder()) {
      const next = sum(held, run.cost);
      if (isWithin(next, most)) {
        elements.push(this.#element(start, run));
        held = next;
        end = Math.max(end, run.end);
        continue;
      }
      const nodes: MarkdownNode[] = [];
      for (const node of run.nodes) {
        const index = run.first + nodes.length;
        const after = sum(held, this.#block(node, index).cost);
        const isWhole = isWithin(after, most);
        const cut = isWhole ? null : this.#cutBlock(node, index, source, rest(most, held));
        nodes.push(...(cut?.nodes ?? [node]));
        held = cut === null ? after : sum(held, cut.held);
        end = Math.max(end, cut?.end ?? node.end);
        if (cut !== null) break;
      }
      if (nodes.length === 0) break;
      const last = this.#last;
      const isKept =
        last !== null && sameRun(last, nodes, run.first, run.first + nodes.length, run.first);
      const drawn = isKept ? last : this.#run(run.first, nodes);
      this.#last = drawn;
      elements.push(this.#element(start, drawn));
      break;
    }
    return { elements, held, end };
  }

  /** What a note that says no more than `text` takes. */
  noteCost(text: string): Amounts {
    if (this.#note?.text !== text)
      this.#note = { text, cost: this.#current().costs.of(noteOf(text)) };
    return this.#note.cost;
  }

  /** The beginning of a block that is too long. It depends on that beginning alone, so it stays while the block grows. */
  #cutBlock(node: MarkdownNode, key: number, source: string, most: Amounts): Cut {
    const start = lineStart(source, node.start);
    const text = source.slice(start, node.end);
    const before = this.#cut;
    if (
      before !== null &&
      isWithin(before.most, most) &&
      isWithin(most, before.most) &&
      // `===` on slices compares in bulk; `startsWith` goes character by character.
      before.seen === text.slice(0, before.seen.length)
    )
      return { ...before.cut, end: before.cut.end + start };
    let cut: Cut = { nodes: [], held: NONE, end: 0 };
    /** Takes the first `length` characters if there is room for them. */
    const fits = (length: number): boolean => {
      const at = cutBefore(text, length);
      const nodes = this.#markup.parseMarkdown(text.slice(0, at));
      const held = nodes
        .map((part, index) => this.#block(part, key + index).cost)
        .reduce(sum, NONE);
      if (!isWithin(held, most)) return false;
      cut = { nodes, held, end: at };
      return true;
    };
    let good = 0;
    let bad = FIRST_CUT;
    while (fits(bad)) {
      good = bad;
      if (bad >= text.length) break;
      bad *= 2;
    }
    while (bad - good > Math.max(CUT_CHARACTERS, good * CUT_PART)) {
      const middle = Math.ceil((good + bad) / 2);
      if (fits(middle)) good = middle;
      else bad = middle;
    }
    this.#cut = { seen: text.slice(0, bad), most, cut };
    return { ...cut, end: cut.end + start };
  }

  #inOrder(): [number, Run][] {
    return [...this.#runs].toSorted(([a], [b]) => a - b);
  }

  #run(first: number, nodes: readonly MarkdownNode[]): Run {
    let cost = NONE;
    let end = 0;
    for (const [index, node] of nodes.entries()) {
      cost = sum(cost, this.#block(node, first + index).cost);
      end = Math.max(end, node.end);
    }
    return { first, nodes, end, cost };
  }

  #element(start: number, run: Run): ReactElement {
    let element = this.#elements.get(run);
    if (element === undefined) {
      const children = run.nodes.map((node, index) => this.#block(node, run.first + index).element);
      element = createElement(Fragment, { key: start }, ...children);
      this.#elements.set(run, element);
    }
    return element;
  }

  #block(
    node: MarkdownNode,
    key: number,
  ): { readonly element: ReactElement; readonly cost: Amounts } {
    let block = this.#blocks.get(node);
    if (block === undefined) {
      const { options, costs } = this.#current();
      const element = renderBlock(node, key, options);
      block = { element, cost: costs.of(element) };
      this.#blocks.set(node, block);
    }
    return block;
  }

  #current(): { readonly options: MarkdownRenderOptions; readonly costs: MarkdownCosts } {
    if (this.#used === null || this.#costs === null) throw new TypeError("no blocks were taken");
    return { options: this.#used, costs: this.#costs };
  }
}
