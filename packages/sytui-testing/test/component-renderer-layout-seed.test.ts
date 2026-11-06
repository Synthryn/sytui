import { describe, expect, it, vi } from "vitest";
import type { NativeLayoutProbe } from "@sytui/host-node";
import { createViewportElement, Text, View } from "@sytui/jsx";

import { resolveElementTree } from "../src/component-renderer-commit.ts";

describe("renderer layout probe", () => {
  it("keeps the settled widths between commits that share one probe", () => {
    const measure = vi.fn<(tree: unknown, targets: readonly object[]) => Map<object, number>>(
      (_tree, targets) => {
        return new Map(targets.map((target) => [target, 10]));
      },
    );
    const layout = { probe: { measure } as unknown as NativeLayoutProbe, style: {} };
    const widths: number[] = [];
    const tree = () =>
      View({
        children: [
          createViewportElement(({ viewport }) => {
            widths.push(viewport.columns);
            return Text({ text: "x" });
          }),
        ],
      });
    const viewport = { columns: 20, rows: 4 };

    resolveElementTree(tree(), viewport, undefined, layout);
    expect(widths).toEqual([20, 10]);

    widths.length = 0;
    measure.mockClear();
    resolveElementTree(tree(), viewport, undefined, layout);
    expect(widths).toEqual([10]);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it("measures each role of one pass under its own name", () => {
    const roles: unknown[] = [];
    const measure = vi.fn<
      (tree: unknown, targets: readonly object[], ...rest: unknown[]) => Map<object, number>
    >((_tree, targets, ...rest) => {
      const role = rest.at(-1);
      roles.push(role);
      return new Map(targets.map((target) => [target, 10]));
    });
    const layout = { probe: { measure } as unknown as NativeLayoutProbe, style: {} };
    resolveElementTree(
      View({ children: [createViewportElement(() => Text({ text: "x" }))] }),
      { columns: 20, rows: 4 },
      undefined,
      layout,
    );
    expect(roles.slice(0, 2)).toEqual(["box", "content"]);
  });
});
