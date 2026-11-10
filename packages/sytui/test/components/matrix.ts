import { createElement as h, type ReactElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ThemeProvider } from "../../src/index.ts";
import type { ComponentDoc } from "../../src/components/shared/doc.ts";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll } from "./support.ts";

/**
 * Template matrix cells every leaf primitive shares (C5-DESIGN 4.2): the doc module, theme tokens
 * (6) and the stress cases of (8). Define them inside the primitive's `describe`.
 */
export interface LeafCells {
  /** The doc module's own path (`<name>.doc.ts`). */
  docFile: string;
  doc: ComponentDoc;
  /** The element under test and the text it shows. */
  element: ReactElement;
  text: string;
  /** The theme variable (`--color-<token>`) that colours the element; `null` where the colour is the element's data (the colour components). */
  token: string | null;
  property?: "foreground" | "background";
  /** The text the theme cell reads when it differs from `text` (a border glyph). */
  themeLabel?: string;
  /** Long content for the narrow-terminal cell; omitted for elements without content. */
  long?: ReactElement;
  /** Why the engine cannot remove the element from a live tree; the cycles cell is then expected to fail, and starts failing the suite once the engine can. */
  removalLimit?: string;
}

export function defineLeafCells(cells: LeafCells): void {
  const label = cells.themeLabel ?? cells.text;
  const property = cells.property ?? "foreground";
  const alternate = [null, cells.element];
  const variable = `--color-${cells.token ?? ""}`;
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    const emitted = await checkDoc(cells.doc, cells.docFile);
    expect([...emitted]).toEqual(
      expect.arrayContaining(cells.doc.dataAttributes.map((entry) => entry.name)),
    );
  });

  it.runIf(cells.token !== null)(
    "is coloured by its theme token: swapping the value repaints the same tree",
    async () => {
      const themed = (color: string): ReactElement =>
        h(ThemeProvider, { theme: { [variable]: color } }, cells.element);
      const view = await mount(themed("#ff0000"), {
        painted: true,
        tailwind: { theme: `@theme { ${variable}: #ff0000; }` },
      });
      const before = view.cell(label)[property];
      expect(before).not.toBeNull();
      await view.rerender(themed("#0000ff"));
      expect(view.cell(label)[property]).not.toEqual(before);
    },
  );

  (cells.removalLimit === undefined ? it : it.fails)(
    "survives 100 mount/unmount cycles without the legacy bridge",
    async () => {
      const view = await mount(h("view", null, cells.element));
      for (let index = 0; index < 100; index += 1) {
        await view.rerender(h("view", null, alternate[index % 2]));
      }
      await view.rerender(h("view", null, cells.element));
      expect(view.getByText(cells.text)).toBeDefined();
      expect(view.legacyUsage().bridgeMounts).toBe(0);
    },
  );

  it.runIf(cells.long !== undefined)(
    "survives long content and a 10-column terminal without overflowing",
    async () => {
      const view = await mount(h("view", { className: "w-full" }, cells.long), { columns: 40 });
      await view.user.resize(10, 24);
      const widest = Math.max(
        ...view
          .frame()
          .split("\n")
          .map((line) => line.length),
      );
      expect(widest).toBeLessThanOrEqual(10);
    },
  );
}
