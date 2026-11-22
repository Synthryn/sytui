import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState,
  type ReactElement,
  type Ref,
} from "react";
import { useRenderContext, type DirectHandle } from "../../react/index.ts";
import { startTimer } from "../../runtime/timers.ts";
import { MarkupUnavailableError, type MarkupProvider } from "../../jsx/index.ts";
import type { LayoutEvent } from "../shared/events.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import {
  DIFF_VIEW_CLASSES,
  DIFF_VIEW_DEFAULTS,
  type DiffViewClasses,
} from "./diff-view-defaults.ts";
import { parsePatch, type DiffFile, type DiffHunk } from "./diff-patch.ts";
import { diffRows } from "./diff-rows.ts";
import { highlightRows } from "./diff-view-highlight.ts";
import { renderRow } from "./diff-view-render.ts";

/** The window of a large diff a view draws, counted in rows after unchanged runs fold. */
export interface DiffViewRange {
  /** Zero-based first row drawn. */
  readonly first: number;
  /** Rows drawn. */
  readonly count: number;
}

export interface DiffViewProps {
  id?: string;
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

function mergedClasses(overrides: DiffViewProps["classes"]): DiffViewClasses {
  if (overrides === undefined) return DIFF_VIEW_CLASSES;
  return {
    ...DIFF_VIEW_CLASSES,
    ...overrides,
    tokens: { ...DIFF_VIEW_CLASSES.tokens, ...overrides.tokens },
  };
}

/** The extension of the file a patch or `fileName` names, which the highlighter resolves as an alias. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

function filesOf(
  markup: MarkupProvider,
  props: Pick<DiffViewProps, "patch" | "oldText" | "newText" | "fileName">,
): readonly DiffFile[] {
  const { patch, oldText, newText, fileName = "" } = props;
  if (patch !== undefined) return parsePatch(patch);
  if (oldText === undefined || newText === undefined) {
    throw new TypeError("DiffView needs a patch, or both oldText and newText");
  }
  const [file] = parsePatch(markup.diff(oldText, newText));
  const hunks = file?.hunks ?? [];
  return [{ oldName: fileName, newName: fileName, hunks }];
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
  files.some((file) => file.hunks.some((hunk) => hunk.lines.some((line) => line.op !== "context")));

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
  const [, again] = useReducer((tick: number) => tick + 1, 0);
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
    emptyLabel = DIFF_VIEW_DEFAULTS.emptyLabel,
  } = merged;
  const classes = mergedClasses(merged.classes);
  const { patch, oldText, newText, fileName } = merged;
  const files = useMemo(
    () =>
      filesOf(markup, {
        ...(patch === undefined ? {} : { patch }),
        ...(oldText === undefined ? {} : { oldText }),
        ...(newText === undefined ? {} : { newText }),
        ...(fileName === undefined ? {} : { fileName }),
      }),
    [markup, patch, oldText, newText, fileName],
  );
  const split = mode === "split" && (width === null || width >= splitMinWidth);
  const all = useMemo(
    () => diffRows(files, { split, context, expanded, fileHeaders }),
    [files, split, context, expanded, fileHeaders],
  );
  const first = merged.range?.first ?? 0;
  const rows = all.slice(first, first + (merged.range?.count ?? maxRows));
  const languages = useMemo(() => languagesOf(files, merged.language), [files, merged.language]);
  const highlighted = highlightRows(markup, rows, languages, parseBudget);
  // Reaching a window far into a huge hunk takes several budgeted calls, as in `CodeBlock`.
  useEffect(() => {
    if (highlighted.complete) return undefined;
    const timer = startTimer(again, 0);
    return () => timer.cancel();
  }, [highlighted]);
  const onLayoutChange = useCallback(
    (event: LayoutEvent): void => setWidth(event.contentRect.width),
    [],
  );
  const rowContext = {
    classes,
    highlighted,
    lineNumbers: merged.lineNumbers ?? DIFF_VIEW_DEFAULTS.lineNumbers,
    numberWidth: widestNumber(files),
    collapsedLabel: merged.collapsedLabel ?? DIFF_VIEW_DEFAULTS.collapsedLabel,
    expand: (id: string): void => setExpanded((now) => new Set(now).add(id)),
  };
  const hidden = merged.range === undefined ? Math.max(0, all.length - first - rows.length) : 0;
  const rootClass =
    merged.className === undefined ? classes.root : `${classes.root} ${merged.className}`;
  return createElement(
    "div",
    {
      ...(merged.id === undefined ? {} : { id: merged.id }),
      ref,
      className: rootClass,
      onLayoutChange,
      "data-diff-view": split ? "split" : "unified",
    },
    ...rows.map((row, index) => renderRow(row, String(first + index), rowContext)),
    hasChange(files)
      ? null
      : createElement("span", { key: "empty", className: classes.empty }, emptyLabel),
    hidden > 0
      ? createElement("span", { key: "more", className: classes.more }, moreLabel(hidden))
      : null,
  );
}
