/// <reference types="vite/client" />
import { createElement as h, type ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ComponentDoc } from "../../../../showcase/src/docs/shared/doc.ts";
import { focusNext, getFocused } from "../../src/direct-focus.ts";
import { instanceOfHandle, type DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** Controls Tab and the arrow keys do not stop on, each with the key that does their work. */
const KEYBOARD_ELSEWHERE: readonly (readonly [slug: string, control: RegExp, key: string])[] = [
  ["combo-box", /^button "Show suggestions"/u, "ArrowDown in the input"],
  ["number-field", /^button "(?:De|In)crease"/u, "ArrowDown / ArrowUp in the input"],
  ["search-field", /^button "Clear search"/u, "Escape in the input"],
  ["table", /^checkbox "Select all"/u, "Control+A on a row"],
  ["tag", /^button "Remove /u, "Delete on the tag"],
  ["token-field", /^button "Remove /u, "Delete on the token"],
  ["token-input", /^button "Remove /u, "Delete on the token"],
  ["tree", /^button "(?:Expand|Collapse)"/u, "ArrowRight / ArrowLeft on the row"],
  ["tree-item-content", /^button "Expand"/u, "ArrowRight on the row"],
];

/** A click that answers by moving focus somewhere else that was already there. */
const POINTER_MOVES_FOCUS: readonly (readonly [slug: string, control: RegExp])[] = [
  // An invalid form focuses its first invalid field instead of submitting.
  ["form", /^button "Sign in"/u],
];

const SIZE = { columns: 120, rows: 200 };
const ARROW_LIMIT = 40;
const BACK: Readonly<Record<string, string>> = {
  "{ArrowRight}": "{ArrowLeft}",
  "{ArrowLeft}": "{ArrowRight}",
  "{ArrowDown}": "{ArrowUp}",
  "{ArrowUp}": "{ArrowDown}",
};

const docs = import.meta.glob<{ default: ComponentDoc }>(
  "../../../../showcase/src/docs/*/*.doc.tsx",
  { eager: true },
);
const demos: readonly (readonly [string, ComponentType])[] = Object.values(docs).map((module) => [
  module.default.slug,
  module.default.Demo,
]);

function controls(): DirectHandle[] {
  const found: DirectHandle[] = [];
  focusNext(undefined, {
    wrap: true,
    accept: (handle) => {
      found.push(handle);
      return false;
    },
  });
  return found;
}

type Instance = NonNullable<ReturnType<typeof instanceOfHandle>>;
const textOf = (node: Instance): string => node.text ?? node.children.map(textOf).join("");
const written = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

function describeControl(handle: DirectHandle): string {
  const instance = instanceOfHandle(handle);
  if (instance === undefined) return "gone";
  const role = written(instance.props["role"]) ?? instance.kind;
  const name = written(instance.props["aria-label"]) ?? textOf(instance).slice(0, 30);
  return `${role} "${name}"`;
}

/** Whether `from` is `to` or inside it. */
function within(from: DirectHandle, to: DirectHandle): boolean {
  const target = instanceOfHandle(to);
  for (let node: object | null = instanceOfHandle(from) ?? null; node !== null;) {
    if (node === target) return true;
    node = (node as { readonly parent?: object | null }).parent ?? null;
  }
  return false;
}

/** Whether one of the two nodes is the other or inside it. */
function related(a: DirectHandle, b: DirectHandle): boolean {
  return within(a, b) || within(b, a);
}

/** Every control Tab and the arrow keys reach, and whether Tab comes round again. */
async function walk(view: Mounted, targets: readonly DirectHandle[]) {
  const reached = new Set<DirectHandle>();
  const done = (): boolean => targets.every((target) => reached.has(target));
  const press = async (key: string): Promise<boolean> => {
    const before = getFocused();
    await view.user.keyboard(key);
    const focused = getFocused();
    if (focused !== null) reached.add(focused);
    return focused !== before;
  };
  // An arrow past the edge of a calendar turns it to another month, where there is nothing new to
  // find: the walk turns round at the first key that does so.
  const days = targets.filter((t) => instanceOfHandle(t)?.props["role"] === "gridcell");
  const shown = days.map(describeControl);
  const turned = (): boolean => days.some((day, at) => describeControl(day) !== shown[at]);
  /** Presses `key`; true when the walk ends there, after stepping back out of a turned month. */
  const ends = async (key: string): Promise<boolean> => {
    const before = turned();
    if (!(await press(key))) return true;
    if (before || !turned()) return false;
    await press(BACK[key] ?? key);
    return true;
  };
  const stops = new Set<DirectHandle>();
  let closed = false;
  getFocused()?.blur();
  while (!closed && stops.size <= targets.length) {
    await press("{Tab}");
    const focused = getFocused();
    if (focused === null) break;
    closed = stops.has(focused);
    stops.add(focused);
  }
  const along = async (key: string): Promise<void> => {
    const seen = new Set([getFocused()]);
    for (let step = 0; step < ARROW_LIMIT && !done(); step++) {
      if ((await ends(key)) || seen.has(getFocused())) return;
      seen.add(getFocused());
    }
  };
  for (let stop = 0; stop < stops.size && !done(); stop++) {
    await press("{Tab}");
    for (const down of ["{ArrowDown}", "{ArrowUp}"]) {
      for (let row = 0; row < ARROW_LIMIT && !done(); row++) {
        await along("{ArrowRight}");
        await along("{ArrowLeft}");
        if (await ends(down)) break;
      }
    }
  }
  return { reached, closed };
}

const used = new Set<object>();

/** A grid cell holding one control hands its focus to that control, as in the ARIA grid pattern. */
function handsOn(target: DirectHandle, reached: ReadonlySet<DirectHandle>): boolean {
  return (
    instanceOfHandle(target)?.props["role"] === "gridcell" &&
    [...reached].some((handle) => within(handle, target))
  );
}

/** The controls of `slug` that keys never reach and no listed key covers. */
async function sweepKeyboard(slug: string, Demo: ComponentType) {
  const view = await mount(h(Demo), SIZE);
  const targets = controls();
  if (targets.length === 0) return { closed: true, unreached: [] };
  const { reached, closed } = await walk(view, targets);
  const unreached = targets
    .filter((target) => !reached.has(target) && !handsOn(target, reached))
    .map(describeControl)
    .filter((name) => {
      const entry = KEYBOARD_ELSEWHERE.find(([at, match]) => at === slug && match.test(name));
      if (entry !== undefined) used.add(entry);
      return entry === undefined;
    });
  return { closed, unreached };
}

/**
 * Whether the press on `target` answered: focus lands on the control, on something it opened or
 * on the text field beside it that it drives, or the control replaces itself.
 */
function answered(target: DirectHandle, before: readonly DirectHandle[], row: number): boolean {
  if (target.getRect() === null) return true;
  const focused = getFocused();
  if (focused === null) return false;
  if (related(focused, target) || !before.includes(focused)) return true;
  return instanceOfHandle(focused)?.kind === "input" && focused.getRect()?.row === row;
}

/** The controls of `slug` that a click in their middle does nothing for. */
async function sweepPointer(slug: string, Demo: ComponentType) {
  const view = await mount(h(Demo), SIZE);
  const count = controls().length;
  const dead: string[] = [];
  for (let index = 0; index < count; index++) {
    const before = controls();
    const target = before[index];
    if (target === undefined) break;
    const name = describeControl(target);
    const rect = target.getRect();
    if (rect === null || rect.width === 0 || rect.height === 0) {
      dead.push(`${name} has no cells`);
      continue;
    }
    getFocused()?.blur();
    const row = rect.row + Math.floor((rect.height - 1) / 2);
    await view.user.pointer({ column: rect.column + Math.floor((rect.width - 1) / 2), row });
    const entry = POINTER_MOVES_FOCUS.find(([at, match]) => at === slug && match.test(name));
    if (entry !== undefined) used.add(entry);
    else if (!answered(target, before, rect.row)) dead.push(name);
    await view.user.keyboard("{Escape}");
  }
  return dead;
}

describe("reachability of every control in the component demos", () => {
  afterEach(unmountAll);

  it.each(demos)("%s: by keyboard alone", async (slug, Demo) => {
    expect(await sweepKeyboard(slug, Demo)).toEqual({ closed: true, unreached: [] });
  });

  it.each(demos)("%s: by pointer alone", async (slug, Demo) => {
    expect(await sweepPointer(slug, Demo)).toEqual([]);
  });

  it("lists no exception that no demo needs", () => {
    expect([...KEYBOARD_ELSEWHERE, ...POINTER_MOVES_FOCUS].filter((e) => !used.has(e))).toEqual([]);
  });
});
