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

function read({ view }: Page, { handle }: Instance): NativeComputedStyle | null {
  const session = view.session();
  if (session === null) return null;
  try {
    return readNativeComputedStyle(session, {
      session: handle.session.toString(10),
      node: handle.node.toString(10),
      generation: handle.generation.toString(10),
    });
  } catch {
    // The element or the session is gone, or nothing is drawn yet.
    return null;
  }
}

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

/** Asks the engine once for the styles of an element. */
export function computedOf(page: Page, instance: Instance): Computed {
  const style = read(page, instance);
  return (property) => {
    if (style === null) return null;
    const [whole, index] = PARTS.get(property) ?? [property, 0];
    const value = style[whole] ?? null;
    const own = whole !== property && value?.kind === "list" ? value.items[index] : value;
    return own === null || own === undefined ? null : told(page, own);
  };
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
