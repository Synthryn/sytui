import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "@synthryn/sytui/testing";
import { componentThemeCss } from "@synthryn/sytui";
import { COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import type { ComponentDoc } from "../src/docs/shared/doc.ts";
import { Playground } from "../src/playground.tsx";
import { countOf, StateGrid } from "../src/state-grid.tsx";

/** Props whose every value belongs in the grid. */
const LOOKS = ["variant", "size"];

/** The values of a documented string union: `"small" | "default"`. */
const valuesOf = (type: string): string[] =>
  [...type.matchAll(/"([^"]+)"/gu)].flatMap(([, value]) => (value === undefined ? [] : [value]));

const looksOf = (doc: ComponentDoc): string[] =>
  doc.props.filter(({ name }) => LOOKS.includes(name)).flatMap(({ type }) => valuesOf(type));

const mounted: RenderResult[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

describe("state grids", () => {
  it("count a plural name once, not with a second s", () => {
    const one = [{ id: "a", label: "A" }];
    const axes = {
      rowName: "Extras",
      rows: [...one, { id: "b", label: "B" }],
      sizeName: "Bounds",
      sizes: [...one, { id: "b", label: "B" }],
      states: [{ id: "a", label: "A", kind: "rest" as const, props: {} }],
      render: () => null,
      cell: 1,
      code: () => "",
    };
    expect(countOf(axes)).toBe("2 extras · 2 bounds · 1 state");
  });

  it("cover every page with a variant or a size", () => {
    const missing = COMPONENT_DOCS.filter(
      (doc) => looksOf(doc).length > 0 && doc.axes === undefined,
    ).map((doc) => doc.slug);
    expect(missing).toEqual([]);
  });

  const grids = COMPONENT_DOCS.flatMap((doc) =>
    doc.axes === undefined ? [] : [[doc.name, doc, doc.axes] as const],
  );

  it.each(grids)("%s shows every documented variant and size", (_name, doc, axes) => {
    const shown = new Set([...axes.rows, ...axes.sizes].map(({ id }) => id));
    const missing = looksOf(doc).filter(
      (value) => !shown.has(value) && axes.omitted?.[value] === undefined,
    );
    expect(missing).toEqual([]);
  });

  it.each(grids)("%s draws every cell or says why not with a dash", async (name, _doc, axes) => {
    const drawn = axes.sizes.flatMap((size) =>
      axes.rows.flatMap((row) =>
        axes.states.map((state) => axes.render({ row: row.id, size: size.id, state })),
      ),
    );
    expect(drawn).toHaveLength(axes.sizes.length * axes.rows.length * axes.states.length);
    const view = await render(<StateGrid axes={axes} name={name} />, {
      columns: 160,
      rows: 200,
      tailwind: { theme: componentThemeCss() },
    });
    mounted.push(view);
    const dashes = view.frame().split("–").length - 1;
    expect(dashes, countOf(axes)).toBe(drawn.filter((cell) => cell === null).length);
    for (const { label } of [...axes.sizes, ...axes.states, ...axes.rows].filter(
      ({ label: text }) => axes.rows.length > 1 || text !== axes.rows[0]?.label,
    ))
      expect(view.frame()).toContain(label);
  });
});

describe("the playground", () => {
  it.each(
    COMPONENT_DOCS.flatMap((doc) =>
      doc.axes?.opens === true ? [[doc.name, doc.axes] as const] : [],
    ),
  )("%s can be shown open without pressing its trigger", async (name, axes) => {
    const view = await render(<Playground axes={axes} name={name} clipboard={undefined} />, {
      columns: 140,
      rows: 48,
      tailwind: { theme: componentThemeCss() },
    });
    mounted.push(view);
    const shut = view.frame();
    await view.user.press(view.getByRole("switch", { name: "Open" }));
    expect(view.frame()).not.toBe(shut);
  });
});
