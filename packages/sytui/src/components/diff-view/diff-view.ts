import {
  createElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import { useRenderContext, type DirectHandle } from "../../react/index.ts";
import { usePixelLayout } from "../../react/root-context.ts";
import { startTimer } from "../../runtime/timers.ts";
import { MarkupUnavailableError, type MarkupProvider } from "../../jsx/index.ts";
import type { LayoutEvent } from "../shared/events.ts";
import { cn } from "../../jsx/class-names.ts";
import { Button } from "../button/index.ts";
import { useOpened } from "../code-block/use-opened.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { forwardedAttributes } from "../shared/props-render.ts";
import {
  DIFF_VIEW_CLASSES,
  DIFF_VIEW_DEFAULTS,
  type DiffViewClasses,
  diffString,
} from "./diff-view-defaults.ts";
import { useLocale } from "../shared/i18n.ts";
import { parsePatch, withBareEnd, type DiffFile, type DiffHunk } from "./diff-patch.ts";
import { diffRows, type DiffRow } from "./diff-rows.ts";
import { highlightRows, type Highlighted } from "./diff-view-highlight.ts";
import { noNewlineNote, renderRow } from "./diff-view-render.ts";
import { textWidth } from "../shared/utils.ts";
import { useWidthAsked } from "./diff-view-width.ts";
import { createParent } from "../shared/create-parent.ts";

/** The window of a large diff a view draws, counted in rows after unchanged runs fold. */
export interface DiffViewRange {
  /** Zero-based first row drawn. */
  readonly first: number;
  /** Rows drawn. */
  readonly count: number;
}

export interface DiffViewProps {
  id?: string;
  "aria-label"?: string;
  /** A unified diff (`git diff`, `diff -u`, or one bare hunk); read before `oldText` and `newText`. */
  patch?: string;
  /** The old text; with `newText`, the native engine diffs the two and the whole file is shown. */
  oldText?: string;
  /** The new text; see `oldText`. */
  newText?: string;
  /** Names the file of an `oldText`/`newText` diff, for its header row and its language. */
  fileName?: string;
  /** A language name or alias (`ts`, `python`); default: the file name's extension. Unknown draws plain text. */
  language?: string;
  /** Default `DIFF_VIEW_DEFAULTS.mode`. */
  mode?: "unified" | "split";
  /** Default `DIFF_VIEW_DEFAULTS.splitMinWidth`. */
  splitMinWidth?: number;
  /** Default `DIFF_VIEW_DEFAULTS.context`. */
  context?: number;
  /** Default `DIFF_VIEW_DEFAULTS.lineNumbers`. */
  lineNumbers?: boolean;
  /** Folds long lines instead of clipping them. Default `DIFF_VIEW_DEFAULTS.wrap`. */
  wrap?: boolean;
  /** Default `DIFF_VIEW_DEFAULTS.fileHeaders`. */
  fileHeaders?: boolean;
  /** Draw only this window of rows; the rest are neither drawn nor highlighted. */
  range?: DiffViewRange;
  /** Default `DIFF_VIEW_DEFAULTS.maxRows`. */
  maxRows?: number;
  /** Default `DIFF_VIEW_DEFAULTS.parseBudget`. */
  parseBudget?: number;
  /** Replaces the classes of the named elements, token classes included. */
  classes?: Partial<Omit<DiffViewClasses, "tokens">> & {
    readonly tokens?: Partial<DiffViewClasses["tokens"]>;
  };
  collapsedLabel?: (hidden: number) => string;
  moreLabel?: (hidden: number) => string;
  emptyLabel?: string;
  /** Added to the root's classes. */
  className?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `DiffView`: a parent supplies the props of the views below it. */
export const DiffViewContext = createSlotContext<DiffViewProps, DirectHandle>();

/**
 * With `layout: "pixels"` the view can start between two cells while its lines stay in them, up to
 * half a row off their boxes: that much is kept free over the first line and under the last.
 */
const PIXEL_LAYOUT_CLASSES: DiffViewClasses = Object.freeze({
  ...DIFF_VIEW_CLASSES,
  root: cn(DIFF_VIEW_CLASSES.root, "py-2"),
});

function mergedClasses(
  base: DiffViewClasses,
  overrides: DiffViewProps["classes"],
): DiffViewClasses {
  if (overrides === undefined) return base;
  return {
    ...base,
    ...overrides,
    tokens: { ...base.tokens, ...overrides.tokens },
  };
}

/** The extension of the file a patch or `fileName` names, which the highlighter resolves as an alias. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

function filesOf(
  markup: MarkupProvider,
  patch: string | undefined,
  oldText: string | undefined,
  newText: string | undefined,
  fileName = "",
): readonly DiffFile[] {
  if (patch !== undefined) return parsePatch(patch);
  if (oldText === undefined || newText === undefined) {
    throw new TypeError("DiffView needs a patch, or both oldText and newText");
  }
  const [file] = parsePatch(markup.diff(oldText, newText));
  let hunks = file?.hunks ?? [];
  // The engine's diff reads lines, so a last line break only one text has is not in it.
  if (oldText !== "" && newText !== "" && oldText.endsWith("\n") !== newText.endsWith("\n")) {
    const bare = oldText.endsWith("\n") ? "new" : "old";
    hunks = hunks.map((hunk) => withBareEnd(hunk, bare));
  }
  return [{ oldName: fileName, newName: fileName, hunks, notes: [] }];
}

/** The language of every hunk: `language`, else the extension of its file's name. */
function languagesOf(
  files: readonly DiffFile[],
  language: string | undefined,
): Map<DiffHunk, string> {
  const map = new Map<DiffHunk, string>();
  for (const file of files) {
    const name = file.newName === "" ? file.oldName : file.newName;
    for (const hunk of file.hunks) map.set(hunk, language ?? extensionOf(name));
  }
  return map;
}

/** Digits of the widest line number in the diff. */
function widestNumber(files: readonly DiffFile[]): number {
  let widest = 1;
  for (const file of files) {
    for (const hunk of file.hunks) {
      const last = hunk.lines.at(-1);
      widest = Math.max(
        widest,
        String(Math.max(last?.oldNumber ?? 0, last?.newNumber ?? 0)).length,
      );
    }
  }
  return widest;
}

const hasChange = (files: readonly DiffFile[]): boolean =>
  files.some(
    (file) =>
      file.notes.length > 0 ||
      file.hunks.some((hunk) => hunk.lines.some((line) => line.op !== "context")),
  );

/** The tokens of `rows`, asked for again until the engine's budget has reached all of them. */
function useHighlightedRows(
  markup: MarkupProvider,
  rows: readonly DiffRow[],
  languages: ReadonlyMap<DiffHunk, string>,
  parseBudget: number,
): Highlighted {
  const [pass, again] = useReducer((count: number) => count + 1, 0);
  // A new `pass` asks again for a window the last call's budget did not reach.
  const request = useMemo(
    () => ({ pass, rows, languages, parseBudget }),
    [pass, rows, languages, parseBudget],
  );
  const highlighted = useMemo(
    () => highlightRows(markup, request.rows, request.languages, request.parseBudget),
    [markup, request],
  );
  // Reaching a window far into a huge hunk takes several budgeted calls, as in `CodeBlock`.
  useEffect(() => {
    if (highlighted.complete) return undefined;
    const timer = startTimer(again, 0);
    return () => timer.cancel();
  }, [highlighted]);
  return highlighted;
}

/**
 * A diff of a unified patch, or of two texts the native engine diffs, drawn one element per
 * row. Syntax highlighting comes from the same native highlighter as `CodeBlock`; added and
 * removed rows take their tint from `classes`. Gutters and markers are not selectable, so a
 * copy holds the code only. Unchanged runs longer than `context` lines on either side of a
 * change fold into a button that expands them.
 */
export function DiffView(props: DiffViewProps): ReactElement {
  const [merged, ref] = useContextProps(props, DiffViewContext);
  const markup = useRenderContext().markup;
  if (markup === undefined) throw new MarkupUnavailableError();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [width, setWidth] = useState<number | null>(null);
  const {
    mode = DIFF_VIEW_DEFAULTS.mode,
    splitMinWidth = DIFF_VIEW_DEFAULTS.splitMinWidth,
    context = DIFF_VIEW_DEFAULTS.context,
    fileHeaders = DIFF_VIEW_DEFAULTS.fileHeaders,
    maxRows = DIFF_VIEW_DEFAULTS.maxRows,
    parseBudget = DIFF_VIEW_DEFAULTS.parseBudget,
    moreLabel = DIFF_VIEW_DEFAULTS.moreLabel,
  } = merged;
  const { locale } = useLocale();
  const emptyLabel = merged.emptyLabel ?? diffString(locale, "empty");
  const base = usePixelLayout() ? PIXEL_LAYOUT_CLASSES : DIFF_VIEW_CLASSES;
  const classes = useMemo(() => mergedClasses(base, merged.classes), [base, merged.classes]);
  const { patch, oldText, newText, fileName } = merged;
  const files = useMemo(
    () => filesOf(markup, patch, oldText, newText, fileName),
    [markup, patch, oldText, newText, fileName],
  );
  const split = mode === "split" && (width === null || width >= splitMinWidth);
  const all = useMemo(
    () => diffRows(files, { split, context, expanded, fileHeaders }),
    [files, split, context, expanded, fileHeaders],
  );
  const first = merged.range?.first ?? 0;
  const [opened, openMore] = useOpened(patch ?? newText ?? "");
  const count = merged.range?.count ?? maxRows * (opened + 1);
  const rows = useMemo(() => all.slice(first, first + count), [all, first, count]);
  const languages = useMemo(() => languagesOf(files, merged.language), [files, merged.language]);
  const highlighted = useHighlightedRows(markup, rows, languages, parseBudget);
  const onLayoutChange = useCallback(
    (event: LayoutEvent): void => setWidth(event.contentRect.width),
    [],
  );
  const id = useId();
  const numberWidth = useMemo(() => widestNumber(files), [files]);
  const lineNumbers = merged.lineNumbers ?? DIFF_VIEW_DEFAULTS.lineNumbers;
  const wrap = merged.wrap ?? DIFF_VIEW_DEFAULTS.wrap;
  const collapsedLabel = merged.collapsedLabel ?? DIFF_VIEW_DEFAULTS.collapsedLabel;
  // Unchanged rows stay the same elements, so a parent that renders again costs no row work.
  const elements = useMemo(() => {
    const rowContext = {
      id,
      classes,
      highlighted,
      lineNumbers,
      wrap,
      numberWidth,
      collapsedLabel: (hidden: number) => collapsedLabel(hidden, locale),
      locale,
      expand: (run: string): void => setExpanded((now) => new Set(now).add(run)),
    };
    return rows.map((row, index) => renderRow(row, String(first + index), rowContext));
  }, [
    id,
    classes,
    highlighted,
    lineNumbers,
    wrap,
    numberWidth,
    collapsedLabel,
    locale,
    rows,
    first,
  ]);
  const hidden = merged.range === undefined ? Math.max(0, all.length - first - rows.length) : 0;
  const spacer = useWidthAsked(files, rows, {
    mode,
    splitMinWidth,
    split,
    context,
    expanded,
    fileHeaders,
    first,
    count,
    gutter: lineNumbers ? numberWidth + 1 : 0,
    note: textWidth(noNewlineNote(locale)),
  });
  const rootClass = cn(classes.root, merged.className);
  return createParent(
    "div",
    {
      ...forwardedAttributes(merged),
      ...(merged.id === undefined ? {} : { id: merged.id }),
      "aria-label": merged["aria-label"],
      ref,
      // Code reads left to right in every language, and so do its two sides.
      dir: "ltr",
      className: rootClass,
      onLayoutChange,
      "data-diff-view": split ? "split" : "unified",
    },
    [
      spacer,
      ...elements,
      hasChange(files)
        ? null
        : createElement("span", { key: "empty", className: classes.empty }, emptyLabel),
      hidden > 0
        ? createElement(
            Button,
            { key: "more", look: classes.more, onPress: openMore },
            moreLabel(hidden, locale),
          )
        : null,
    ],
  );
}
