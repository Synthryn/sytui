import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

/** A repeatable stream of numbers below `bound` (a 32-bit linear congruential generator). */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 16) % bound;
  };
}

/** A document of a few random blocks, and the words that must all be on screen. */
function document(seed: number): { source: string; words: readonly string[] } {
  const next = numbers(seed);
  const words: string[] = [];
  const word = (): string => {
    // Wide and combining characters, so that rows are counted in cells and not in code units.
    const tail = ["", "", "ab", "漢字", "e\u0301"][next(5)] ?? "";
    const made = `w${String(words.length)}${tail}`;
    words.push(made);
    return made;
  };
  const inline = (): string => {
    const text = word();
    const styled = [
      text,
      text,
      `**${text}**`,
      `\`${text}\``,
      `[${text}](https://example.com/${"p".repeat(next(30))})`,
      // A refused address is drawn too, so it takes rows of its own.
      `[${text}](docs/${"q".repeat(next(30))}.md)`,
    ];
    return styled[next(styled.length)] ?? text;
  };
  const line = (): string => Array.from({ length: 1 + next(12) }, inline).join(" ");
  const block = (): string => {
    const blocks = [
      line,
      () => `## ${line()}`,
      () => `- ${line()}\n- ${line()}\n  1. ${line()}`,
      () => `> ${line()}\n> ${line()}`,
      () => `\`\`\`\n${word()} ${word()}\n${word()}\n\`\`\``,
      () => `${line()}  \n${line()}`,
    ];
    return (blocks[next(blocks.length)] ?? line)();
  };
  return { source: Array.from({ length: 1 + next(5) }, block).join("\n\n"), words };
}

describe("the rows of a Markdown document", () => {
  afterEach(unmountAll);

  it.each(Array.from({ length: 60 }, (_, index) => index + 1))(
    "are as many as it measures, at any width (seed %i)",
    async (seed) => {
      const { source, words } = document(seed);
      const columns = 24 + numbers(seed)(60);
      let box: DirectHandle | null = null;
      const view = await mount(
        h(
          "div",
          { className: "flex flex-col" },
          h(Markdown, { source, copyable: false, ref: (handle) => void (box = handle) }),
          h("div", null, "END"),
        ),
        { columns, rows: 400 },
      );
      const rows = view.frame().split("\n");
      const height = (box as DirectHandle | null)?.getRect()?.height;
      const drawn = rows.slice(
        0,
        rows.findIndex((row) => row.trim() === "END"),
      );
      const where = `${String(columns)} columns:\n${source}`;
      expect(height, where).toBe(drawn.length);
      // A word can break across rows, so the rows are read as one run without their margins.
      const read = drawn.map((row) => row.replaceAll(/[\s│┃▌▐╭╮╰╯─]/gu, "")).join("");
      expect(
        words.filter((each) => !read.includes(each)),
        where,
      ).toEqual([]);
    },
  );
});
