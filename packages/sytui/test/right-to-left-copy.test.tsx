import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown/index.ts";
import { I18nProvider } from "../src/components/shared/i18n.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

/** What selecting everything in `element` copies. */
async function copied(element: ReactElement, columns = 40): Promise<string> {
  const selection = new TextSelectionController({ active: true });
  const output = new TestOutput();
  output.rows = 12;
  output.columns = columns;
  const app = createHostedApp({
    ...appOptions(new TestInput(), output),
    element,
    textSelection: selection,
  });
  await app.start();
  await app.whenIdle();
  selection.setSelection({
    anchor: { column: 0, row: 0 },
    extent: { column: columns - 1, row: 11 },
  });
  const text = selection.copy();
  await app.close();
  return text;
}

const text = (value: string): ReactElement => h("span", { key: value, selectable: true }, value);

const paragraph = (...children: ReactElement[]): ReactElement => h("p", { dir: "rtl" }, children);

describe("copying right-to-left text", () => {
  it.each(["שלום abc", "one שלום two", "one two.", "שלום (אבג) דה.", "(שלום) ab [c]"])(
    "copies %s as it is written",
    async (value) => {
      expect(await copied(paragraph(text(value)))).toBe(value);
    },
  );

  it("copies the elements of a paragraph in the order they are written", async () => {
    const element = paragraph(
      text("ראה "),
      h("b", { key: "b" }, text("the docs")),
      text(" עכשיו ("),
      h("i", { key: "i" }, text("היום")),
      text(")."),
    );
    expect(await copied(element)).toBe("ראה the docs עכשיו (היום).");
  });

  it("copies Markdown with code and bold text as it reads", async () => {
    const source = "התקן `npm install` ואז **הרץ** את npm test.";
    const words = "התקן npm install ואז הרץ את npm test.";
    for (const columns of [40, 20])
      expect(
        await copied(h(I18nProvider, { locale: "he-IL" }, h(Markdown, { source })), columns),
      ).toBe(words);
  });

  it("copies the cells of a table from the first column", async () => {
    const source = "| שם | ערך |\n| - | - |\n| א | 12 |";
    expect(await copied(h(I18nProvider, { locale: "he-IL" }, h(Markdown, { source })))).toBe(
      "שם\tערך\nא\t12",
    );
  });
});
