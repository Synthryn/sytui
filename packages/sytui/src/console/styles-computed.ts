import { isDeepStrictEqual } from "node:util";
import {
  readNativeComputedStyle,
  type NativeComputedStyle,
  type NativeComputedStyleValue,
} from "../host/native-computed-style.ts";
import { unreachable } from "../runtime/unreachable.ts";
import type { Instance, Page } from "./elements-tree.ts";
import type { ComputedValue } from "./schema.ts";

/** What the engine makes of a property of one element; null where it does not tell. */
export type Computed = (property: string) => ComputedValue | null;

/** Properties the engine tells for all sides or corners at once, in the order of CSS. */
const PARTS: ReadonlyMap<string, readonly [whole: string, index: number]> = new Map(
  (
    [
      ["style", ["top", "right", "bottom", "left"]],
      ["radius", ["top-left", "top-right", "bottom-right", "bottom-left"]],
    ] as const
  ).flatMap(([name, places]) =>
    places.map((place, index) => [`border-${place}-${name}`, [`border-${name}`, index]] as const),
  ),
);

function lengthText(page: Page, cells: number | null, pixels: number): string {
  if (pixels === 0) return "0";
  if (cells === null || page.view.pixelLayout) return `${String(pixels)}px`;
  return `${String(cells)} ${cells === 1 ? "cell" : "cells"}`;
}

function told(page: Page, value: NativeComputedStyleValue): ComputedValue | null {
  switch (value.kind) {
    case "color":
      return { kind: "color", text: value.color };
    case "length": {
      const { cells, pixels } = value;
      return { kind: "length", text: lengthText(page, cells, pixels), cells, pixels };
    }
    case "number":
      return { kind: "number", text: String(value.number), number: value.number };
    case "keyword":
      return { kind: "keyword", text: page.clean(value.keyword) };
    case "list": {
      const items = value.items.map((item) => told(page, item)).filter((item) => item !== null);
      // The engine leaves it empty where a part is more than a plain value.
      if (items.length === 0 || items.length < value.items.length) return null;
      return { kind: "list", text: items.map(({ text }) => text).join(" "), items };
    }
    default:
      return unreachable(value);
  }
}

const NOTHING: Computed = () => null;

/** Asks the engine for the styles of elements of one page, for all that one answer holds. */
export class ComputedReader {
  readonly #page: Page;
  /** Properties the engine was found to say nothing about. */
  readonly #untold = new Set<string>();
  #failed = false;

  constructor(page: Page) {
    this.#page = page;
  }

  /** One read for the element, or none where the engine tells none of the `wanted` properties. */
  of(instance: Instance, wanted: Iterable<string>): Computed {
    const names = [...wanted];
    if (names.every((name) => this.#untold.has(name))) return NOTHING;
    const style = this.#read(instance);
    if (style === null) return NOTHING;
    for (const name of names) {
      if (!Object.hasOwn(style, PARTS.get(name)?.[0] ?? name)) this.#untold.add(name);
    }
    return (property) => {
      const [whole, index] = PARTS.get(property) ?? [property, 0];
      const value = style[whole] ?? null;
      const own = whole !== property && value?.kind === "list" ? value.items[index] : value;
      return own === null || own === undefined ? null : told(this.#page, own);
    };
  }

  #read({ handle }: Instance): NativeComputedStyle | null {
    const session = this.#page.view.session();
    if (session === null || this.#failed) return null;
    try {
      return readNativeComputedStyle(session, {
        session: handle.session.toString(10),
        node: handle.node.toString(10),
        generation: handle.generation.toString(10),
      });
    } catch {
      // The element or the session is gone, nothing is drawn yet, or the engine hangs in a write to
      // the terminal. Then each read would hold up the app for seconds, so no other one follows.
      this.#failed = true;
      return null;
    }
  }
}

/** Sides and corners as CSS writes them: one that can be told from the ones before is left out. */
function shortened(texts: readonly string[]): readonly string[] {
  const [top, right, bottom, left] = texts;
  if (left !== undefined && left !== right) return texts;
  if (bottom !== undefined && bottom !== top) return texts.slice(0, 3);
  return texts.slice(0, top === right ? 1 : 2);
}

/**
 * The value of a property that is told as one: a list of `parts` in the order of CSS where they
 * differ. Undefined where only some of them are told.
 */
export function together(
  parts: readonly (ComputedValue | null)[],
): ComputedValue | null | undefined {
  const items = parts.filter((part) => part !== null);
  const [first] = items;
  if (first === undefined) return null;
  if (items.length < parts.length) return undefined;
  if (items.every((item) => isDeepStrictEqual(item, first))) return first;
  return { kind: "list", text: shortened(items.map(({ text }) => text)).join(" "), items };
}
