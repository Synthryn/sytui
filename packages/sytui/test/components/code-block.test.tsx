import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CodeBlock, CODE_BLOCK_CLASSES } from "../../src/components/code-block/index.ts";
import doc from "../../../../showcase/src/docs/code-block/code-block.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { eventually } from "../support/eventually.ts";
import { mount, unmountAll } from "./support.ts";
import { mountedInstances } from "./media-support.ts";

const SIZE = { painted: true, columns: 60, rows: 14 } as const;

/** The rows of the frame without the padding (one cell, one row) the block's root class gives. */
const rowsOf = (view: { frame: () => string }): string[] =>
  view
    .frame()
    .split("\n")
    .slice(1)
    .map((row) => row.slice(1));
const SNIPPET = "// note\nconst x: number = 42;\nfunction f(a: string) { return `t`; }";

const capped = (code: string) => h(CodeBlock, { code, maxLines: 1 });

const drawsLine = (line: number): boolean =>
  mountedInstances().some((instance) => instance.props["data-line"] === line);

describe("CodeBlock", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    expect(
      (
        await checkDoc(
          doc,
          new URL("../../../../showcase/src/docs/code-block/code-block.doc.tsx", import.meta.url)
            .pathname,
        )
      ).size,
    ).toBeGreaterThan(0);
  });

  it("reaches every line past the highlighter's window by pressing the note again", async () => {
    const code = Array.from({ length: 5000 }, (_, index) => `l${String(index + 1)}`).join("\n");
    const view = await mount(capped(code), { columns: 30, rows: 6 });
    await view.user.press(view.getByText("more lines", { exact: false }));
    // The note keeps the focus, so Enter asks for the rest.
    await view.user.keyboard("{Enter}");
    expect(view.queryByText("more line", { exact: false })).toBeNull();
    // Line 5,000 is far below the screen, so it is read from the mounted elements.
    expect(drawsLine(5000)).toBe(true);
    await view.rerender(capped(`x${code}`));
    expect(drawsLine(5000)).toBe(false);
  });

  it("draws the code one row per line with its indentation kept", async () => {
    const view = await mount(h(CodeBlock, { language: "ts", code: "if (a) {\n  b();\n}\n" }), SIZE);
    expect(rowsOf(view).map((row) => row.trimEnd())).toEqual(["if (a) {", "  b();", "}"]);
  });

  it("moves a tab to the next stop of tabSize", async () => {
    const view = await mount(h(CodeBlock, { code: "\ta\nbc\td", tabSize: 8 }), SIZE);
    expect(rowsOf(view).map((row) => row.trimEnd())).toEqual(["        a", "bc      d"]);
  });

  it("colours keywords, strings, numbers and comments by the theme tokens of their classes", async () => {
    const view = await mount(h(CodeBlock, { language: "ts", code: SNIPPET }), SIZE);
    const keyword = view.cell("const");
    const number = view.cell("42");
    const comment = view.cell("// note");
    expect(keyword.bold).toBe(true);
    expect(comment.italic).toBe(true);
    expect(new Set([keyword.foreground, number.foreground, comment.foreground]).size).toBe(3);
  });

  it("repaints a token class from the class table and nothing else", async () => {
    const plain = await mount(h(CodeBlock, { language: "ts", code: SNIPPET }), SIZE);
    const before = { keyword: plain.cell("const").foreground, number: plain.cell("42").foreground };
    await plain.rerender(
      h(CodeBlock, {
        language: "ts",
        code: SNIPPET,
        classes: { tokens: { keyword: "text-destructive" } },
      }),
    );
    expect(plain.cell("const").foreground).not.toEqual(before.keyword);
    expect(plain.cell("const").bold).toBe(false);
    expect(plain.cell("42").foreground).toEqual(before.number);
  });

  it("draws a plain block for an unknown language", async () => {
    const view = await mount(
      h(CodeBlock, { language: "no-such-language", code: "const x = 1;" }),
      SIZE,
    );
    expect(view.cell("const").foreground).toEqual(view.cell("1").foreground);
    expect(view.cell("const").bold).toBe(false);
  });

  it("draws a right-aligned line-number gutter that starts where firstLineNumber says", async () => {
    const code = Array.from({ length: 12 }, (_, i) => `l${String(i)}`).join("\n");
    const view = await mount(h(CodeBlock, { code, lineNumbers: true, firstLineNumber: 5 }), SIZE);
    const rows = rowsOf(view);
    expect(rows[0]).toBe(" 5 l0");
    expect(rows[11]).toBe("16 l11");
  });

  it("puts the token class on every run", async () => {
    expect(CODE_BLOCK_CLASSES.token).toContain("font-mono");
    const view = await mount(
      h(CodeBlock, { language: "ts", code: "const x = 42;", classes: { token: "italic" } }),
      SIZE,
    );
    expect(["const", "x", "42", ";"].map((label) => view.cell(label).italic)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("draws a copy button only with copyButton", async () => {
    const view = await mount(
      h(CodeBlock, { code: "a\nb", copyButton: true, language: "ts" }),
      SIZE,
    );
    expect(view.frame()).toContain("Copy");
    expect(view.queryByRole("button")).not.toBeNull();
    const none = await mount(h(CodeBlock, { code: "a\nb", language: "ts" }), SIZE);
    expect(none.queryByRole("button")).toBeNull();
  });

  it("draws the copy icon beside the label, keeps the name plain and drops the icon when empty", async () => {
    const icon = await mount(
      h(CodeBlock, { code: "a", copyButton: true, copyIcon: () => "\uf0c5" }),
      SIZE,
    );
    expect(icon.frame()).toContain("\uf0c5");
    expect(icon.getByRole("button", { name: "Copy" }).row).not.toBeNull();
    const bare = await mount(
      h(CodeBlock, { code: "a", copyButton: true, copyIcon: () => "" }),
      SIZE,
    );
    expect(bare.frame()).not.toContain("\uf0c5");
    expect(bare.frame()).toContain("Copy");
  });

  it("marks the lines highlightLines names", async () => {
    const view = await mount(
      h(CodeBlock, { code: "a\nb\nc\nd", highlightLines: [2, [4, 4]] }),
      SIZE,
    );
    const tinted = (label: string) => view.cell(label).background;
    expect(tinted("b")).not.toEqual(tinted("a"));
    expect(tinted("d")).toEqual(tinted("b"));
    expect(tinted("c")).toEqual(tinted("a"));
  });

  it("clips a long line unless wrap folds it between tokens", async () => {
    const code = "const alpha = beta + gamma + delta + epsilon + zeta + eta;";
    const clipped = await mount(h(CodeBlock, { code, language: "ts" }), { ...SIZE, columns: 30 });
    expect(rowsOf(clipped)).toHaveLength(1);
    const folded = await mount(h(CodeBlock, { code, language: "ts", wrap: true }), {
      ...SIZE,
      columns: 30,
    });
    const rows = rowsOf(folded).map((row) => row.trim());
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.join(" ").replaceAll(/\s+/gu, " ")).toBe(code);
  });

  it("names the language above the lines when showLanguage is set", async () => {
    const view = await mount(h(CodeBlock, { code: "x", language: "py", showLanguage: true }), SIZE);
    expect(rowsOf(view)[0]).toBe("Python");
  });

  it("caps the lines it draws and says how many are hidden", async () => {
    const code = Array.from({ length: 30 }, (_, i) => `row${String(i)}`).join("\n");
    const view = await mount(h(CodeBlock, { code, maxLines: 10 }), SIZE);
    const rows = rowsOf(view);
    expect(rows).toHaveLength(11);
    expect(rows[10]).toBe("\u2026 20 more lines");
    const custom = await mount(
      h(CodeBlock, { code, maxLines: 10, moreLabel: (hidden: number) => `+${String(hidden)}` }),
      SIZE,
    );
    expect(rowsOf(custom)[10]).toBe("+20");
  });

  it("shows the hidden lines when the note under them is pressed", async () => {
    const view = await mount(h(CodeBlock, { code: "a\nb\nc", maxLines: 2 }), SIZE);
    await view.user.press(view.getByRole("button", { name: "\u2026 1 more line" }));
    expect(rowsOf(view)).toEqual(["a", "b", "c"]);
  });

  it("draws only the range it is given and numbers it from its own position", async () => {
    const code = Array.from({ length: 5000 }, (_, i) => `line ${String(i + 1)}`).join("\n");
    const view = await mount(
      h(CodeBlock, { code, lineNumbers: true, range: { first: 2998, count: 3 } }),
      SIZE,
    );
    expect(rowsOf(view)).toEqual(["2999 line 2999", "3000 line 3000", "3001 line 3001"]);
  });

  it("highlights a window far into a large input after the budgeted parses converge", async () => {
    const code = Array.from({ length: 1200 }, (_, i) => `const v${String(i)} = ${String(i)};`).join(
      "\n",
    );
    const view = await mount(
      h(CodeBlock, { language: "ts", code, range: { first: 1000, count: 4 }, parseBudget: 300 }),
      SIZE,
    );
    // The first render could not reach line 1000 on a 300 line budget, so it showed plain text; the
    // timers the block sets continue the parse until the window is coloured.
    await eventually(() => expect(view.cell("const").bold).toBe(true));
    expect(rowsOf(view)[0]).toBe("const v1000 = 1000;");
  });
});
