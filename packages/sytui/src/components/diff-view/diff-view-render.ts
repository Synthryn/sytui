import { createElement, type ReactElement } from "react";
import { Button } from "../button/index.ts";
import { IN_CELLS } from "../shared/cell-fallback.ts";
import { DIFF_VIEW_DEFAULTS, type DiffViewClasses, diffString } from "./diff-view-defaults.ts";
import type { DiffFile, DiffHunk, DiffLine, DiffNote } from "./diff-patch.ts";
import type { DiffRow } from "./diff-rows.ts";
import { changedWords, cut } from "./diff-words.ts";
import { sideOf, tokensOf, type Highlighted, type Side } from "./diff-view-highlight.ts";
import { createParent } from "../shared/create-parent.ts";

/** What drawing a row needs besides the row. */
export interface RowContext {
  /** Names the view, so each side of a split diff is a selection box of its own. */
  readonly id: string;
  readonly classes: DiffViewClasses;
  readonly highlighted: Highlighted;
  readonly lineNumbers: boolean;
  readonly wrap: boolean;
  /** Digits of the widest line number. */
  readonly numberWidth: number;
  readonly collapsedLabel: (hidden: number) => string;
  /** The reader's language, for the notes of a patch. */
  readonly locale: string;
  readonly expand: (id: string) => void;
}

const GAP = DIFF_VIEW_DEFAULTS.gutterGap;

function numberCell(key: string, number: number | null, context: RowContext): ReactElement | null {
  if (!context.lineNumbers) return null;
  return createElement(
    "span",
    { key, className: context.classes.gutter, ...IN_CELLS },
    (number === null ? "" : String(number)).padStart(context.numberWidth) + GAP,
  );
}

function marker(line: DiffLine, classes: DiffViewClasses): ReactElement {
  const [text, className] =
    line.op === "add"
      ? ["+", classes.markerAdded]
      : line.op === "remove"
        ? ["-", classes.markerRemoved]
        : [" ", classes.marker];
  return createElement("span", { key: "marker", className, ...IN_CELLS }, `${text}${GAP}`);
}

/** Set off as git writes it, or without colours it reads as part of the line. */
export const noNewlineNote = (locale: string): string => ` \\ ${diffString(locale, "noNewline")}`;

function code(hunk: DiffHunk, line: DiffLine, side: Side, context: RowContext): ReactElement {
  const { classes, wrap } = context;
  const word = line.op === "add" ? classes.wordAdded : classes.wordRemoved;
  return createParent(
    "div",
    {
      key: "code",
      className: `${classes.code} ${wrap ? classes.codeWrapped : classes.codeClipped}`,
      "data-text-line": "",
    },
    [
      ...cut(tokensOf(context.highlighted, hunk, line, side), changedWords(hunk, line)).map(
        ({ token, text, changed }, index) =>
          createElement(
            "span",
            {
              key: index,
              className: `${classes.token} ${classes.tokens[token.class]}${changed ? ` ${word}` : ""}`,
              selectable: true,
              "data-token": token.class,
            },
            text,
          ),
      ),
      line.noNewline === true
        ? createElement(
            "span",
            { key: "eof", className: classes.noNewline },
            noNewlineNote(context.locale),
          )
        : null,
    ],
  );
}

function tint(line: DiffLine | null, classes: DiffViewClasses): string {
  if (line === null) return classes.sideEmpty;
  if (line.op === "add") return classes.lineAdded;
  return line.op === "remove" ? classes.lineRemoved : "";
}

function splitSide(
  hunk: DiffHunk,
  line: DiffLine | null,
  which: Side,
  context: RowContext,
): ReactElement {
  const { classes } = context;
  return createElement(
    "div",
    {
      key: which,
      className: `${classes.side} ${tint(line, classes)}`.trimEnd(),
      "data-selection-box": `${context.id}:${which}`,
      ...(line === null ? {} : { "data-op": line.op }),
    },
    line === null
      ? null
      : [
          numberCell("number", which === "old" ? line.oldNumber : line.newNumber, context),
          marker(line, classes),
          code(hunk, line, which, context),
        ],
  );
}

function noteLabel(note: DiffNote, locale: string): string {
  const label = diffString(locale, note.kind);
  return note.kind === "mode" ? label.replace("{modes}", note.modes) : label;
}

function fileLabel(file: DiffFile, locale: string): string {
  const notes =
    file.notes.length === 0
      ? ""
      : `  (${file.notes.map((note) => noteLabel(note, locale)).join(", ")})`;
  return names(file) + notes;
}

function names({ oldName, newName }: DiffFile): string {
  if (oldName === newName || oldName === "") return newName;
  return newName === "" ? oldName : `${oldName} -> ${newName}`;
}

/** One element for one row, keyed by `key`. */
export function renderRow(row: DiffRow, key: string, context: RowContext): ReactElement {
  const { classes } = context;
  if (row.kind === "file") {
    return createElement(
      "span",
      { key, className: classes.file, "data-diff-file": "" },
      fileLabel(row.file, context.locale),
    );
  }
  if (row.kind === "hunk") {
    return createElement(
      "span",
      { key, className: classes.hunk, "data-diff-hunk": "" },
      row.header,
    );
  }
  if (row.kind === "collapsed") {
    return createElement(
      Button,
      {
        key,
        variant: "quiet",
        className: classes.collapsed,
        onPress: () => context.expand(row.id),
      },
      context.collapsedLabel(row.hidden),
    );
  }
  if (row.kind === "line") {
    const { line, hunk } = row;
    return createElement(
      "div",
      {
        key,
        className: `${classes.line} ${tint(line, classes)}`.trimEnd(),
        "data-op": line.op,
      },
      numberCell("old", line.oldNumber, context),
      numberCell("new", line.newNumber, context),
      marker(line, classes),
      code(hunk, line, sideOf(line), context),
    );
  }
  return createElement(
    "div",
    { key, className: classes.line, "data-split": "" },
    splitSide(row.hunk, row.left, "old", context),
    splitSide(row.hunk, row.right, "new", context),
  );
}
