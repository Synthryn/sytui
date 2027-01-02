import { Buffer } from "node:buffer";
import { createElement, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { HIGHLIGHT_MAX_WINDOW_LINES, type MarkdownNode } from "../../jsx/index.ts";
import { Load, type Amounts } from "../../react/direct/load.ts";
import type { RoomSharing } from "../../react/direct/room-sharing.ts";
import {
  CODE_BLOCK_CLASSES,
  CODE_BLOCK_DEFAULTS,
  CodeBlock,
  type CodeBlockProps,
} from "../code-block/index.ts";
import { TaskMark } from "../shared/selection-marks.ts";
import { inline, MarkdownAnchor } from "./markdown-inline.ts";
import { Table, type MarkdownRenderOptions } from "./markdown-render.ts";

interface Props extends Readonly<Record<string, unknown>> {
  readonly children?: unknown;
}

/** Whether `element` is one of the component `type`. */
const isOf = <P>(
  element: ReactElement,
  type: (props: P) => ReactNode,
): element is ReactElement<P> => element.type === type;

/** The most characters of blanks that hold a column of a table open. */
const COLUMN_BLANKS = "\u00a0".repeat(27);
const WORD = /[\p{L}\p{N}_$]/u;
const SPACE = /\s/u;

const longest = (names: readonly string[]): string =>
  names.reduce((long, name) => (name.length > long.length ? name : long), "");

/** What every code block may have around its lines: its header with the copy button, and the note. */
const CODE_FRAME = createElement(
  "div",
  { className: CODE_BLOCK_CLASSES.root, "data-code-block": "plain" },
  createElement(
    "div",
    { className: CODE_BLOCK_CLASSES.header },
    createElement("span", { className: CODE_BLOCK_CLASSES.label }, "language"),
  ),
  [0, 1].map((key) =>
    createElement(
      "button",
      {
        key,
        "aria-label": "a label of a button",
        className: CODE_BLOCK_CLASSES.more.repeat(4),
        "data-hovered": "true",
        "data-pressed": "true",
        "data-focused": "true",
        "data-focus-visible": "true",
        "data-variant": "secondary",
        "data-size": "small",
      },
      createElement("span", null, "["),
      createElement(
        "div",
        { className: CODE_BLOCK_CLASSES.more },
        createElement("div", { className: CODE_BLOCK_CLASSES.more, style: { width: "2ch" } }),
        createElement("span", null, "a label of a button"),
      ),
      createElement("span", null, "]"),
    ),
  ),
);

/** Runs of letters, runs of blanks and single signs: a highlighter makes no more tokens of a line. */
function tokensIn(code: string, lines: number): { count: number; end: number } {
  let count = 0;
  let line = 0;
  let last = "";
  for (let at = 0; at < code.length; at += 1) {
    const character = code.charAt(at);
    if (character === "\n") {
      line += 1;
      last = "";
      if (line === lines) return { count, end: at };
      continue;
    }
    const kind = WORD.test(character) ? "word" : SPACE.test(character) ? "space" : "";
    if (kind === "" || kind !== last) count += 1;
    last = kind;
  }
  return { count, end: code.length };
}

/**
 * How much of an app's limits blocks take, before they are drawn. It depends on the blocks and the
 * options alone, and is never less than what is mounted in the end: a table counts as the larger of
 * its two forms, and a line of code as if each word and sign had a colour of its own.
 */
export class MarkdownCosts {
  readonly #sharing: RoomSharing;
  readonly #options: MarkdownRenderOptions;

  constructor(sharing: RoomSharing, options: MarkdownRenderOptions) {
    this.#sharing = sharing;
    this.#options = options;
  }

  of(element: ReactNode): Amounts {
    const load = new Load();
    this.#add(load, element);
    const { elements, text, context, records, sent } = load;
    return { elements, text, context, records, sent };
  }

  #add(load: Load, node: unknown): void {
    if (typeof node === "string" || typeof node === "number") {
      if (node !== "") load.add({ kind: "text", props: {}, text: String(node) }, "new");
    } else if (Array.isArray(node)) for (const child of node) this.#add(load, child);
    else if (isValidElement<Props>(node)) this.#addElement(load, node);
  }

  #addElement(load: Load, element: ReactElement<Props>): void {
    const { type, props } = element;
    if (type === Fragment) this.#add(load, props.children);
    else if (typeof type === "string") {
      if (!this.#sharing.count(load, type, props)) this.#add(load, props.children);
    } else if (type === MarkdownAnchor) {
      const { kind, children, ...rest } = props;
      this.#sharing.count(load, "a", { ...rest, tabIndex: 0, "data-markdown": kind });
      this.#add(load, children);
    } else if (type === TaskMark) {
      const className = CODE_BLOCK_CLASSES.more;
      this.#sharing.count(load, "div", { className, "aria-hidden": true, dir: "ltr" });
      this.#sharing.count(load, "span", { className, children: "[✓]" });
    } else this.#addComponent(load, element);
  }

  #addComponent(load: Load, element: ReactElement): void {
    if (isOf(element, Table)) this.#addTable(load, element.props.node);
    else if (isOf(element, CodeBlock)) this.#addCode(load, element.props);
  }

  #addTable(load: Load, { children: rows }: MarkdownNode): void {
    const { classes } = this.#options;
    const sharing = this.#sharing;
    const columns = rows.reduce((most, row) => Math.max(most, row.children.length), 0);
    sharing.count(load, "table", { className: classes.table, "data-markdown": "table" });
    sharing.count(load, "div", {
      className: "h-0 min-w-0 overflow-hidden break-words font-mono",
      "aria-hidden": true,
    });
    this.#add(load, COLUMN_BLANKS.repeat(columns));
    sharing.count(load, "thead", { className: classes.tableHead });
    sharing.count(load, "tbody", { className: classes.tableBody });
    const head = rows[0];
    const row = {
      className: longest([classes.tableRow, classes.tableStackedRow]),
      "data-markdown": "tableRow",
    };
    const cell = {
      className: `${longest([classes.tableHeaderCell, classes.tableCell, classes.paragraph])} grow-24 ${longest([classes.alignCenter, classes.alignLeft, classes.alignRight, classes.alignStart])}`,
      "data-markdown": "tableCell",
      "data-text-line": "",
      "data-align": "center",
    };
    for (const { flag, children } of rows) {
      sharing.count(load, "tr", row);
      for (const [column, { children: content }] of children.entries()) {
        sharing.count(load, flag ? "th" : "td", cell);
        for (const part of inline(content, this.#options)) this.#add(load, part);
        // A stacked row names the column of each cell.
        const name = flag ? undefined : head?.children[column];
        if (name === undefined || name.children.length === 0) continue;
        sharing.count(load, "strong", { className: classes.strong, "data-markdown": "strong" });
        for (const part of inline(name.children, this.#options)) this.#add(load, part);
        sharing.count(load, "span", { selectable: true, children: ": " });
      }
    }
  }

  #addCode(load: Load, { code, language, range, ...props }: CodeBlockProps): void {
    const sharing = this.#sharing;
    const classes = { ...CODE_BLOCK_CLASSES, ...props.classes };
    const tokens = { ...CODE_BLOCK_CLASSES.tokens, ...props.classes?.tokens };
    const most = range?.count ?? Math.max(1, props.maxLines ?? CODE_BLOCK_DEFAULTS.maxLines);
    const first = range === undefined ? 0 : lineAt(code, range.first);
    const drawn = code.slice(first);
    const { count, end } = tokensIn(drawn, Math.min(most, HIGHLIGHT_MAX_WINDOW_LINES));
    const text = drawn.slice(0, end);
    const lines = text.split("\n").length;
    this.#add(load, CODE_FRAME);
    const line = new Load();
    sharing.count(line, "div", {
      dir: "ltr",
      className: `${classes.line} ${classes.lineHighlighted}`,
      "data-line": 1_000_000,
      ...(props.highlightLines === undefined ? {} : { "data-highlighted": "true" }),
    });
    sharing.count(line, "div", {
      className: `${classes.code} ${longest([classes.codeClipped, classes.codeWrapped])}`,
      "data-text-line": "",
    });
    if (props.lineNumbers ?? CODE_BLOCK_DEFAULTS.lineNumbers)
      sharing.count(line, "span", {
        className: `${classes.gutter} ${CODE_BLOCK_CLASSES.gutter}`,
        "data-cells": "true",
        children: "1000000 ",
      });
    const token = new Load();
    sharing.count(token, "span", {
      className: `${classes.token} ${longest(Object.values(tokens))}`,
      selectable: true,
      "data-token": "punctuation",
      // What stands in for an empty line.
      children: " ",
    });
    load.merge(line, lines);
    load.merge(token, Math.max(lines, language === "" ? 0 : count));
    const tabs = props.tabSize === undefined ? 0 : text.split("\t").length * props.tabSize;
    const bytes = Buffer.byteLength(text, "utf8") + tabs;
    load.text += bytes;
    load.sent += bytes;
  }
}

/** Where line `index` of `code` begins. */
function lineAt(code: string, index: number): number {
  let at = 0;
  for (let line = 0; line < index; line += 1) {
    const next = code.indexOf("\n", at);
    if (next === -1) return code.length;
    at = next + 1;
  }
  return at;
}
