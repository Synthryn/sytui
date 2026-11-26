import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";
import { CodeBlock, type CodeBlockProps } from "../code-block/index.ts";
import type { MarkdownNode } from "../../jsx/index.ts";
import { checkboxMark } from "../shared/selection-marks.ts";
import { isSafeHyperlinkUri } from "../../core/link-policy.ts";
import type { MarkdownClasses, MarkdownDefaults, MarkdownMarkers } from "./markdown-defaults.ts";

/** What the renderer needs besides the tree. */
export interface MarkdownRenderOptions {
  readonly classes: MarkdownClasses;
  readonly markers: MarkdownMarkers;
  readonly imageLabel: MarkdownDefaults["imageLabel"];
  readonly alertTitle: MarkdownDefaults["alertTitle"];
  readonly codeBlock: Partial<CodeBlockProps>;
}

/** Called with the destination of a pressed link; `undefined` leaves links unpressable. */
export const OpenLinkContext = createContext<((uri: string) => void) | undefined>(undefined);

interface AnchorProps {
  readonly href: string;
  readonly title: string;
  readonly className: string;
  readonly kind: string;
  readonly children?: ReactNode;
}

/** A link element; it reads the open handler from context so a new handler never redraws a document. */
function MarkdownAnchor({ href, title, className, kind, children }: AnchorProps): ReactElement {
  const open = useContext(OpenLinkContext);
  return createElement(
    "a",
    {
      className,
      href,
      ...(title === "" ? {} : { title }),
      ...(open === undefined ? {} : { onClick: () => open(href) }),
      "data-markdown": kind,
    },
    children,
  );
}

const joined = (...names: readonly (string | undefined)[]): string =>
  names.filter((name): name is string => name !== undefined && name !== "").join(" ");

const headingClass = (classes: MarkdownClasses, level: number): string =>
  [
    classes.heading1,
    classes.heading2,
    classes.heading3,
    classes.heading4,
    classes.heading5,
    classes.heading6,
  ][Math.min(6, Math.max(1, level)) - 1] ?? classes.heading1;

const alertClass = (classes: MarkdownClasses, kind: string): string | undefined =>
  ({
    note: classes.alertNote,
    tip: classes.alertTip,
    important: classes.alertImportant,
    warning: classes.alertWarning,
    caution: classes.alertCaution,
  })[kind];

const alignClass = (classes: MarkdownClasses, align: string | undefined): string =>
  align === "center"
    ? classes.alignCenter
    : align === "right"
      ? classes.alignRight
      : classes.alignLeft;

function inline(nodes: readonly MarkdownNode[], options: MarkdownRenderOptions): ReactNode[] {
  return nodes.map((node, index) => inlineNode(node, index, options));
}

function inlineNode(node: MarkdownNode, key: number, options: MarkdownRenderOptions): ReactNode {
  const { classes } = options;
  const wrap = (tag: string, className: string): ReactElement =>
    createElement(
      tag,
      { key, className, "data-markdown": node.kind },
      ...inline(node.children, options),
    );
  switch (node.kind) {
    case "text":
      return node.text;
    case "softBreak":
      return " ";
    case "hardBreak":
      return createElement("br", { key });
    case "inlineCode":
      return createElement(
        "code",
        { key, className: classes.inlineCode, "data-markdown": "inlineCode" },
        node.text,
      );
    case "strong":
      return wrap("strong", classes.strong);
    case "emphasis":
      return wrap("em", classes.emphasis);
    case "strikethrough":
      return wrap("s", classes.strikethrough);
    case "link":
      return link(node, key, options, inline(node.children, options));
    case "image":
      return link(node, key, options, [options.imageLabel(plainText(node.children))]);
    case "paragraph":
    case "heading":
    case "blockQuote":
    case "codeBlock":
    case "list":
    case "item":
    case "thematicBreak":
    case "table":
    case "tableRow":
    case "tableCell":
      break;
  }
  // A block node cannot occur inside inline content; its text still shows.
  return plainText([node]);
}

function link(
  node: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
  content: ReactNode[],
): ReactElement {
  const { classes } = options;
  const className = node.kind === "image" ? classes.image : classes.link;
  // Only addresses the terminal-safe link policy admits become links; anything else stays text.
  if (!isSafeHyperlinkUri(node.text)) {
    return createElement("span", { key, className, "data-markdown": node.kind }, ...content);
  }
  return createElement(
    MarkdownAnchor,
    { key, href: node.text, title: node.info, className, kind: node.kind },
    ...content,
  );
}

function tableElement(
  node: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
): ReactElement {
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
            alignClass(classes, aligns[column]),
          ),
          "data-markdown": "tableCell",
          ...(aligns[column] === undefined ? {} : { "data-align": aligns[column] }),
        },
        ...inline(cell.children, options),
      ),
    );
    return createElement(
      "tr",
      { key: index, className: classes.tableRow, "data-markdown": "tableRow" },
      ...cells,
    );
  };
  const [head, ...body] = node.children;
  return createElement(
    "table",
    { key, className: classes.table, "data-markdown": "table" },
    head === undefined
      ? null
      : createElement("thead", { key: "head", className: classes.tableHead }, row(head, 0)),
    createElement(
      "tbody",
      { key: "body", className: classes.tableBody },
      ...body.map((rowNode, index) => row(rowNode, index + 1)),
    ),
  );
}

const taskBox = (item: MarkdownNode, markers: MarkdownMarkers): boolean =>
  markers.taskBox && item.info !== "";

