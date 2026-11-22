import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { loadNativeMarkup } from "../../src/host/index.ts";
import { CodeBlock } from "../../src/components/code-block/index.ts";
import {
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
  markdownRenderedText,
  type MarkdownClasses,
} from "../../src/components/markdown/index.ts";
import {
  renderBlock,
  type MarkdownRenderOptions,
} from "../../src/components/markdown/markdown-render.ts";

const markup = (() => {
  const provider = loadNativeMarkup();
  if (provider === undefined) throw new Error("the native artifact has no markup provider");
  return provider;
})();

const OPTIONS: MarkdownRenderOptions = {
  classes: MARKDOWN_CLASSES,
  markers: MARKDOWN_DEFAULTS.markers,
  imageLabel: MARKDOWN_DEFAULTS.imageLabel,
  alertTitle: MARKDOWN_DEFAULTS.alertTitle,
  codeBlock: {},
};

function build(source: string, options: Partial<MarkdownRenderOptions> = {}): ReactElement[] {
  const merged = { ...OPTIONS, ...options };
  return markup
    .parseMarkdown(source)
    .map((node, index) => renderBlock(node, index, merged))
    .filter((element): element is ReactElement => element !== null);
}

type Props = Record<string, unknown> & { readonly children?: ReactNode };

const propsOf = (element: ReactElement): Props => element.props as Props;

function kids(element: ReactElement): ReactNode[] {
  const { children } = propsOf(element);
  return children === undefined
    ? []
    : Array.isArray(children)
      ? (children as ReactNode[])
      : [children];
}

function elementsOf(element: ReactElement): ReactElement[] {
  return kids(element).filter(isValidElement) as ReactElement[];
}

/** The text content of a tree of elements, the way the host would lay it out. */
function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (!isValidElement(node)) return "";
  return kids(node).map(textOf).join("");
}

function walk(element: ReactElement, visit: (element: ReactElement) => void): void {
  visit(element);
  for (const child of elementsOf(element)) walk(child, visit);
}

