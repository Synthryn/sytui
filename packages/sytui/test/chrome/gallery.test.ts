import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle } from "../../src/react/index.ts";
import { render } from "../../src/testing.ts";
import cases from "./data/gallery.json" with { type: "json" };
import { failedCase, judge, type Verdict } from "./table.ts";

/** An element as Chrome's document held it. */
type Node =
  | string
  | {
      readonly tag: string;
      readonly cls: string;
      readonly attrs?: Record<string, string>;
      readonly style?: Record<string, string>;
      readonly value?: string;
      readonly fixedAt?: readonly number[];
      readonly children: readonly Node[];
    };

const RENAMED: Record<string, string> = { tabindex: "tabIndex", disabled: "isDisabled" };

const styleOf = (style: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(style).map(([name, value]) => [
      name.startsWith("--")
        ? name
        : name.replaceAll(/-(\w)/gu, (_, letter: string) => letter.toUpperCase()),
      value,
    ]),
  );

function attributesOf(node: Exclude<Node, string>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(node.attrs ?? {}).map(([name, value]) => [
      RENAMED[name] ?? name,
      name === "tabindex" ? Number(value) : name === "disabled" ? true : value,
    ]),
  );
}

/** Every element but the outermost wrapper gets a ref, so the content box can be measured. */
function element(node: Node, handles: DirectHandle[], key: number, depth: number): ReactNode {
  if (typeof node === "string") return node;
  const ref = (handle: DirectHandle | null): void => {
    if (handle && depth > 0) handles.push(handle);
  };
  const children = node.children.map((child, index) => element(child, handles, index, depth + 1));
  if (node.fixedAt) {
    const [x = 0, y = 0] = node.fixedAt;
    const style = { left: `${String(x / 16)}rem`, top: `${String(y / 16)}rem` };
    return createElement("div", { key, className: "fixed", style }, ...children);
  }
  const props = {
    key,
    ref,
    className: node.cls,
    ...attributesOf(node),
    ...(node.style ? { style: styleOf(node.style) } : {}),
  };
  // An icon stands in one glyph; a field takes its text as a value.
  if (node.tag === "svg") return createElement("span", props, "*");
  if (node.tag === "input" || node.tag === "textarea") {
    return createElement(node.tag, {
      ...props,
      ...(node.value ? { defaultValue: node.value } : {}),
    });
  }
  return createElement(node.tag === "caption" ? "p" : node.tag, props, ...children);
}

/** Width and height in cells of everything drawn inside the wrapper. */
function contentSize(handles: readonly DirectHandle[]): readonly [number, number] {
  const boxes = handles.flatMap((handle) => {
    const box = handle.getRect();
    return box && box.width > 0 && box.height > 0 ? [box] : [];
  });
  const left = Math.min(...boxes.map((box) => box.column));
  const top = Math.min(...boxes.map((box) => box.row));
  const right = Math.max(...boxes.map((box) => box.column + box.width));
  const bottom = Math.max(...boxes.map((box) => box.row + box.height));
  return [right - left, bottom - top];
}

/** A component passes within one cell of Chrome's size in each direction. */
async function verdict(entry: (typeof cases)[number]): Promise<Verdict> {
  const handles: DirectHandle[] = [];
  const { id } = entry;
  let view;
  try {
    const nodes = entry.nodes.map((node, index) => element(node as Node, handles, index, 0));
    view = await render(createElement("div", null, ...nodes), { columns: 100, rows: 30 });
    const [width, height] = contentSize(handles);
    const [chromeWidth = 0, chromeHeight = 0] = entry.size;
    const pass = Math.abs(width - chromeWidth) <= 1 && Math.abs(height - chromeHeight) <= 1;
    return { id, feature: "component size", pass };
  } catch (error) {
    // A refused element or a failed render is a component the browser draws and SyTUI does not.
    return failedCase(id, "component size", error);
  } finally {
    await view?.unmount();
  }
}

describe("Chrome comparison", () => {
  it("shadcn components take Chrome's size, apart from the known failures", async () => {
    const verdicts: Verdict[] = [];
    for (const entry of cases) verdicts.push(await verdict(entry));
    const { failing, known } = judge("gallery", verdicts);
    expect(failing).toEqual(known);
  }, 300_000);
});
