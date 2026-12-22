import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll } from "./support.ts";

/** As deep as an application's layout around a transcript. */
const wrapped = (child: ReactElement, levels = 20): ReactElement =>
  levels === 0 ? child : h("div", { className: "flex flex-col" }, wrapped(child, levels - 1));

const nestedList = (levels: number): string =>
  Array.from({ length: levels }, (_, at) => `${"  ".repeat(at)}- item${at}`).join("\n");

async function frameOf(source: string): Promise<string> {
  const view = await mount(wrapped(h(Markdown, { source })), { columns: 80, rows: 60 });
  return view.frame();
}

/** The words found in `frame`, in the order they are drawn. */
const drawnOrder = (frame: string, words: readonly string[]): string[] =>
  words
    .filter((word) => frame.includes(word))
    .toSorted((a, b) => frame.indexOf(a) - frame.indexOf(b));

describe("Markdown deep nesting", () => {
  afterEach(unmountAll);

  it("draws 40 nested quotes", async () => {
    expect(await frameOf(`${">".repeat(40)} bottom\n\nafter`)).toMatch(/bottom[\s\S]*after/u);
  });

  it("draws 15 nested lists with every item in order", async () => {
    const words = Array.from({ length: 15 }, (_, at) => `item${at}`);
    expect(drawnOrder(await frameOf(nestedList(15)), words)).toEqual(words);
  });

  it("draws a styled link and a table at the bottom of the deepest lists", async () => {
    const pad = "  ".repeat(15);
    const source = `${nestedList(15)}\n\n${pad}***~~[styled](https://example.com)~~***\n\n${pad}| cell |\n${pad}| --- |\n${pad}| **value** |`;
    const words = ["item14", "styled", "cell", "value"];
    expect(drawnOrder(await frameOf(source), words)).toEqual(words);
  });

  it("draws 100 nested emphases", async () => {
    expect(await frameOf(`${"*a ".repeat(100)}mid${" c*".repeat(100)}`)).toContain("mid");
  });
});