describe("Markdown element structure", () => {
  it("draws a heading as the h tag of its level with the heading class", () => {
    const [h2, h6] = build("## Two\n\n###### Six");
    expect([h2?.type, h6?.type]).toEqual(["h2", "h6"]);
    expect(propsOf(h2 as ReactElement).className).toBe(MARKDOWN_CLASSES.heading2);
    expect(propsOf(h6 as ReactElement).className).toBe(MARKDOWN_CLASSES.heading6);
    expect(textOf(h2)).toBe("Two");
  });

  it("nests emphasis, strong, strikethrough and code chips as inline elements of one paragraph", () => {
    const [paragraph] = build("a *b* **c** ~~d~~ `e` f");
    expect(paragraph?.type).toBe("p");
    const inline = elementsOf(paragraph as ReactElement);
    expect(inline.map((el) => el.type)).toEqual(["em", "strong", "s", "code"]);
    expect(inline.map((el) => propsOf(el).className)).toEqual([
      MARKDOWN_CLASSES.emphasis,
      MARKDOWN_CLASSES.strong,
      MARKDOWN_CLASSES.strikethrough,
      MARKDOWN_CLASSES.inlineCode,
    ]);
    expect(textOf(paragraph)).toBe("a b c d e f");
  });

  it("turns a safe link into a link element with its href and title and refuses an unsafe scheme", () => {
    const [safe] = build('[docs](https://example.com/a "T")');
    const [anchor] = elementsOf(safe as ReactElement);
    expect(propsOf(anchor as ReactElement)).toMatchObject({
      href: "https://example.com/a",
      title: "T",
      kind: "link",
      className: MARKDOWN_CLASSES.link,
    });
    const [unsafe] = build("[bad](javascript:alert(1))");
    const [stand] = elementsOf(unsafe as ReactElement);
    expect(stand?.type).toBe("span");
    expect(propsOf(stand as ReactElement).href).toBeUndefined();
    expect(textOf(unsafe)).toBe("bad");
  });

  it("links a bare address in running text", () => {
    const [paragraph] = build("see https://x.y/a, ok");
    const [anchor] = elementsOf(paragraph as ReactElement);
    expect(propsOf(anchor as ReactElement).href).toBe("https://x.y/a");
    expect(textOf(paragraph)).toBe("see https://x.y/a, ok");
  });

  it("stands in a label for an image", () => {
    const [paragraph] = build("![a chart](https://x.y/c.png)");
    expect(textOf(paragraph)).toBe("[image: a chart]");
  });

  it("draws nested lists with a marker column, bullets by depth and ordered numbers", () => {
    const [list] = build("- a\n  - b\n    - c\n\n3. x\n4. y");
    expect(list?.type).toBe("ul");
    const item = elementsOf(list as ReactElement)[0] as ReactElement;
    expect(item.type).toBe("li");
    const [marker, body] = elementsOf(item);
    expect(textOf(marker)).toBe("\u2022");
    const nested = elementsOf(body as ReactElement).find((el) => el.type === "ul") as ReactElement;
    const nestedMarker = elementsOf(elementsOf(nested)[0] as ReactElement)[0] as ReactElement;
    expect(textOf(nestedMarker)).toBe("\u25e6");
    const [, ordered] = build("- a\n\n3. x\n4. y");
    expect(ordered?.type).toBe("ol");
    expect(elementsOf(ordered as ReactElement).map((li) => textOf(elementsOf(li)[0]))).toEqual([
      "3.",
      "4.",
    ]);
  });

  it("marks task items with their box and records the state", () => {
    const [list] = build("- [x] done\n- [ ] todo");
    const items = elementsOf(list as ReactElement);
    expect(items.map((li) => propsOf(li)["data-task"])).toEqual(["checked", "unchecked"]);
    expect(items.map((li) => textOf(elementsOf(li)[0]))).toEqual(["[x]", "[ ]"]);
  });

  it("draws a table with a header row and per-column alignment classes", () => {
    const [table] = build("| a | b |\n|:-:|--:|\n| 1 | 2 |");
    expect(table?.type).toBe("table");
    const [thead, tbody] = elementsOf(table as ReactElement);
    expect([thead?.type, tbody?.type]).toEqual(["thead", "tbody"]);
    const headCells = elementsOf(elementsOf(thead as ReactElement)[0] as ReactElement);
    expect(headCells.map((cell) => cell.type)).toEqual(["th", "th"]);
    expect(headCells.map((cell) => propsOf(cell)["data-align"])).toEqual(["center", "right"]);
    expect(String(propsOf(headCells[0] as ReactElement).className)).toContain(
      MARKDOWN_CLASSES.alignCenter,
    );
    expect(String(propsOf(headCells[1] as ReactElement).className)).toContain(
      MARKDOWN_CLASSES.alignRight,
    );
    const bodyCells = elementsOf(elementsOf(tbody as ReactElement)[0] as ReactElement);
    expect(bodyCells.map((cell) => cell.type)).toEqual(["td", "td"]);
    expect(bodyCells.map(textOf)).toEqual(["1", "2"]);
  });

  it("draws a quote and a GFM alert with its title line", () => {
    const [quote, alert] = build("> quoted\n\n> [!WARNING]\n> careful");
    expect(propsOf(quote as ReactElement)["data-alert"]).toBeUndefined();
    expect(propsOf(alert as ReactElement)["data-alert"]).toBe("warning");
    expect(String(propsOf(alert as ReactElement).className)).toContain(
      MARKDOWN_CLASSES.alertWarning,
    );
    expect(textOf(alert)).toBe("Warningcareful");
  });

  it("hands a fence to CodeBlock with its language and code", () => {
    const [block] = build("```ts title=a\nconst x = 1;\n```");
    expect(block?.type).toBe(CodeBlock);
    expect(propsOf(block as ReactElement)).toMatchObject({ language: "ts", code: "const x = 1;" });
  });

  it("draws a thematic break as a rule", () => {
    expect(build("---")[0]?.type).toBe("hr");
  });

  it("keeps raw HTML as text and never as an element", () => {
    const [paragraph] = build("a <b>x</b> c");
    expect(elementsOf(paragraph as ReactElement)).toEqual([]);
    expect(textOf(paragraph)).toBe("a <b>x</b> c");
  });
});

