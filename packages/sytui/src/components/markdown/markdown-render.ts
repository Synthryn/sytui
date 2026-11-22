import { createElement, type ReactElement, type ReactNode } from "react";
import { CodeBlock, type CodeBlockProps } from "../code-block/index.ts";
import type { MarkdownNode } from "../../jsx/index.ts";
import { isSafeHyperlinkUri } from "../../core/link-policy.ts";
import type { MarkdownClasses, MarkdownDefaults, MarkdownMarkers } from "./markdown-defaults.ts";

/** What the renderer needs besides the tree. */
export interface MarkdownRenderOptions {
  readonly classes: MarkdownClasses;
  readonly markers: MarkdownMarkers;
  readonly imageLabel: MarkdownDefaults["imageLabel"];
  readonly alertTitle: MarkdownDefaults["alertTitle"];
  readonly codeBlock: Partial<CodeBlockProps>;
  /** Called with the destination of a pressed link; `undefined` leaves links unpressable. */
  readonly openLink: ((uri: string) => void) | undefined;
}

const ALERT_CLASS: Readonly<Record<string, keyof MarkdownClasses>> = {
  note: "alertNote",
  tip: "alertTip",
  important: "alertImportant",
  warning: "alertWarning",
  caution: "alertCaution",
};

const ALIGN_CLASS: Readonly<Record<string, keyof MarkdownClasses>> = {
  left: "alignLeft",
  center: "alignCenter",
  right: "alignRight",
};

const joined = (...names: readonly (string | false | undefined)[]): string =>
  names.filter((name): name is string => typeof name === "string" && name !== "").join(" ");

function inline(nodes: readonly MarkdownNode[], options: MarkdownRenderOptions): ReactNode[] {
  return nodes.map((node, index) => inlineNode(node, index, options));
}

function inlineNode(node: MarkdownNode, key: number, options: MarkdownRenderOptions): ReactNode {
  const { classes } = options;
  const children = (): ReactNode[] => inline(node.children, options);
  switch (node.kind) {
    case "text":
      return node.text;
    case "softBreak":
      return " ";
    case "hardBreak":
      return createElement("br", { key });
    case "inlineCode":
      return createElement("code", { key, className: classes.inlineCode, "data-markdown": "inlineCode" }, node.text);
    case "strong":
      return createElement("strong", { key, className: classes.strong, "data-markdown": "strong" }, ...children());
    case "emphasis":
      return createElement("em", { key, className: classes.emphasis, "data-markdown": "emphasis" }, ...children());
    case "strikethrough":
      return createElement("s", { key, className: classes.strikethrough, "data-markdown": "strikethrough" }, ...children());
    case "link":
      return link(node, key, options, children());
    case "image":
      return link(node, key, options, [options.imageLabel(plainText(node.children))], "image");
    default:
      return plainText([node]);
  }
}

function link(
  node: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
  content: ReactNode[],
  kind: "link" | "image" = "link",
): ReactElement {
  const { classes, openLink } = options;
  const className = kind === "image" ? classes.image : classes.link;
  // Only addresses the terminal-safe link policy admits become links; anything else stays text.
  if (!isSafeHyperlinkUri(node.text)) {
    return createElement("span", { key, className, "data-markdown": kind }, ...content);
  }
  return createElement(
    "a",
    {
      key,
      className,
      href: node.text,
      ...(node.info === "" ? {} : { title: node.info }),
      ...(openLink === undefined ? {} : { onClick: () => openLink(node.text) }),
      "data-markdown": kind,
    },
    ...content,
  );
}

function table(node: MarkdownNode, key: number, options: MarkdownRenderOptions): ReactElement {
  const { classes } = options;
  const aligns = node.info === "" ? [] : node.info.split(",");
  const row = (rowNode: MarkdownNode, index: number): ReactElement => {
    const header = rowNode.flag;
    const cells = rowNode.children.map((cell, column) =>
      createElement(
        header ? "th" : "td",
        {
          key: column,
          className: joined(
            header ? classes.tableHeaderCell : classes.tableCell,
            classes[ALIGN_CLASS[aligns[column] ?? ""] ?? "alignLeft"] as string,
          ),
          "data-markdown": "tableCell",
          ...(aligns[column] === undefined ? {} : { "data-align": aligns[column] }),
        },
        ...inline(cell.children, options),
      ),
    );
    return createElement("tr", { key: index, className: classes.tableRow, "data-markdown": "tableRow" }, ...cells);
  };
  const [head, ...body] = node.children;
  return createElement(
    "table",
    { key, className: classes.table, "data-markdown": "table" },
    head === undefined
      ? null
      : createElement("thead", { key: "head", className: classes.tableHead }, row(head, 0)),
    createElement("tbody", { key: "body", className: classes.tableBody }, ...body.map((r, i) => row(r, i + 1))),
  );
}

function marker(list: MarkdownNode, item: MarkdownNode, index: number, depth: number, markers: MarkdownMarkers): string {
  if (item.info === "checked") return markers.taskChecked;
  if (item.info === "unchecked") return markers.taskUnchecked;
  if (list.flag) return `${String(list.level + index)}${markers.orderedSuffix}`;
  return markers.bullets[Math.min(depth, markers.bullets.length - 1)] ?? "";
}

