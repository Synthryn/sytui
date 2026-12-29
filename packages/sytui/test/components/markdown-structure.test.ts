import {
  Children,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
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
import { createFixture } from "../direct-events-helpers.ts";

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

type Component = (props: unknown) => ReactElement;

const isComponent = (type: unknown): type is Component => typeof type === "function";

/**
 * What a component element renders, so far laid out `width` columns wide when one is given. A table
 * is a component: it stacks its cells once it learns its width.
 */
function expanded(element: ReactElement | undefined, width?: number): ReactElement {
  const { type, props } = present(element);
  if (!isComponent(type)) throw new Error("expected a component element");
  const fixture = createFixture();
  let output: ReactElement | undefined;
  const Probe = (): null => {
    output = type(props);
    return null;
  };
  fixture.root.render(createElement(Probe));
  fixture.root.take();
  if (width !== undefined) {
    const { onLayoutChange } = propsOf(output);
    if (!isComponent(onLayoutChange)) throw new Error("expected a layout listener");
    fixture.root.flushSync(() => onLayoutChange({ contentRect: { width } }));
    fixture.root.take();
  }
  return present(output);
}

type Props = Record<string, unknown> & { readonly children?: ReactNode };

function present(element: ReactElement | undefined): ReactElement {
  if (element === undefined) throw new Error("expected an element");
  return element;
}

function isProps(value: unknown): value is Props {
  return typeof value === "object" && value !== null;
}

function propsOf(element: ReactElement | undefined): Props {
  const { props } = present(element);
  if (!isProps(props)) throw new Error("expected element props");
  return props;
}

function kids(element: ReactElement | undefined): ReactNode[] {
  return Children.toArray(propsOf(element).children);
}

function elementsOf(element: ReactElement | undefined): ReactElement[] {
  return kids(element).filter((node): node is ReactElement => isValidElement(node));
}

function classNamesOf(element: ReactElement): string[] {
  const { className } = propsOf(element);
  return typeof className === "string" ? className.split(" ") : [];
}

function textOf(node: ReactNode): string {
  if (typeof node === "string") return node;
  if (!isValidElement(node)) return "";
  return kids(node).map(textOf).join("");
}

function isClassMap(
  value: Record<string, unknown>,
): value is MarkdownClasses & Record<string, string> {
  return Object.keys(MARKDOWN_CLASSES).every((key) => typeof value[key] === "string");
}

function markedClasses(): MarkdownClasses {
  const marked = Object.fromEntries(
    Object.keys(MARKDOWN_CLASSES).map((key) => [key, `mark-${key}`]),
  );
  if (!isClassMap(marked)) throw new Error("expected a complete class map");
  return marked;
}

/** The inline elements of a paragraph in order, looking through the word rows and bare words text is flowed in. */
function inlineElementsOf(element: ReactElement | undefined): ReactElement[] {
  return elementsOf(element).flatMap((child) => {
    if (child.type === "div" && propsOf(child).className === "flex flex-row min-w-0") {
      return inlineElementsOf(child);
    }
    return child.type === "span" &&
      propsOf(child).className === "whitespace-pre-wrap min-w-0 break-words"
      ? []
      : [child];
  });
}

function firstMarkerText(list: ReactElement | undefined): string {
  return textOf(elementsOf(elementsOf(list)[0])[0]);
}

function walk(element: ReactElement, visit: (element: ReactElement) => void): void {
  visit(element);
  for (const child of elementsOf(element)) walk(child, visit);
}

describe("Markdown element structure", () => {
  it("draws a heading as the h tag of its level with the heading class", () => {
    const [h2, h6] = build("## Two\n\n###### Six");
    expect([h2?.type, h6?.type]).toEqual(["h2", "h6"]);
    expect(propsOf(h2).className).toBe(`${MARKDOWN_CLASSES.heading2} min-w-0 break-words`);
    expect(propsOf(h6).className).toBe(`${MARKDOWN_CLASSES.heading6} min-w-0 break-words`);
    expect(textOf(h2)).toBe("Two");
  });

  it("scales headings up to the scaleHeadings level and leaves deeper ones and the default alone", () => {
    const source = "# One\n\n## Two\n\n### Three";
    const scaled = build(source, { scaleHeadings: 2 }).map((element) => propsOf(element).textScale);
    expect(scaled).toEqual([2, 2, undefined]);
    expect(build(source).map((element) => propsOf(element).textScale)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("nests emphasis, strong, strikethrough and code chips as inline elements of one paragraph", () => {
    const [paragraph] = build("a *b* **c** ~~d~~ `e` f");
    expect(paragraph?.type).toBe("p");
    const inline = inlineElementsOf(paragraph);
    expect(inline.map((el) => el.type)).toEqual(["em", "strong", "s", "span"]);
    expect(inline.map((el) => propsOf(el).className)).toEqual([
      `${MARKDOWN_CLASSES.emphasis} min-w-0`,
      `${MARKDOWN_CLASSES.strong} min-w-0`,
      `${MARKDOWN_CLASSES.strikethrough} min-w-0`,
      `${MARKDOWN_CLASSES.inlineCode} min-w-0 break-words`,
    ]);
    expect(textOf(paragraph)).toBe("a b c d e f");
  });

  it("turns a safe link into a link element with its href and title and refuses an unsafe scheme", () => {
    const [safe] = build('[docs](https://example.com/a "T")');
    const [anchor] = inlineElementsOf(safe);
    expect(propsOf(anchor)).toMatchObject({
      href: "https://example.com/a",
      title: "T",
      kind: "link",
      className: `${MARKDOWN_CLASSES.link} min-w-0`,
    });
    const [unsafe] = build("[bad](javascript:alert(1))");
    const [stand] = inlineElementsOf(unsafe);
    expect(stand?.type).toBe("div");
    expect(propsOf(stand).href).toBeUndefined();
    expect(textOf(unsafe)).toBe("bad");
  });

  it("links a bare address in running text", () => {
    const [paragraph] = build("see https://x.y/a, ok");
    const [anchor] = inlineElementsOf(paragraph);
    expect(propsOf(anchor).href).toBe("https://x.y/a");
    expect(textOf(paragraph)).toBe("see https://x.y/a, ok");
  });

  it("stands in a label for an image", () => {
    const [paragraph] = build("![a chart](https://x.y/c.png)");
    expect(textOf(paragraph)).toBe("[image: a chart]");
  });

  it("draws nested lists with a marker column, bullets by depth and ordered numbers", () => {
    const [list] = build("- a\n  - b\n    - c\n\n3. x\n4. y");
    expect(list?.type).toBe("ul");
    const item = elementsOf(list)[0];
    expect(item?.type).toBe("li");
    const [marker, body] = elementsOf(item);
    expect(textOf(marker)).toBe("\u2022");
    const nested = elementsOf(body).find((el) => el.type === "ul");
    const nestedMarker = elementsOf(elementsOf(nested)[0])[0];
    expect(textOf(nestedMarker)).toBe("\u25e6");
    const [, ordered] = build("- a\n\n3. x\n4. y");
    expect(ordered?.type).toBe("ol");
    expect(elementsOf(ordered).map((li) => textOf(elementsOf(li)[0]))).toEqual(["3.", "4."]);
  });

  it("draws task items as read-only checkbox boxes and records the state", () => {
    const [list] = build("- [x] done\n- [ ] todo");
    const items = elementsOf(list);
    expect(items.map((li) => propsOf(li)["data-task"])).toEqual(["checked", "unchecked"]);
    const boxes = items.map((li) => elementsOf(elementsOf(li)[0])[0]);
    expect(boxes.map((box) => propsOf(box).isSelected)).toEqual([true, false]);
    expect(items.map((li) => propsOf(elementsOf(li)[0])["data-markdown"])).toEqual([
      "itemMarker",
      "itemMarker",
    ]);
  });

  it("draws the task markers as text when taskBox is off", () => {
    const [list] = build("- [x] done\n- [ ] todo", {
      markers: { ...MARKDOWN_DEFAULTS.markers, taskBox: false },
    });
    expect(elementsOf(list).map((li) => textOf(elementsOf(li)[0]))).toEqual(["[x]", "[ ]"]);
  });

  it("draws a table with a header row and per-column alignment classes", () => {
    const [element] = build("| a | b |\n|:-:|--:|\n| 1 | 2 |");
    const table = expanded(element);
    expect(table?.type).toBe("table");
    const [thead, tbody] = elementsOf(table);
    expect([thead?.type, tbody?.type]).toEqual(["thead", "tbody"]);
    const headCells = elementsOf(elementsOf(thead)[0]);
    expect(headCells.map((cell) => cell.type)).toEqual(["th", "th"]);
    expect(headCells.map((cell) => propsOf(cell)["data-align"])).toEqual(["center", "right"]);
    expect(String(propsOf(headCells[0]).className)).toContain(MARKDOWN_CLASSES.alignCenter);
    expect(String(propsOf(headCells[1]).className)).toContain(MARKDOWN_CLASSES.alignRight);
    const bodyCells = elementsOf(elementsOf(tbody)[0]);
    expect(bodyCells.map((cell) => cell.type)).toEqual(["td", "td"]);
    expect(bodyCells.map(textOf)).toEqual(["1", "2"]);
  });

  it("draws a quote and a GFM alert with its title line", () => {
    const [quote, alert] = build("> quoted\n\n> [!WARNING]\n> careful");
    expect(propsOf(quote)["data-alert"]).toBeUndefined();
    expect(propsOf(alert)["data-alert"]).toBe("warning");
    expect(String(propsOf(alert).className)).toContain(MARKDOWN_CLASSES.alertWarning);
    expect(textOf(alert)).toBe("Warningcareful");
  });

  it("hands a fence to CodeBlock with its language and code", () => {
    const [block] = build("```ts title=a\nconst x = 1;\n```");
    expect(block?.type).toBe(CodeBlock);
    expect(propsOf(block)).toMatchObject({ language: "ts", code: "const x = 1;" });
  });

  it("draws a thematic break as a rule", () => {
    expect(build("---")[0]?.type).toBe("hr");
  });

  it("keeps raw HTML as text and never as an element", () => {
    const [paragraph] = build("a <b>x</b> c");
    expect(elementsOf(paragraph).map((element) => element.type)).toEqual(["span"]);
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
    const marked = markedClasses();
    const seen = new Set<string>();
    const elements = build(EVERYTHING, { classes: marked });
    // A table renders its own rows, and other rows once it is too narrow for its columns.
    const tables = elements.filter((element) => "node" in propsOf(element));
    const drawn = tables.flatMap((table) => [expanded(table), expanded(table, 1)]);
    for (const element of [...elements, ...drawn]) {
      walk(element, (el) => {
        for (const name of classNamesOf(el)) seen.add(name);
      });
    }
    // `root` belongs to the document element, which the mounted tests cover.
    const missing = Object.keys(MARKDOWN_CLASSES).filter((key) => !seen.has(`mark-${key}`));
    expect(missing).toEqual(["root"]);
  });

  it("takes the bullets, ordered suffix and task boxes from the markers", () => {
    const markers = {
      taskBox: false,
      bullets: ["*"],
      orderedSuffix: ")",
      taskChecked: "(x)",
      taskUnchecked: "( )",
    };
    const [ul, ol, tasks] = build("- a\n\n1. a\n\n- [x] t", { markers });
    expect([firstMarkerText(ul), firstMarkerText(ol), firstMarkerText(tasks)]).toEqual([
      "*",
      "1)",
      "(x)",
    ]);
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
    expect(propsOf(block)).toMatchObject({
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

function isTextSpan(element: ReactElement): boolean {
  return element.type === "span" && typeof propsOf(element).children === "string";
}

describe("Markdown selection", () => {
  it("lets every run of a paragraph be selected and joins its rows into one line", () => {
    const elements: ReactElement[] = [];
    for (const block of build("a **b** `c` d")) walk(block, (element) => elements.push(element));
    expect(elements.some((element) => propsOf(element)["data-text-line"] === "")).toBe(true);
    const runs = elements.filter(isTextSpan);
    expect(runs.length).toBeGreaterThan(2);
    expect(runs.every((run) => propsOf(run).selectable === true)).toBe(true);
  });
});
