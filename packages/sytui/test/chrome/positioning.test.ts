import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle, DirectScrollIntoViewOptions } from "../../src/react/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import cases from "./data/positioning.json" with { type: "json" };
import { boxOf, failedCase, isRecord, judge, sameNumbers, type Verdict } from "./table.ts";

interface Node {
  readonly id: string;
  readonly c: string;
  readonly tag?: string;
  readonly p?: Record<string, unknown>;
  readonly k: readonly (Node | string)[];
}
interface Case {
  readonly id: string;
  readonly feature: string;
  readonly tree: Node;
  readonly steps: readonly (readonly unknown[])[];
  readonly dyn?: Range;
  readonly rects: Readonly<Record<string, readonly number[] | null>>;
  readonly scroll: Readonly<Record<string, readonly number[] | null>>;
}
type Refs = Map<string, DirectHandle>;
/** The rows a scroller with changing children holds. */
interface Range {
  readonly host: string;
  from: number;
  to: number;
}

const COLOURS = [
  "red-500",
  "green-500",
  "blue-500",
  "yellow-400",
  "purple-500",
  "orange-500",
  "cyan-400",
];
const dynamicRow = (index: number): Node => ({
  id: `r${String(index)}`,
  c: `shrink-0 h-4 bg-${COLOURS[((index % 7) + 7) % 7] ?? ""} `,
  k: [`r${String(index)}`],
});

function element(node: Node | string, refs: Refs, key: number): ReactNode {
  if (typeof node === "string") return node;
  const ref = (handle: DirectHandle | null): void => {
    if (handle) refs.set(node.id, handle);
    else refs.delete(node.id);
  };
  const children = node.k.map((kid, index) => element(kid, refs, index));
  return createElement(
    node.tag ?? "div",
    { key: node.id || key, className: node.c, ref, ...node.p },
    ...children,
  );
}

function fill(node: Node | string, range: Range): Node | string {
  if (typeof node === "string") return node;
  if (node.id !== range.host) return { ...node, k: node.k.map((kid) => fill(kid, range)) };
  return {
    ...node,
    k: Array.from({ length: range.to - range.from }, (_, index) => dynamicRow(range.from + index)),
  };
}

/** The tree of a case with the rows its range holds now. */
const tree = (entry: Case, refs: Refs, range: Range | null): ReactNode =>
  element(range === null ? entry.tree : fill(entry.tree, range), refs, 0);

interface Running {
  readonly view: RenderResult;
  readonly refs: Refs;
  readonly range: Range | null;
  readonly entry: Case;
}

const RANGE_CHANGES: Record<string, (range: Range, count: number) => void> = {
  prepend: (range, count) => {
    range.from -= count;
  },
  append: (range, count) => {
    range.to += count;
  },
  dropFirst: (range, count) => {
    range.from += count;
  },
  dropLast: (range, count) => {
    range.to -= count;
  },
};

const target = (column: number, row: number) => ({
  nodeId: null,
  role: null,
  name: null,
  text: "",
  column,
  row,
  bounds: null,
});

async function wheel(view: RenderResult, step: readonly unknown[]): Promise<void> {
  const [, column, row, delta, pause] = step.map(Number);
  for (let notch = 0; notch < Math.abs(delta ?? 0); notch += 1) {
    await view.user.scroll(target(column ?? 0, row ?? 0), Math.sign(delta ?? 0));
    if (pause) await view.user.advanceTime(pause);
  }
}

const BLOCKS = ["start", "center", "end", "nearest"] as const;

const insets = (value: unknown) =>
  isRecord(value) && typeof value.top === "number" ? { top: value.top } : undefined;

/** The `scrollIntoView` options of a step; a second object holds the container's margins. */
function viewOptions(first: unknown, second: unknown): DirectScrollIntoViewOptions {
  const given = { ...(isRecord(first) ? first : {}), ...(isRecord(second) ? second : {}) };
  const block = BLOCKS.find((name) => name === given.block);
  const scrollMargin = insets(given.scrollMargin);
  const scrollPadding = insets(given.scrollPadding);
  return {
    ...(block ? { block } : {}),
    ...(scrollMargin ? { scrollMargin } : {}),
    ...(scrollPadding ? { scrollPadding } : {}),
  };
}

/** One step of the Chrome script; false for a step the public API has no way to take. */
async function take(
  { view, refs, range, entry }: Running,
  step: readonly unknown[],
): Promise<boolean> {
  const [op, a, b, c] = step;
  const handle = refs.get(String(a));
  if (op === "scrollTo") handle?.scrollTo(Number(b));
  else if (op === "wheelAt") await view.user.scroll(target(Number(a), Number(b)), Number(c));
  else if (op === "wheelN") await wheel(view, step);
  else if (op === "into") handle?.scrollIntoView(viewOptions(b, c));
  else if (op === "focus") handle?.focus();
  else if (op === "key") await view.user.keyboard(a === " " ? " " : `{${String(a)}}`);
  else if (op === "clickAt")
    await view.user.pointer({ column: Number(a), row: Number(b), action: "click" });
  else if (range !== null && typeof op === "string" && RANGE_CHANGES[op]) {
    RANGE_CHANGES[op](range, Number(a));
    await view.rerender(tree(entry, refs, range));
  } else return false;
  return true;
}

function boxesAndOffsetsMatch({ refs, entry }: Running): boolean {
  const boxes = Object.entries(entry.rects).every(([id, chrome]) => {
    const box = boxOf(refs.get(id)?.getRect());
    return box !== null && chrome !== null && sameNumbers(chrome, box);
  });
  return (
    boxes &&
    Object.entries(entry.scroll).every(([id, chrome]) => {
      const scroll = refs.get(id)?.getScroll();
      if (!scroll || chrome === null) return false;
      const { offset, extent } = scroll;
      return sameNumbers(chrome, [offset.row, offset.column, extent.height, extent.width]);
    })
  );
}

async function verdict(entry: Case): Promise<Verdict> {
  const { id, feature } = entry;
  const refs: Refs = new Map();
  const range = entry.dyn ? { ...entry.dyn } : null;
  let view;
  try {
    view = await render(tree(entry, refs, range), { columns: 80, rows: 24 });
    const running = { view, refs, range, entry };
    let taken = true;
    for (const step of entry.steps) {
      taken = (await take(running, step)) && taken;
      await view.user.advanceTime(0);
    }
    return { id, feature, pass: taken && boxesAndOffsetsMatch(running) };
  } catch (error) {
    // A refused class or a failed step is a case the browser draws and SyTUI does not.
    return failedCase(id, feature, error);
  } finally {
    await view?.unmount();
  }
}

describe("Chrome comparison", () => {
  it("positioned and scrolled boxes match Chrome's, apart from the known failures", async () => {
    const verdicts: Verdict[] = [];
    const stored: readonly Case[] = cases;
    for (const entry of stored) verdicts.push(await verdict(entry));
    const { failing, known } = judge("positioning", verdicts);
    expect(failing).toEqual(known);
  }, 300_000);
});