function list(node: MarkdownNode, key: number, depth: number, options: MarkdownRenderOptions): ReactElement {
  const { classes } = options;
  const items = node.children.map((item, index) =>
    createElement(
      "li",
      { key: index, className: classes.item, "data-markdown": "item", ...(item.info === "" ? {} : { "data-task": item.info }) },
      createElement("span", { key: "marker", className: classes.itemMarker, "data-markdown": "itemMarker" }, marker(node, item, index, depth, options.markers)),
      createElement(
        "div",
        { key: "body", className: classes.itemBody },
        ...blocks(item.children, options, depth + 1),
      ),
    ),
  );
  return createElement(
    node.flag ? "ol" : "ul",
    { key, className: node.flag ? classes.orderedList : classes.list, "data-markdown": "list", ...(node.flag ? { start: node.level } : {}) },
    ...items,
  );
}

function blockQuote(node: MarkdownNode, key: number, depth: number, options: MarkdownRenderOptions): ReactElement {
  const { classes } = options;
  const alert = node.info;
  const alertClass = ALERT_CLASS[alert];
  return createElement(
    "div",
    {
      key,
      className: joined(classes.blockQuote, alertClass === undefined ? undefined : (classes[alertClass] as string)),
      "data-markdown": "blockQuote",
      ...(alert === "" ? {} : { "data-alert": alert }),
    },
    alert === "" ? null : createElement("span", { key: "title", className: classes.alertTitle }, options.alertTitle(alert)),
    ...blocks(node.children, options, depth),
  );
}

function block(node: MarkdownNode, key: number, depth: number, options: MarkdownRenderOptions): ReactElement | null {
  const { classes } = options;
  switch (node.kind) {
    case "paragraph":
      return createElement("p", { key, className: classes.paragraph, "data-markdown": "paragraph" }, ...inline(node.children, options));
    case "heading": {
      const level = Math.min(6, Math.max(1, node.level));
      const className = classes[`heading${String(level)}` as keyof MarkdownClasses] as string;
      return createElement(`h${String(level)}`, { key, className, "data-markdown": "heading" }, ...inline(node.children, options));
    }
    case "blockQuote":
      return blockQuote(node, key, depth, options);
    case "codeBlock":
      return createElement(CodeBlock, {
        ...options.codeBlock,
        key,
        code: node.text.replace(/\n$/u, ""),
        language: node.info.split(/\s+/u)[0] ?? "",
        className: joined(options.codeBlock.className, classes.codeBlock),
      });
    case "list":
      return list(node, key, depth, options);
    case "thematicBreak":
      return createElement("hr", { key, className: classes.thematicBreak, "data-markdown": "thematicBreak" });
    case "table":
      return table(node, key, options);
    default:
      // A stray inline node at block level still shows its text.
      return createElement("p", { key, className: classes.paragraph }, ...inline([node], options));
  }
}

/** One top-level block as an element; the block's position in the document is its key. */
export function renderBlock(node: MarkdownNode, key: number, options: MarkdownRenderOptions): ReactElement | null {
  return block(node, key, 0, options);
}

/** The blocks of a document as elements; `depth` is the list nesting that picks a bullet. */
export function blocks(
  nodes: readonly MarkdownNode[],
  options: MarkdownRenderOptions,
  depth = 0,
): ReactElement[] {
  const out: ReactElement[] = [];
  nodes.forEach((node, index) => {
    const element = block(node, index, depth, options);
    if (element !== null) out.push(element);
  });
  return out;
}

/** The text of inline nodes without any markup. */
export function plainText(nodes: readonly MarkdownNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "text":
        case "inlineCode":
          return node.text;
        case "softBreak":
          return " ";
        case "hardBreak":
          return "\n";
        default:
          return plainText(node.children);
      }
    })
    .join("");
}

/** The text of blocks as drawn: no markers of the markup, list markers and table rows kept. */
export function renderedText(nodes: readonly MarkdownNode[], markers: MarkdownMarkers, depth = 0): string {
  return nodes.map((node) => blockText(node, markers, depth)).join("\n\n");
}

function blockText(node: MarkdownNode, markers: MarkdownMarkers, depth: number): string {
  switch (node.kind) {
    case "codeBlock":
      return node.text.replace(/\n$/u, "");
    case "thematicBreak":
      return "";
    case "blockQuote":
      return renderedText(node.children, markers, depth);
    case "list":
      return node.children
        .map((item, index) => {
          const bullet = marker(node, item, index, depth, markers);
          const body = item.children.map((child) => blockText(child, markers, depth + 1)).join("\n");
          return `${"  ".repeat(depth)}${bullet} ${body}`;
        })
        .join("\n");
    case "table":
      return node.children.map((row) => row.children.map((cell) => plainText(cell.children)).join("\t")).join("\n");
    default:
      return plainText(node.children);
  }
}
