import { textWidth } from "../shared/utils.ts";
import {
  Fragment,
  createElement,
  useCallback,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { LayoutEvent } from "../shared/events.ts";
import { CodeBlock, type CodeBlockProps } from "../code-block/index.ts";
import { useDrawing } from "../../react/root-context.ts";
import type { MarkdownNode } from "../../jsx/index.ts";
import { graphemeMetrics } from "../../controllers/text-input-graphemes.ts";
import { TaskMark } from "../shared/selection-marks.ts";
import { inline, plainText } from "./markdown-inline.ts";
import type { MarkdownClasses, MarkdownDefaults, MarkdownMarkers } from "./markdown-defaults.ts";

/** What the renderer needs besides the tree. */
export interface MarkdownRenderOptions {
  readonly classes: MarkdownClasses;
  readonly markers: MarkdownMarkers;
  readonly imageLabel: MarkdownDefaults["imageLabel"];
  readonly alertTitle: MarkdownDefaults["alertTitle"];
  readonly scaleHeadings?: number;
  readonly appLinkSchemes?: readonly string[];
  readonly codeBlock: Partial<CodeBlockProps>;
  /** The cells a task box takes: three for `[ ]` in cells, two for a drawn box. */
  readonly taskCells: number;
  /** Elements of list items and table rows by node, so an unchanged part of an open block renders once. */
  readonly parts?: WeakMap<MarkdownNode, Part>;
}

interface Part {
  /** Everything besides the node the element was made from. */
  readonly from: string;
  readonly element: ReactElement;
}

function part(
  node: MarkdownNode,
  from: string,
  options: MarkdownRenderOptions,
  make: () => ReactElement,
): ReactElement {
  const kept = options.parts?.get(node);
  if (kept?.from === from) return kept.element;
  const element = make();
  options.parts?.set(node, { from, element });
  return element;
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
      : align === "left"
        ? classes.alignLeft
        : classes.alignStart;

/** Column shares follow their text, within bounds that keep a short column readable. */
const MIN_SHARE = 4;
const MAX_SHARE = 24;

/** `headScale` is what a heading takes in cells for each of its characters. */
function columnShares(rows: readonly MarkdownNode[], headScale: number): readonly number[] {
  const shares: number[] = [];
  for (const row of rows) {
    for (const [column, cell] of row.children.entries()) {
      const written = textWidth(plainText(cell.children));
      const length = Math.min(MAX_SHARE, row.flag ? Math.ceil(written * headScale) : written);
      shares[column] = Math.max(shares[column] ?? MIN_SHARE, length);
    }
  }
  return shares;
}

const PIXEL_HEAD_SCALE = 1.25;

/** The cells between two columns: `gap-3` in `tableRow`. */
const COLUMN_GAP = 3;

/** A body row of a table too narrow for its columns: every cell on its own lines, after its heading. */
function stackedRow(
  row: MarkdownNode,
  head: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  const cells = row.children.map((cell, column) => {
    const heading = plainText(head.children[column]?.children ?? []);
    const text: MarkdownNode = { ...cell, kind: "text", text: `${heading}: `, children: [] };
    const label = heading === "" ? [] : [{ ...text, kind: "strong" as const, children: [text] }];
    return createElement(
      "td",
      {
        key: column,
        className: classes.paragraph,
        "data-markdown": "tableCell",
        "data-text-line": "",
      },
      ...inline([...label, ...cell.children], options),
    );
  });
  return createElement(
    "tr",
    { key, className: classes.tableStackedRow, "data-markdown": "tableRow" },
    ...cells,
  );
}

export function Table({
  node,
  options,
}: {
  node: MarkdownNode;
  options: MarkdownRenderOptions;
}): ReactElement {
  const { classes } = options;
  const [width, setWidth] = useState<number | null>(null);
  const onLayoutChange = useCallback(
    (event: LayoutEvent): void => setWidth(event.contentRect.width),
    [],
  );
  const aligns = node.info === "" ? [] : node.info.split(",");
  // Drawn in pixels, a bold heading is wider than a cell for each character.
  const shares = columnShares(node.children, useDrawing() === "pixels" ? PIXEL_HEAD_SCALE : 1);
  // Every cell of a row takes its width from all of them.
  const widths = shares.join(",");
  const row = (rowNode: MarkdownNode, index: number): ReactElement => {
    const header = rowNode.flag;
    const cells = rowNode.children.map((cell, column) =>
      createElement(
        header ? "th" : "td",
        {
          key: column,
          className: joined(
            header ? classes.tableHeaderCell : classes.tableCell,
            `grow-${String(shares[column] ?? MIN_SHARE)}`,
            alignClass(classes, aligns[column]),
          ),
          "data-markdown": "tableCell",
          "data-text-line": "",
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
  const gaps = Math.max(0, shares.length - 1) * COLUMN_GAP;
  // Below this, a column is too narrow for a short word.
  const needed = shares.length * MIN_SHARE + gaps;
  // The cells of a row start from no width, so a box as wide as its content would measure none for
  // them: the stacked form, wider than that, would take the rows' place and give it back for ever.
  const natural = shares.reduce((sum, share) => sum + share, gaps);
  const stacked = head !== undefined && body.length > 0 && width !== null && width < needed;
  return createElement(
    "table",
    { className: classes.table, "data-markdown": "table", onLayoutChange },
    // Draws nothing and takes no row: blanks that make the table as wide as its columns ask, and
    // break wherever there is less room, so this asks for no more than there is in either form.
    // Monospace: each blank is a cell wide where text is drawn in pixels too.
    createElement(
      "div",
      {
        key: "width",
        className: "h-0 min-w-0 overflow-hidden break-words font-mono",
        "aria-hidden": true,
      },
      "\u00a0".repeat(natural),
    ),
    head === undefined || stacked
      ? null
      : createElement("thead", { key: "head", className: classes.tableHead }, row(head, 0)),
    createElement(
      "tbody",
      { key: "body", className: classes.tableBody },
      ...body.map((rowNode, index) =>
        part(rowNode, `${node.info} ${String(index)} ${String(stacked)} ${widths}`, options, () =>
          stacked ? stackedRow(rowNode, head, index + 1, options) : row(rowNode, index + 1),
        ),
      ),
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
    return createElement(TaskMark, { isSelected: item.info === "checked" });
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

/** The cells of the widest marker of a list: every item's marker column is this wide. */
function markerCells(
  list: MarkdownNode,
  depth: number,
  { markers, taskCells }: MarkdownRenderOptions,
): number {
  // Items share a few markers; of the numbers the last is the widest.
  const texts = new Set<string>();
  let cells = 0;
  let numbered = false;
  for (let index = list.children.length - 1; index >= 0; index -= 1) {
    const item = list.children[index];
    if (item === undefined) continue;
    if (taskBox(item, markers)) cells = taskCells;
    else if (item.info !== "" || !list.flag || !numbered) {
      numbered ||= list.flag && item.info === "";
      texts.add(marker(list, item, index, depth, markers));
    }
  }
  for (const text of texts) {
    cells = Math.max(
      cells,
      graphemeMetrics(text).widths.reduce((sum, width) => sum + width, 0),
    );
  }
  return cells;
}

// The adapter limits element depth from the app root; past this, quotes and lists draw flat.
const MAX_NEST_LEVELS = 12;
const QUOTE_LEVELS = 1;
/** `ul`, `li` and the item body. */
const LIST_LEVELS = 3;

/** A list past the nesting limit: each item's marker leads its first line, nothing is wrapped. */
function flatList(
  node: MarkdownNode,
  key: number,
  depth: number,
  levels: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const items = node.children.flatMap((item, index) => {
    const [head, ...tail] = item.children;
    const lead = head?.kind === "paragraph" ? head : null;
    const text = `${marker(node, item, index, depth, options.markers)} `;
    const line = createElement(
      "p",
      { key: `${String(index)}-line`, className: options.classes.paragraph },
      ...inline(
        [{ ...node, kind: "text", text, children: [] }, ...(lead?.children ?? [])],
        options,
      ),
    );
    const rest = lead === null ? item.children : tail;
    return [
      line,
      createElement(Fragment, { key: index }, ...blocks(rest, options, depth + 1, levels)),
    ];
  });
  return createElement(Fragment, { key }, ...items);
}

function listElement(
  node: MarkdownNode,
  key: number,
  depth: number,
  levels: number,
  options: MarkdownRenderOptions,
): ReactElement {
  if (levels + LIST_LEVELS > MAX_NEST_LEVELS) return flatList(node, key, depth, levels, options);
  const { classes } = options;
  // One marker column per list, as wide as its widest marker with the markers against the body:
  // proportional digits differ in width, so without it the bodies of items 9 and 10 start apart.
  const markerClass = joined(
    classes.itemMarker,
    `w-[${String(markerCells(node, depth, options))}ch] shrink-0 text-end`,
  );
  const place = `${String(depth)} ${String(levels)} ${markerClass}`;
  const items = node.children.map((item, index) =>
    part(
      item,
      `${place} ${marker(node, item, index, depth, options.markers)} ${String(index)}`,
      options,
      () =>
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
            // A drag over a list copies the markers with the items.
            {
              key: "marker",
              className: markerClass,
              "data-markdown": "itemMarker",
              ...(taskBox(item, options.markers) ? {} : { selectable: true }),
            },
            drawnMarker(node, item, index, depth, options.markers),
          ),
          createElement(
            "div",
            { key: "body", className: joined(classes.itemBody, "min-w-0") },
            ...blocks(item.children, options, depth + 1, levels + LIST_LEVELS),
          ),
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
  levels: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  const alert = node.info;
  const flat = levels + QUOTE_LEVELS > MAX_NEST_LEVELS;
  const title =
    alert === ""
      ? null
      : createElement(
          "span",
          { key: "title", className: classes.alertTitle },
          options.alertTitle(alert),
        );
  const body = blocks(node.children, options, depth, flat ? levels : levels + QUOTE_LEVELS);
  if (flat) return createElement(Fragment, { key }, title, ...body);
  return createElement(
    "div",
    {
      key,
      className: joined(classes.blockQuote, alertClass(classes, alert)),
      "data-markdown": "blockQuote",
      ...(alert === "" ? {} : { "data-alert": alert }),
    },
    title,
    ...body,
  );
}

function block(
  node: MarkdownNode,
  key: number,
  depth: number,
  levels: number,
  options: MarkdownRenderOptions,
): ReactElement {
  const { classes } = options;
  switch (node.kind) {
    case "heading":
      return createElement(
        `h${String(Math.min(6, Math.max(1, node.level)))}`,
        {
          key,
          className: headingClass(classes, node.level),
          "data-markdown": "heading",
          "data-text-line": "",
          ...(node.level <= (options.scaleHeadings ?? 0) ? { textScale: 2 } : {}),
        },
        ...inline(node.children, options),
      );
    case "blockQuote":
      return blockQuoteElement(node, key, depth, levels, options);
    case "codeBlock":
      return createElement(CodeBlock, {
        ...options.codeBlock,
        key,
        code: node.text.replace(/\n$/u, ""),
        language: node.info.split(/\s+/u)[0] ?? "",
        className: joined(options.codeBlock.className, classes.codeBlock),
      });
    case "list":
      return listElement(node, key, depth, levels, options);
    case "thematicBreak":
      return createElement("hr", {
        key,
        className: classes.thematicBreak,
        "data-markdown": "thematicBreak",
      });
    case "table":
      return createElement(Table, { key, node, options });
    case "footnote":
      return createElement(
        "div",
        { key, className: classes.item, "data-markdown": "footnote" },
        createElement("span", { key: "label", className: classes.itemMarker }, `[${node.info}]`),
        createElement(
          "div",
          { key: "body", className: joined(classes.itemBody, "min-w-0") },
          ...blocks(node.children, options, depth, levels + LIST_LEVELS),
        ),
      );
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
    {
      key,
      className: classes.paragraph,
      "data-markdown": "paragraph",
      "data-text-line": "",
    },
    ...(node.kind === "paragraph" ? inline(node.children, options) : inline([node], options)),
  );
}

/** One top-level block as an element; the block's position in the document is its key. */
export function renderBlock(
  node: MarkdownNode,
  key: number,
  options: MarkdownRenderOptions,
): ReactElement {
  return block(node, key, 0, 0, options);
}

/**
 * The blocks of a document as elements; `depth` is the list nesting that picks a bullet and
 * `levels` the element levels the enclosing quotes and lists take.
 */
function blocks(
  nodes: readonly MarkdownNode[],
  options: MarkdownRenderOptions,
  depth: number,
  levels: number,
): ReactElement[] {
  return nodes.map((node, index) => block(node, index, depth, levels, options));
}

/** The text of blocks as drawn: no markup characters, list markers and table rows kept. */
export function renderedText(
  nodes: readonly MarkdownNode[],
  markers: MarkdownMarkers,
  depth = 0,
): string {
  return copiedText(nodes, markers, [], depth);
}

/** `renderedText` of blocks drawn with `appLinkSchemes`, which decide what a refused link is. */
export function copiedText(
  nodes: readonly MarkdownNode[],
  markers: MarkdownMarkers,
  appLinkSchemes: readonly string[],
  depth = 0,
): string {
  return nodes.map((node) => blockText(node, markers, appLinkSchemes, depth)).join("\n\n");
}

function blockText(
  node: MarkdownNode,
  markers: MarkdownMarkers,
  schemes: readonly string[],
  depth: number,
): string {
  if (node.kind === "codeBlock") return node.text.replace(/\n$/u, "");
  if (node.kind === "thematicBreak") return "";
  if (node.kind === "footnote") {
    return `[${node.info}] ${copiedText(node.children, markers, schemes, depth)}`;
  }
  if (node.kind === "blockQuote") return copiedText(node.children, markers, schemes, depth);
  if (node.kind === "table") {
    return node.children
      .map((row) => row.children.map((cell) => plainText(cell.children, schemes)).join("\t"))
      .join("\n");
  }
  if (node.kind === "list") {
    return node.children
      .map((item, index) => {
        const body = item.children
          .map((child) => blockText(child, markers, schemes, depth + 1))
          .join("\n");
        return `${"  ".repeat(depth)}${marker(node, item, index, depth, markers)} ${body}`;
      })
      .join("\n");
  }
  return plainText(node.children, schemes);
}
