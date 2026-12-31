import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiffView, DIFF_VIEW_CLASSES } from "../../src/components/diff-view/index.ts";
import { TextSelectionController } from "../../src/controllers/index.ts";
import { createHostedApp } from "../../src/react-app.ts";
import doc from "../../../../showcase/src/docs/diff-view/diff-view.doc.tsx";
import { appOptions, TestInput, TestOutput } from "../public-facade-fixtures.ts";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll } from "./support.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";

const SIZE = { painted: true, columns: 60, rows: 24 } as const;

const PATCH = [
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,4 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  " const d = 5;",
  "",
].join("\n");

/** The rows of the frame without the block's one row of vertical padding. */
const rows = (view: { frame: () => string }): string[] =>
  view
    .frame()
    .split("\n")
    .slice(1)
    .map((row) => row.trimEnd());

const lines = (count: number, changed?: number): string =>
  Array.from({ length: count }, (_, i) =>
    i + 1 === changed ? "CHANGED" : `line ${String(i + 1)}`,
  ).join("\n") + "\n";

/** 200 lines that each differ from their pair in one word. */
const edited = (word: string): string =>
  Array.from({ length: 200 }, (_, at) => `zzmarker ${word} ${String(at)}`).join("\n") + "\n";

describe("DiffView", () => {
  afterEach(unmountAll);

  it("matches its doc module", async () => {
    expect(
      (
        await checkDoc(
          doc,
          new URL("../../../../showcase/src/docs/diff-view/diff-view.doc.tsx", import.meta.url)
            .pathname,
        )
      ).size,
    ).toBeGreaterThan(0);
  });

  it("draws a unified patch with a file row, hunk header, numbers, markers and code", async () => {
    const view = await mount(h(DiffView, { patch: PATCH }), SIZE);
    const text = rows(view).map((row) => row.slice(1));
    expect(text.slice(0, 7)).toEqual([
      "src/a.ts",
      "@@ -1,4 +1,4 @@",
      "1 1   const a = 1;",
      "2   - const b = 2;",
      "  2 + const b = 3;",
      "3 3   const c = 4;",
      "4 4   const d = 5;",
    ]);
  });

  it("breaks a wrapped line between words, not where a changed run starts", async () => {
    const name =
      "const veryLongIdentifierName = someFunction(argumentOne, argumentTwo, argumentThree);";
    const props = { oldText: `${name}\n`, newText: `${name}2\n`, language: "plain" } as const;
    const view = await mount(h(DiffView, { ...props, wrap: true, lineNumbers: false }), {
      ...SIZE,
      columns: 46,
    });
    // Four of the 46 columns hold the padding and the marker. "= someFunction(argumentOne," would
    // end at 56 and "argumentThree);" at 54, so each starts a row; the changed "2" is part of the
    // last word.
    const drawn = rows(view).map((row) => row.trim());
    expect(drawn.filter((row) => row !== "").slice(-6)).toEqual([
      "- const veryLongIdentifierName =",
      "someFunction(argumentOne, argumentTwo,",
      "argumentThree);",
      "+ const veryLongIdentifierName =",
      "someFunction(argumentOne, argumentTwo,",
      "argumentThree);2",
    ]);
  });

  it("marks the changed words of an edited line on both sides", async () => {
    const view = await mount(h(DiffView, { patch: PATCH, lineNumbers: false }), SIZE);
    const drawn = view.frame().split("\n");
    for (const [before, word] of [
      ["- const b = ", "2"],
      ["+ const b = ", "3"],
    ] as const) {
      const row = drawn.findIndex((line) => line.includes(`${before}${word}`));
      const start = String(drawn[row]).indexOf(before);
      const changed = view.cellAt(row, start + before.length);
      expect(changed.text).toBe(word);
      // "const" is the same on both sides and keeps the line's own tint.
      expect(changed.background).not.toEqual(view.cellAt(row, start + 2).background);
    }
  });

  it("compares words only for the lines it draws", async () => {
    const match = vi.spyOn(String.prototype, "match");
    try {
      const view = await mount(
        h(DiffView, {
          oldText: edited("before"),
          newText: edited("after"),
          language: "plain",
          maxRows: 20,
        }),
        SIZE,
      );
      expect(view.frame()).toContain("zzmarker before 0");
      const compared = match.mock.contexts.filter((line) => String(line).startsWith("zzmarker"));
      // A compared pair splits both of its lines into words: all 200 pairs would be 400 splits.
      expect(compared.length).toBeGreaterThan(0);
      expect(compared.length).toBeLessThanOrEqual(2 * 20);
    } finally {
      match.mockRestore();
    }
  });

  it("tints added and removed rows and colours their markers", async () => {
    const view = await mount(h(DiffView, { patch: PATCH }), SIZE);
    const added = view.cell("const b = 3;");
    const removed = view.cell("const b = 2;");
    const context = view.cell("const a = 1;");
    // A faint wash may fall in one palette step for both; the markers tell the two apart.
    expect(added.background).not.toEqual(context.background);
    expect(removed.background).not.toEqual(context.background);
    expect(view.cell("+ const b").foreground).not.toEqual(view.cell("- const b").foreground);
  });

  it("colours added lines with the success token and removed lines with destructive", async () => {
    const view = await mount(
      h("div", { className: "flex flex-col" }, [
        h(DiffView, { key: "diff", patch: PATCH }),
        h("span", { key: "ok", className: "text-success" }, "SUCCESS"),
        h("span", { key: "bad", className: "text-destructive" }, "DANGER"),
      ]),
      SIZE,
    );
    expect(view.cell("+ const b").foreground).toEqual(view.cell("SUCCESS").foreground);
    expect(view.cell("- const b").foreground).toEqual(view.cell("DANGER").foreground);
    expect(view.cell("+ const b").foreground).not.toEqual(view.cell("- const b").foreground);
  });

  it("puts the token class on every run", async () => {
    expect(DIFF_VIEW_CLASSES.token).toContain("font-mono");
    const view = await mount(h(DiffView, { patch: PATCH, classes: { token: "italic" } }), SIZE);
    expect(["const a", "b", "3"].map((label) => view.cell(label).italic)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("sets gutters and markers in the monospace face, so their columns line up on the pixel route", () => {
    expect(DIFF_VIEW_CLASSES.gutter).toContain("font-mono");
    expect(DIFF_VIEW_CLASSES.marker).toContain("font-mono");
    expect(DIFF_VIEW_CLASSES.markerAdded).toContain("font-mono");
    expect(DIFF_VIEW_CLASSES.markerRemoved).toContain("font-mono");
  });

  it("fills the width it is given", async () => {
    const view = await mount(h(DiffView, { patch: PATCH }), { ...SIZE, columns: 50 });
    const last = view.cellAt(1, 49);
    expect(last.background).toEqual(view.cellAt(1, 1).background);
  });

  it("highlights the code with the engine's token classes", async () => {
    const view = await mount(h(DiffView, { patch: PATCH }), SIZE);
    expect(view.cell("const a").bold).toBe(true);
  });

  it("draws split mode with the old side left and the new side right of one row", async () => {
    const view = await mount(h(DiffView, { patch: PATCH, mode: "split", splitMinWidth: 40 }), {
      ...SIZE,
      columns: 80,
    });
    const text = rows(view).map((row) => row.slice(1));
    const [changed] = text.filter((row) => row.includes("const b = 2;"));
    expect(changed).toMatch(/- const b = 2;\s+2 \+ const b = 3;/);
    expect(text.filter((row) => row.includes("const b")).length).toBe(1);
    const [context] = text.filter((row) => row.includes("const a = 1;"));
    expect(context).toMatch(/const a = 1;.*const a = 1;/);
  });

  it("falls back to unified when the view is narrower than splitMinWidth", async () => {
    const view = await mount(h(DiffView, { patch: PATCH, mode: "split" }), SIZE);
    expect(rows(view).filter((row) => row.includes("const b")).length).toBe(2);
  });

  it("diffs two texts in the engine and folds the long unchanged runs", async () => {
    const view = await mount(
      h(DiffView, { oldText: lines(30), newText: lines(30, 15), fileName: "x.txt" }),
      SIZE,
    );
    const text = rows(view);
    expect(text.some((row) => row.includes("... 11 unchanged lines"))).toBe(true);
    expect(text.some((row) => row.includes("line 12"))).toBe(true);
    expect(text.some((row) => row.includes("line 5"))).toBe(false);
    expect(text.some((row) => row.includes("CHANGED"))).toBe(true);
  });

  it("lists a renamed file and says when a last line has no line break", async () => {
    const patch = [
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      "diff --git a/c.txt b/c.txt",
      "--- a/c.txt",
      "+++ b/c.txt",
      "@@ -1 +1 @@",
      "-before",
      "+after",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const view = await mount(h(DiffView, { patch }), SIZE);
    expect(view.frame()).toContain("renamed");
    expect(view.frame()).toContain("new.ts");
    expect(view.frame()).not.toContain("No changes");
    expect(view.frame()).toContain("no newline at end");
  });

  it("expands a folded run when its button is pressed", async () => {
    const view = await mount(
      h(DiffView, { oldText: lines(30), newText: lines(30, 15), fileName: "x.txt" }),
      { ...SIZE, rows: 50 },
    );
    await view.user.press(view.getByRole("button", { name: "... 11 unchanged lines" }));
    const text = rows(view);
    expect(text.some((row) => row.includes("... 11 unchanged lines"))).toBe(false);
    expect(text.some((row) => row.includes("line 5"))).toBe(true);
    // The run after the change is a separate fold and stays folded.
    expect(text.some((row) => row.includes("... 12 unchanged lines"))).toBe(true);
    expect(text.some((row) => row.includes("line 30"))).toBe(false);
  });

  it("the showcase demo has a folded run that Tab reaches and paints", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex flex-col" },
        h("view", { focusable: true }, h("text", null, "lead")),
        h(doc.Demo),
      ),
      SIZE,
    );
    const cells = (): string =>
      JSON.stringify(Array.from({ length: SIZE.columns }, (_, column) => view.cellAt(5, column)));
    const before = cells();
    await view.user.keyboard("{Tab}{Tab}");
    expect(cells()).not.toBe(before);
  });

  it("folds nothing when context is Infinity", async () => {
    const view = await mount(
      h(DiffView, { oldText: lines(30), newText: lines(30, 15), context: Infinity }),
      { ...SIZE, rows: 50 },
    );
    expect(rows(view).some((row) => row.includes("unchanged lines"))).toBe(false);
  });

  it("says so when nothing changed", async () => {
    const view = await mount(h(DiffView, { oldText: "a\n", newText: "a\n" }), SIZE);
    expect(view.frame()).toContain("No changes");
  });

  it("draws only the window of rows a range names", async () => {
    const view = await mount(h(DiffView, { patch: PATCH, range: { first: 2, count: 2 } }), SIZE);
    const text = rows(view).join("\n");
    expect(text).toContain("const a = 1;");
    expect(text).toContain("const b = 2;");
    expect(text).not.toContain("const c = 4;");
    expect(text).not.toContain("@@");
  });

  it("refuses to draw without a patch or both texts", async () => {
    await expect(mount(h(DiffView, { oldText: "a" }), SIZE)).rejects.toThrow(
      /patch, or both oldText and newText/,
    );
  });
});

interface SpanAt {
  readonly row: number;
  readonly text: string;
  readonly selectable?: boolean;
}

async function spansOf(element: ReactElement): Promise<readonly SpanAt[]> {
  const selection = new TextSelectionController({ active: true });
  const output = new TestOutput();
  output.columns = 100;
  output.rows = 20;
  const app = createHostedApp({
    ...appOptions(new TestInput(), output),
    element,
    textSelection: selection,
  });
  await app.start();
  await app.whenIdle();
  const spans = selection.snapshot.frame?.spans ?? [];
  await app.close();
  return spans;
}

function byRow(spans: readonly SpanAt[]): string[] {
  const out = new Map<number, string>();
  for (const span of spans) out.set(span.row, `${out.get(span.row) ?? ""}${span.text}`);
  return [...out.values()].map((row) => row.trim());
}

const patch = (...parts: string[]): string => `${parts.join("\n")}\n`;

const frameOf = async (element: ReactElement, columns = 60): Promise<string> =>
  (await mount(element, { columns, rows: 24 })).frame();

const fourRows = (newText: string): ReactElement =>
  h(DiffView, { oldText: "gone\n", newText, maxRows: 4 });

describe("DiffView reading patches and texts", () => {
  afterEach(unmountAll);

  it("reads the names git writes in quotes, and finds their language", async () => {
    const quoted = '"a/caf\\303\\251 \\"x\\".ts"';
    const view = await mount(
      h(DiffView, {
        patch: patch(
          `diff --git ${quoted} ${quoted.replace('"a/', '"b/')}`,
          `--- ${quoted}`,
          `+++ ${quoted.replace('"a/', '"b/')}`,
          "@@ -1 +1 @@",
          "-const a = 1;",
          "+const a = 2;",
        ),
      }),
      SIZE,
    );
    expect(rows(view)[0]?.trim()).toBe('caf\u00e9 "x".ts');
    expect(view.cell("const").bold).toBe(true);
  });

  it("is as wide as its longest line in a box that fits its content, unified and split", async () => {
    const line = "const answer = computeTheAnswer(question);";
    const props = { oldText: `${line}\n`, newText: `${line} // 42\n` };
    for (const mode of ["unified", "split"] as const) {
      const box = h("div", { className: "w-fit" }, h(DiffView, { ...props, mode }));
      const frame = await frameOf(box, 120);
      expect(frame).toContain(`${line} // 42`);
      expect(frame.split("\n").some((row) => row.split(line).length === 3)).toBe(mode === "split");
      const bare = h(DiffView, { ...props, newText: line, mode });
      expect(await frameOf(h("div", { className: "w-fit" }, bare), 160)).toContain(
        "\\ no newline at end",
      );
    }
  });

  it("names a renamed and a binary file also without file headers", async () => {
    const frame = await frameOf(
      h(DiffView, {
        fileHeaders: false,
        patch: patch(
          "diff --git a/old.ts b/new.ts",
          "rename from old.ts",
          "rename to new.ts",
          "diff --git a/a.png b/a.png",
          "Binary files a/a.png and b/a.png differ",
        ),
      }),
    );
    expect(frame).toContain("old.ts -> new.ts  (renamed)");
    expect(frame).toContain("a.png  (binary)");
  });

  it.each([
    ["a\nb", "a\nb\n", ["- b \\ no newline at end", "+ b"]],
    ["a\nb\n", "a\nb", ["- b", "+ b \\ no newline at end"]],
    ["a", "a\nc\n", ["- a \\ no newline at end", "+ a", "+ c"]],
    ["a\nb\n", "a", ["- a", "- b", "+ a \\ no newline at end"]],
    ["a\nb", "a\nc\n", ["- b \\ no newline at end", "+ c"]],
  ])("shows a change of the last line break from %j to %j", async (oldText, newText, changed) => {
    const frame = await frameOf(h(DiffView, { oldText, newText, lineNumbers: false }));
    const drawn = frame.split("\n").map((row) => row.trim());
    expect(drawn.filter((row) => /^[+-]/u.test(row))).toEqual(changed);
    expect(frame).not.toContain("No changes");
  });

  it("says what a patch says about a file in the reader's language", async () => {
    const frame = await frameOf(
      h(
        I18nProvider,
        { locale: "de-DE" },
        h(DiffView, {
          patch: patch(
            "diff --git a/a b/a",
            "new file mode 100644",
            "old mode 100644",
            "new mode 100755",
            "--- /dev/null",
            "+++ b/a",
            "@@ -0,0 +1 @@",
            "+x",
            "\\ No newline at end of file",
          ),
        }),
      ),
    );
    expect(frame).toContain("(neue Datei, Modus 100644 -> 100755)");
    expect(frame).toContain("\\ kein Zeilenumbruch am Ende");
  });

  it("marks a long line that is cut", async () => {
    const frame = await frameOf(
      h(DiffView, { oldText: `${"word ".repeat(30)}\n`, newText: "short\n" }),
      40,
    );
    expect(frame.split("\n").find((row) => row.includes("word"))).toContain("\u2026");
  });

  it("draws more rows when the note under a capped diff is pressed", async () => {
    const newText = lines(12);
    const view = await mount(fourRows(newText), SIZE);
    await view.user.press(view.getByText("more rows", { exact: false }));
    expect(view.frame()).toContain("line 6");
    expect(view.frame()).not.toContain("line 7");
    // Text that only grew keeps what was opened; other text starts again.
    await view.rerender(fourRows(`${newText}line 13\n`));
    expect(view.frame()).toContain("line 6");
    await view.rerender(fourRows(lines(12, 1)));
    expect(view.frame()).not.toContain("line 6");
  });
});

describe("copying a diff", () => {
  it("leaves the line numbers and markers out of what a unified selection copies", async () => {
    const spans = await spansOf(h(DiffView, { patch: PATCH, fileHeaders: false }));
    const copyable = spans.filter((span) => span.selectable === true);
    expect(byRow(copyable)).toEqual([
      "const a = 1;",
      "const b = 2;",
      "const b = 3;",
      "const c = 4;",
      "const d = 5;",
    ]);
    const drawn = spans.filter((span) => span.selectable !== true).map((span) => span.text);
    expect(drawn.join("")).toContain("@@ -1,4 +1,4 @@");
  });

  it("copies the code of both sides, without gutters, from a split selection", async () => {
    const spans = await spansOf(
      h(DiffView, { patch: PATCH, mode: "split", splitMinWidth: 10, fileHeaders: false }),
    );
    const copyable = spans.filter((span) => span.selectable === true);
    const rowsCopied = byRow(copyable);
    expect(rowsCopied).toContain("const b = 2;const b = 3;");
    expect(rowsCopied.every((row) => !/^[0-9+-]/.test(row))).toBe(true);
  });
});
