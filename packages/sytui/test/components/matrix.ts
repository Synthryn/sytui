import { createElement as h, type ReactElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ThemeProvider } from "../../src/index.ts";
import type { ComponentDoc } from "../../../../showcase/src/docs/shared/doc.ts";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { mount, STRESS_TIMEOUT_MS, unmountAll } from "./support.ts";

/** Cells every leaf primitive shares. Call inside the primitive's `describe`. */
export interface LeafCells {
  docFile: string;
  doc: ComponentDoc;
  element: ReactElement;
  text: string;
  /** Theme variable `--color-<token>` colouring the element; `null` if the colour is its data. */
  token: string | null;
  property?: "foreground" | "background";
  /** Text whose cell is themed, when not `text` (a border glyph). */
  themeLabel?: string;
  /** Content for the narrow-terminal cell; omit for elements without content. */
  long?: ReactElement;
}

export function defineLeafCells(cells: LeafCells): void {
  const label = cells.themeLabel ?? cells.text;
  const property = cells.property ?? "foreground";
  const alternate = [null, cells.element];
  const variable = `--color-${cells.token ?? ""}`;
  afterEach(unmountAll);

  it(
    "matches its doc module",
    async () => {
      const emitted = await checkDoc(cells.doc, cells.docFile);
      expect([...emitted]).toEqual(
        expect.arrayContaining(cells.doc.dataAttributes.map((entry) => entry.name)),
      );
    },
    DOC_TIMEOUT,
  );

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

  it(
    "survives 100 mount/unmount cycles",
    async () => {
      const view = await mount(h("view", null, cells.element));
      for (let index = 0; index < 100; index += 1) {
        await view.rerender(h("view", null, alternate[index % 2]));
      }
      await view.rerender(h("view", null, cells.element));
      expect(view.getByText(cells.text, { exact: false }).text).toContain(cells.text);
    },
    STRESS_TIMEOUT_MS,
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
