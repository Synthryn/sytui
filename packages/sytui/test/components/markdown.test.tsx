import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../../src/components/markdown/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import doc from "../../../../showcase/src/docs/markdown/markdown.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { eventually } from "../support/eventually.ts";
import { mount, unmountAll } from "./support.ts";

const SIZE = { painted: true, columns: 60, rows: 30 } as const;

const ANSWER = [
  "# Release notes",
  "",
  "Draws **bold** and `chip` with a [link](https://example.com/x).",
  "",
  "- first",
  "- second",
  "",
  "1. one",
  "2. two",
  "",
  "| Name | Kind |",
  "| :--- | ---: |",
  "| Markdown | component |",
  "",
  "> quoted words",
  "",
  "```ts",
  "const answer: number = 42;",
  "```",
  "",
  "---",
].join("\n");

describe("Markdown", () => {
  afterEach(unmountAll);
  it("keeps a link it cannot open out of the Tab order without onOpenLink", async () => {
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { id: "lead", focusable: true }, h("text", null, "lead")),
        h(Markdown, {
          source: "[docs](app-address:docs)",
          appLinkSchemes: ["app-address"],
          copyable: false,
        }),
        h("view", { id: "tail", focusable: true }, h("text", null, "tail")),
      ),
    );
    // The first Tab shows "lead"; the next goes straight to "tail": the link is no stop.
    await view.user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("tail");
  });

  it("matches its doc module", async () => {
    expect(
      (
        await checkDoc(
          doc,
          new URL("../../../../showcase/src/docs/markdown/markdown.doc.tsx", import.meta.url)
            .pathname,
        )
      ).size,
    ).toBeGreaterThan(0);
  });

  it("never shows a growing table or list as text", async () => {
    const answer = "Table:\n\n| Name |\n| --- |\n| one |\n| two |\n\n1. a\n2. b";
    const view = await mount(h(Markdown, { source: "", streaming: true }), SIZE);
    const frames: string[] = [];
    for (let end = 1; end <= answer.length; end += 1) {
      await view.rerender(h(Markdown, { source: answer.slice(0, end), streaming: true }));
      frames.push(view.frame());
    }
    // A row that is only its first pipe, or an item that is only its number, stays unshown.
    const lines = frames.flatMap((frame) => frame.split("\n").map((line) => line.trim()));
    expect(lines.filter((line) => ["2.", "2"].includes(line))).toEqual([]);
    const rows = frames.slice(answer.indexOf("| one")).join("\n").split("\n");
    expect(rows.filter((line) => line.trim() === "|")).toEqual([]);
  });

  it("draws every construct of the answer as text in document order", async () => {
    const view = await mount(h(Markdown, { source: ANSWER }), SIZE);
    const frame = view.frame();
    const order = [
      "Release notes",
      "bold",
      "link",
      "first",
      "second",
      "one",
      "two",
      "Name",
      "Markdown",
      "quoted words",
      "const answer",
    ];
    const positions = order.map((word) => frame.indexOf(word));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
  });

  it("draws task items as checkboxes and leaves an open one without a fill", async () => {
    const view = await mount(
      h(Markdown, { source: "- [x] parse in Rust\n- [ ] ship the docs" }),
      SIZE,
    );
    const [checked, open] = view
      .frame()
      .split("\n")
      .map((row) => row.trim());
    expect(checked).toBe("[\u2713] parse in Rust");
    expect(open).toBe("[ ] ship the docs");
    // The list is indented one cell, and each box takes the three after it.
    for (const x of [1, 2, 3]) {
      expect(view.cellAt(0, x).background).not.toEqual(view.cellAt(0, 0).background);
      expect(view.cellAt(1, x).background).toEqual(view.cellAt(1, 0).background);
    }
  });

  it("draws a fenced block as a code card with its digits intact and a copy button", async () => {
    const view = await mount(
      h(Markdown, { source: "```ts\nconst answer: number = 42;\n```" }),
      SIZE,
    );
    const frame = view.frame();
    expect(frame).toContain("const answer: number = 42;");
    expect(frame).toContain("Copy");
    expect(view.cell("42").foreground).not.toEqual(view.cell("const").foreground);
    expect(view.getByRole("button", { name: "Copy" }).row).not.toBeNull();
  });

  it("gives the accessibility tree the roles of the document", async () => {
    const view = await mount(h(Markdown, { source: ANSWER }), SIZE);
    const roles = view.accessibility().nodes.map((node) => node.role);
    for (const role of ["heading", "list", "listitem", "row", "columnheader", "cell", "link"]) {
      expect(roles, role).toContain(role);
    }
    view.getByRole("heading", { name: "Release notes" });
    view.getByRole("link", { name: "link" });
  });

  it("places list markers before their text and numbers an ordered list", async () => {
    const view = await mount(h(Markdown, { source: "- first\n- second\n\n1. one\n2. two" }), SIZE);
    const rows = view.frame().split("\n");
    expect(rows.find((row) => row.includes("first"))).toMatch(/^\s*\u2022 first/u);
    expect(rows.find((row) => row.includes("two"))).toMatch(/^\s*2\. two/u);
  });

  it("lays a table out in columns with the header above the body", async () => {
    const view = await mount(
      h(Markdown, { source: "| Name | Kind |\n| --- | --- |\n| Ada | Dev |" }),
      SIZE,
    );
    const rows = view.frame().split("\n");
    const header = rows.findIndex((row) => /Name.*Kind/u.test(row));
    const body = rows.findIndex((row) => /Ada.*Dev/u.test(row));
    expect(header).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(header);
    expect(rows[header]?.indexOf("Kind")).toBe(rows[body]?.indexOf("Dev"));
  });

  it("stacks the cells under their headings when the columns do not fit", async () => {
    const view = await mount(
      h(Markdown, { source: "| Name | Kind |\n| --- | --- |\n| Ada | Dev |" }),
      { painted: true, columns: 9, rows: 8 },
    );
    await eventually(() => expect(view.frame()).toContain("Kind: Dev"));
    expect(view.frame()).toContain("Name: Ada");
  });

  it("calls onOpenLink with the address of a pressed link", async () => {
    const opened: string[] = [];
    const view = await mount(
      h(Markdown, {
        source: "[docs](https://example.com/x)",
        onOpenLink: (uri: string) => opened.push(uri),
      }),
      SIZE,
    );
    await view.user.press(view.getByRole("link", { name: "docs" }));
    expect(opened).toEqual(["https://example.com/x"]);
  });

  it("draws a link whose scheme the terminal refuses as plain text, not a link", async () => {
    const view = await mount(h(Markdown, { source: "[bad](javascript:alert(1))" }), SIZE);
    expect(view.frame()).toContain("bad");
    expect(view.queryByRole("link", { name: "bad" })).toBeNull();
  });

  it("shows the address of a refused link beside its label, and no address twice", async () => {
    const view = await mount(
      h(Markdown, {
        source: `[bad](javascript:alert) ![cat](cat.png) <ssh://host> [long](data:,${"x".repeat(300)})`,
      }),
      { columns: 400, rows: 6 },
    );
    const frame = view.frame();
    expect(frame).toContain("bad (javascript:alert)");
    expect(frame).toContain("[image: cat] (cat.png)");
    expect(frame.match(/ssh:\/\/host/gu)).toHaveLength(1);
    expect(frame).toContain(`long (data:,${"x".repeat(194)}…)`);
  });

  it("presses an app scheme in-app and leaves unregistered schemes as text", async () => {
    const opened: string[] = [];
    const view = await mount(
      h(Markdown, {
        source: "[one](app-address:abc) [two](other-scheme:abc) [web](https://example.com/x)",
        appLinkSchemes: ["App-Address"],
        onOpenLink: (uri: string) => opened.push(uri),
      }),
      SIZE,
    );
    expect(view.queryByRole("link", { name: "two" })).toBeNull();
    await view.user.press(view.getByRole("link", { name: "one" }));
    await view.user.press(view.getByRole("link", { name: "web" }));
    expect(opened).toEqual(["app-address:abc", "https://example.com/x"]);
  });

  it("an app scheme link takes focus from the keyboard", async () => {
    const opened: string[] = [];
    const view = await mount(
      h(Markdown, {
        source: "[one](app-address:abc)",
        appLinkSchemes: ["app-address"],
        copyable: false,
        onOpenLink: (uri: string) => opened.push(uri),
      }),
      SIZE,
    );
    await view.user.keyboard("{Tab}{Enter}");
    expect(opened).toEqual(["app-address:abc"]);
  });

  it("ignores app schemes that are malformed or already terminal-safe", async () => {
    const view = await mount(
      h(Markdown, {
        source: "[bad](javascript:alert(1))",
        appLinkSchemes: ["javascript:", "bad scheme", "https"],
      }),
      SIZE,
    );
    expect(view.queryByRole("link", { name: "bad" })).toBeNull();
  });

  it("colours a chip with the muted surface and a link with the ring colour", async () => {
    const view = await mount(
      h(Markdown, { source: "a `chip` and [link](https://example.com)" }),
      SIZE,
    );
    expect(view.cell("chip").background).not.toEqual(view.cell("a ").background);
    expect(view.cell("link").underline).toBe(true);
  });

  it("repaints from the class map: a replaced heading class changes the drawn heading", async () => {
    const view = await mount(h(Markdown, { source: "# Title" }), SIZE);
    const before = view.cell("Title").foreground;
    await view.rerender(
      h(Markdown, { source: "# Title", classes: { heading1: "text-destructive font-bold" } }),
    );
    expect(view.cell("Title").foreground).not.toEqual(before);
  });

  it("copies the rendered text with the copy key and the source with copyAs source", async () => {
    const source = "# Title\n\nSome **bold** text";
    const copied: string[] = [];
    const view = await mount(
      h(Markdown, { source, onCopy: (text: string) => copied.push(text) }),
      SIZE,
    );
    await view.user.keyboard("{Tab}y");
    await view.rerender(
      h(Markdown, { source, copyAs: "source", onCopy: (text: string) => copied.push(text) }),
    );
    await view.user.keyboard("y");
    expect(copied).toEqual(["Title\n\nSome bold text", source]);
  });

  it("draws and copies used footnotes at the end in the order of their references", async () => {
    const copied: string[] = [];
    const source =
      "[^b]: second\n\none[^a] two[^b]\n\n[^c]: unused\n\n[^a]: first\n\n[site](https://a.io)";
    const view = await mount(
      h(Markdown, { source, onCopy: (text: string) => copied.push(text) }),
      SIZE,
    );
    expect(view.frame()).toMatch(/one\[a\] two\[b\][^]*site[^]*\[a\] first[^]*\[b\] second/u);
    expect(view.frame()).not.toContain("unused");
    await view.user.keyboard("{Tab}y");
    expect(copied).toEqual(["one[a] two[b]\n\nsite\n\n\n\n[a] first\n\n[b] second"]);
  });

  it("copies a refused link with the address it shows, and an app link by its label", async () => {
    const copied: string[] = [];
    const view = await mount(
      h(Markdown, {
        source: "[bad](javascript:alert) and [in app](app-address:abc)\n\n- ![cat](cat.png)",
        appLinkSchemes: ["app-address"],
        onCopy: (text: string) => copied.push(text),
      }),
      SIZE,
    );
    await view.user.keyboard("{Tab}y");
    expect(copied).toEqual(["bad (javascript:alert) and in app\n\n• cat (cat.png)"]);
  });

  it("is not focusable and ignores the copy key when copyable is off", async () => {
    const copied: string[] = [];
    const view = await mount(
      h(Markdown, { source: "text", copyable: false, onCopy: (text: string) => copied.push(text) }),
      SIZE,
    );
    await view.user.keyboard("{Tab}y");
    expect(copied).toEqual([]);
  });

  it("wraps a word wider than the line in every shape instead of cutting it", async () => {
    const word = "/usr/local/lib/abcdefghijklmnopqrstuvwxyz0123456789/END";
    const shapes = {
      paragraph: word,
      heading: `# ${word}`,
      list: `- ${word}`,
      quote: `> ${word}`,
      bold: `**${word}**`,
      link: `[${word}](https://example.com)`,
      table: `| a |\n| - |\n| ${word} |`,
    };
    for (const [shape, source] of Object.entries(shapes)) {
      const view = await mount(h(Markdown, { source }), { ...SIZE, columns: 24 });
      // Borders, markers and padding sit between the rows of one word.
      const drawn = view.frame().replace(/[^a-zA-Z0-9/]/gu, "");
      expect(drawn, shape).toContain(word);
      await unmountAll();
    }
  });

  it("grows by streaming: appended text appears and earlier blocks stay drawn", async () => {
    const view = await mount(
      h(Markdown, { source: "# Title\n\nfirst paragraph", streaming: true }),
      SIZE,
    );
    await view.rerender(
      h(Markdown, { source: "# Title\n\nfirst paragraph\n\nsecond **bo", streaming: true }),
    );
    expect(view.frame()).toContain("first paragraph");
    expect(view.frame()).toContain("second **bo");
    await view.rerender(
      h(Markdown, { source: "# Title\n\nfirst paragraph\n\nsecond **bold**", streaming: true }),
    );
    expect(view.frame()).toContain("second bold");
    expect(view.frame()).not.toContain("**");
  });
});