describe("Markdown customization", () => {
  const EVERYTHING = [
    "# h1\n\n## h2\n\n### h3\n\n#### h4\n\n##### h5\n\n###### h6",
    "p **strong** *emphasis* ~~strike~~ `code` [link](https://x.y) ![alt](https://x.y/i.png)",
    "> quote\n\n> [!NOTE]\n> n\n\n> [!TIP]\n> t\n\n> [!IMPORTANT]\n> i\n\n> [!WARNING]\n> w\n\n> [!CAUTION]\n> c",
    "- a\n- b\n\n1. a\n2. b",
    "---",
    "| l | c | r |\n|:--|:-:|--:|\n| 1 | 2 | 3 |",
    "```ts\nx\n```",
  ].join("\n\n");

  it("lets every key of the class map be replaced and observes each replacement in the tree", () => {
    const marked = Object.fromEntries(
      Object.keys(MARKDOWN_CLASSES).map((key) => [key, `mark-${key}`]),
    ) as unknown as MarkdownClasses;
    const seen = new Set<string>();
    for (const element of build(EVERYTHING, { classes: marked })) {
      walk(element, (el) => {
        const className = propsOf(el).className;
        if (typeof className === "string") for (const name of className.split(" ")) seen.add(name);
      });
    }
    // `root` belongs to the document element, which the mounted tests cover.
    const missing = Object.keys(MARKDOWN_CLASSES).filter(
      (key) => key !== "root" && !seen.has(`mark-${key}`),
    );
    expect(missing).toEqual([]);
  });

  it("takes the bullets, ordered suffix and task boxes from the markers", () => {
    const markers = {
      bullets: ["*"],
      orderedSuffix: ")",
      taskChecked: "(x)",
      taskUnchecked: "( )",
    };
    const [ul, ol, tasks] = build("- a\n\n1. a\n\n- [x] t", { markers });
    const marker = (list: ReactElement | undefined): string =>
      textOf(elementsOf(elementsOf(list as ReactElement)[0] as ReactElement)[0]);
    expect([marker(ul), marker(ol), marker(tasks)]).toEqual(["*", "1)", "(x)"]);
  });

  it("takes the image label and the alert title from functions", () => {
    const [image, alert] = build("![a](https://x.y/i.png)\n\n> [!NOTE]\n> n", {
      imageLabel: (alt) => `<${alt}>`,
      alertTitle: (kind) => kind.toUpperCase(),
    });
    expect(textOf(image)).toBe("<a>");
    expect(textOf(alert)).toBe("NOTEn");
  });

  it("passes the code block props through to every fence, with its class added", () => {
    const [block] = build("```ts\nx\n```", {
      codeBlock: { lineNumbers: true, className: "custom" },
      classes: { ...MARKDOWN_CLASSES, codeBlock: "fenced" },
    });
    expect(propsOf(block as ReactElement)).toMatchObject({
      lineNumbers: true,
      className: "custom fenced",
    });
  });
});

describe("Markdown copy text", () => {
  it("renders what is drawn, with list markers, table rows and code, and no markup characters", () => {
    const blocks = markup.parseMarkdown(
      "# Title\n\nSome **bold** and `code`.\n\n- a\n- [x] b\n\n| h1 | h2 |\n|--|--|\n| 1 | 2 |\n\n```\nx = 1\n```",
    );
    expect(markdownRenderedText(blocks, MARKDOWN_DEFAULTS.markers)).toBe(
      "Title\n\nSome bold and code.\n\n\u2022 a\n[x] b\n\nh1\th2\n1\t2\n\nx = 1",
    );
  });
});