/** What stands before an item in the drawing: a read-only checkbox for a task, else its marker text. */
function drawnMarker(
  parent: MarkdownNode,
  item: MarkdownNode,
  index: number,
  depth: number,
  markers: MarkdownMarkers,
): ReactNode {
  if (taskBox(item, markers)) {
    return checkboxMark(
      { isSelected: item.info === "checked", isDisabled: false, isInvalid: false },
      false,
    );
  }
  return marker(parent, item, index, depth, markers);
}

function marker(
  parent: MarkdownNode,
  item: MarkdownNode,
  index: number,
  depth: number,
  markers: MarkdownMarkers,
): string {
  if (item.info === "checked") return markers.taskChecked;
  if (item.info === "unchecked") return markers.taskUnchecked;
  if (parent.flag) return `${String(parent.level + index)}${markers.orderedSuffix}`;
  return markers.bullets[Math.min(depth, markers.bullets.length - 1)] ?? "";
}

function listElement(
  node: MarkdownNode,
  key: number,
  depth: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  const items = node.children.map((item, index) =>
    createElement(
      "li",
      {
        key: index,
        className: classes.item,
        "data-markdown": "item",
        ...(item.info === "" ? {} : { "data-task": item.info }),
      },
      createElement(
        taskBox(item, options.markers) ? "div" : "span",
        { key: "marker", className: classes.itemMarker, "data-markdown": "itemMarker" },
        drawnMarker(node, item, index, depth, options.markers),
      ),
      createElement(
        "div",
        { key: "body", className: classes.itemBody },
        ...blocks(item.children, options, depth + 1),
      ),
    ),
  );
  return createElement(
    node.flag ? "ol" : "ul",
    {
      key,
      className: node.flag ? classes.orderedList : classes.list,
      "data-markdown": "list",
      ...(node.flag ? { start: node.level } : {}),
    },
    ...items,
  );
}

function blockQuoteElement(
  node: MarkdownNode,
  key: number,
  depth: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  const alert = node.info;
  return createElement(
    "div",
    {
      key,
      className: joined(classes.blockQuote, alertClass(classes, alert)),
      "data-markdown": "blockQuote",
      ...(alert === "" ? {} : { "data-alert": alert }),
    },
    alert === ""
      ? null
      : createElement(
          "span",
          { key: "title", className: classes.alertTitle },
          options.alertTitle(alert),
        ),
    ...blocks(node.children, options, depth),
  );
}

function block(
  node: MarkdownNode,
  key: number,
  depth: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  switch (node.kind) {
    case "heading":
      return createElement(
        `h${String(Math.min(6, Math.max(1, node.level)))}`,
        { key, className: headingClass(classes, node.level), "data-markdown": "heading" },
        ...inline(node.children, options),
      );
    case "blockQuote":
      return blockQuoteElement(node, key, depth, options);
    case "codeBlock":
      return createElement(CodeBlock, {
        ...options.codeBlock,
        key,
        code: node.text.replace(/\n$/u, ""),
        language: node.info.split(/\s+/u)[0] ?? "",
        className: joined(options.codeBlock.className, classes.codeBlock),
      });
    case "list":
      return listElement(node, key, depth, options);
    case "thematicBreak":
      return createElement("hr", {
        key,
        className: classes.thematicBreak,
        "data-markdown": "thematicBreak",
      });
    case "table":
      return tableElement(node, key, options);
    case "paragraph":
    case "text":
    case "inlineCode":
    case "emphasis":
    case "strong":
    case "strikethrough":
    case "link":
    case "image":
    case "softBreak":
    case "hardBreak":
    case "item":
    case "tableRow":
    case "tableCell":
      break;
  }
  // A paragraph, or a stray inline node at block level, still shows its text.
  return createElement(
    "p",
    { key, className: classes.paragraph, "data-markdown": "paragraph" },
    ...(node.kind === "paragraph" ? inline(node.children, options) : inline([node], options)),
  );
}

/** One top-level block as an element; the block's position in the document is its key. */
export function renderBlock(
  node: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
): ReactElement {
  return block(node, key, 0, options);
}

/** The blocks of a document as elements; `depth` is the list nesting that picks a bullet. */
function blocks(
  nodes: readonly MarkdownNode[],
  options: MarkdownRenderOptions,
  depth: number,
): ReactElement[] {
  return nodes.map((node, index) => block(node, index, depth, options));
}

/** The text of inline nodes without any markup. */
function plainText(nodes: readonly MarkdownNode[]): string {
  return nodes
    .map((node) => {
      if (node.kind === "text" || node.kind === "inlineCode") return node.text;
      if (node.kind === "softBreak") return " ";
      if (node.kind === "hardBreak") return "\n";
      return plainText(node.children);
    })
    .join("");
}

/** The text of blocks as drawn: no markup characters, list markers and table rows kept. */
export function renderedText(
  nodes: readonly MarkdownNode[],
  markers: MarkdownMarkers,
  depth = 0,
): string {
  return nodes.map((node) => blockText(node, markers, depth)).join("\n\n");
}

function blockText(node: MarkdownNode, markers: MarkdownMarkers, depth: number): string {
  if (node.kind === "codeBlock") return node.text.replace(/\n$/u, "");
  if (node.kind === "thematicBreak") return "";
  if (node.kind === "blockQuote") return renderedText(node.children, markers, depth);
  if (node.kind === "table") {
    return node.children
      .map((row) => row.children.map((cell) => plainText(cell.children)).join("\t"))
      .join("\n");
  }
  if (node.kind === "list") {
    return node.children
      .map((item, index) => {
        const body = item.children.map((child) => blockText(child, markers, depth + 1)).join("\n");
        return `${"  ".repeat(depth)}${marker(node, item, index, depth, markers)} ${body}`;
      })
      .join("\n");
  }
  return plainText(node.children);
}
