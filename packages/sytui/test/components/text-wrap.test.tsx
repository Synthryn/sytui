import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { painted: true, columns: 40, rows: 12 } as const;
const TEXT = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu";

const rowsOf = async (element: ReactElement): Promise<string[]> =>
  (await mount(element, SIZE))
    .frame()
    .split("\n")
    .map((row) => row.trimEnd())
    .filter((row) => row !== "");

const widest = (rows: readonly string[]): number => Math.max(...rows.map((row) => row.length));

const wordsOf = (rows: readonly string[]): string => rows.join(" ").replace(/\s+/gu, " ").trim();

describe("flow text wrapping", () => {
  afterEach(unmountAll);

  it("wraps a paragraph at word boundaries in a fixed-width column", async () => {
    const rows = await rowsOf(
      h("div", { className: "flex flex-col w-[20ch]" }, h("p", null, TEXT)),
    );
    expect(rows.length).toBeGreaterThan(2);
    expect(widest(rows)).toBeLessThanOrEqual(20);
    expect(wordsOf(rows)).toBe(TEXT);
  });

  it("wraps text written straight into a fixed-width box", async () => {
    const rows = await rowsOf(h("div", { className: "w-[20ch]" }, TEXT));
    expect(rows.length).toBeGreaterThan(2);
    expect(widest(rows)).toBeLessThanOrEqual(20);
    expect(wordsOf(rows)).toBe(TEXT);
  });

  it("wraps a span in a column", async () => {
    const rows = await rowsOf(
      h("div", { className: "flex flex-col w-[20ch]" }, h("span", null, TEXT)),
    );
    expect(rows.length).toBeGreaterThan(2);
    expect(widest(rows)).toBeLessThanOrEqual(20);
    expect(wordsOf(rows)).toBe(TEXT);
  });

  it.each(["max-w-1/2", "max-w-1/2 min-w-0", "w-1/2"])(
    "wraps a paragraph in a half-width column of a row (%s)",
    async (column) => {
      const rows = await rowsOf(
        h(
          "div",
          { className: "flex flex-row" },
          h("div", { className: `flex flex-col ${column}` }, h("p", null, TEXT)),
        ),
      );
      expect(rows.length).toBeGreaterThan(2);
      expect(widest(rows)).toBeLessThanOrEqual(20);
      expect(wordsOf(rows)).toBe(TEXT);
    },
  );

  it.each(["p", "h2", "summary", "td"])("keeps the words of a %s whole in a row", async (tag) => {
    const long = "Send a message when a build ends or fails today";
    const rows = await rowsOf(
      h(
        "div",
        { className: "flex" },
        h(tag, null, "Notifications"),
        h("div", { className: "flex-1" }, h("p", null, "Yesterday")),
        h("div", null, long),
      ),
    );
    expect(rows[0]).toContain("Notifications");
    expect(rows[0]).toContain("Yesterday");
  });

  it("breaks a token longer than the box at the box edge, and lets it overflow under break-normal", async () => {
    const token = "abcdefghijklmnopqrstuvwxyz ok";
    const whole = await rowsOf(
      h("div", { className: "w-[10ch]" }, h("p", { className: "break-normal" }, token)),
    );
    expect(widest(whole)).toBeGreaterThan(10);
    const broken = await rowsOf(h("div", { className: "w-[10ch]" }, h("p", null, token)));
    expect(widest(broken)).toBeLessThanOrEqual(10);
    expect(broken.join("")).toContain("abcdefghij");
    expect(broken.join("")).toContain("uvwxyz");
  });

  // As a browser: a flex item does not shrink below its longest word unless `min-w-0` lets it.
  it.each(["p", "a", "label"])(
    "breaks a long word of a %s in a flex row only with min-w-0",
    async (tag) => {
      const word = "https://example.com/abcdefg";
      const inRow = async (className: string): Promise<string[]> =>
        rowsOf(h("div", { className: "flex w-[20ch]" }, h(tag, { className }, word)));
      const whole = await inRow("");
      expect(whole).toEqual([word]);
      await unmountAll();
      const broken = await inRow("min-w-0 break-words");
      expect(widest(broken)).toBeLessThanOrEqual(20);
      expect(broken.join("")).toBe(word);
    },
  );

  it("keeps one line under whitespace-nowrap and ellipsizes under truncate", async () => {
    const nowrap = await rowsOf(
      h("div", { className: "w-[20ch]" }, h("p", { className: "whitespace-nowrap" }, TEXT)),
    );
    expect(nowrap).toHaveLength(1);
    const truncated = await rowsOf(
      h("div", { className: "w-[20ch]" }, h("div", { className: "truncate" }, TEXT)),
    );
    expect(truncated).toHaveLength(1);
    expect(truncated[0]).toMatch(/…$/u);
    expect(widest(truncated)).toBeLessThanOrEqual(20);
  });

  it("re-wraps when the box narrows", async () => {
    const wide = await rowsOf(h("div", { className: "w-[36ch]" }, h("p", null, TEXT)));
    const narrow = await rowsOf(h("div", { className: "w-[18ch]" }, h("p", null, TEXT)));
    expect(narrow.length).toBeGreaterThan(wide.length);
  });

  it("wraps Markdown paragraphs and list items inside a narrow box", async () => {
    const source = `${TEXT}\n\n- ${TEXT}`;
    const rows = await rowsOf(h("div", { className: "w-[22ch]" }, h(Markdown, { source })));
    expect(widest(rows)).toBeLessThanOrEqual(22);
    expect(rows.length).toBeGreaterThan(5);
    expect(wordsOf(rows).replace("• ", "").replace("- ", "")).toContain("kappa lambda mu");
  });
});
