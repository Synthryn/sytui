import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle } from "../../src/react/index.ts";
import { render } from "../../src/testing.ts";
import cases from "./data/layout.json" with { type: "json" };
import { boxOf, failedCase, judge, sameNumbers, type Box, type Verdict } from "./table.ts";

interface Node {
  readonly id: string;
  readonly cls: string;
  readonly text?: string;
  readonly kids?: readonly Node[];
}

function element(node: Node, refs: Map<string, DirectHandle>): ReactElement {
  const ref = (handle: DirectHandle | null): void => {
    if (handle) refs.set(node.id, handle);
  };
  const children = node.text ?? node.kids?.map((kid) => element(kid, refs));
  return createElement("div", { key: node.id, className: node.cls, ref }, children);
}

/** A node without a visible cell matches a Chrome box with no width or height. */
const matches = (chrome: Box, sytui: Box | null): boolean =>
  sytui === null || sytui[2] === 0 || sytui[3] === 0
    ? chrome[2] === 0 || chrome[3] === 0
    : sameNumbers(chrome, sytui);

async function verdict(entry: (typeof cases)[number]): Promise<Verdict> {
  const { id, feature } = entry;
  const refs = new Map<string, DirectHandle>();
  let view;
  try {
    view = await render(element(entry.root, refs), { columns: 120, rows: 44 });
    const pass = Object.entries(entry.chrome).every(([node, box]) =>
      matches(box, boxOf(refs.get(node)?.getRect())),
    );
    return { id, feature, pass };
  } catch (error) {
    // A refused class or a failed render is a case the browser draws and SyTUI does not.
    return failedCase(id, feature, error);
  } finally {
    await view?.unmount();
  }
}

describe("Chrome comparison", () => {
  it("flex and grid boxes match Chrome's, apart from the known failures", async () => {
    const verdicts: Verdict[] = [];
    for (const entry of cases) verdicts.push(await verdict(entry));
    const { failing, known } = judge("layout", verdicts);
    expect(failing).toEqual(known);
  }, 300_000);
});
