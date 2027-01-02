import {
  createElement,
  useEffect,
  useReducer,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { useOptionalClipboard, useRenderContext, type DirectHandle } from "../../react/index.ts";
import { Button } from "../button/index.ts";
import { startTimer } from "../../runtime/timers.ts";
import { cn } from "../../jsx/class-names.ts";
import { IN_CELLS } from "../shared/cell-fallback.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { forwardedAttributes } from "../shared/props-render.ts";
import { useOpened } from "./use-opened.ts";
import {
  HIGHLIGHT_MAX_WINDOW_LINES,
  MarkupUnavailableError,
  type HighlightToken,
} from "../../jsx/index.ts";
import { CodeCache } from "./code-cache.ts";
import {
  CODE_BLOCK_CLASSES,
  CODE_BLOCK_DEFAULTS,
  type CodeCopyState,
  type CodeBlockClasses,
  type CodeBlockDefaults,
} from "./code-block-defaults.ts";
import { useLocale } from "../shared/i18n.ts";
import { useAscii, usePixelLayout } from "../../react/root-context.ts";
import { asciiText } from "../shared/ascii.ts";
import { createParent } from "../shared/create-parent.ts";

/** A line or an inclusive range of lines, numbered from 1 as the gutter shows them. */
export type CodeBlockLineSelector = number | readonly [first: number, last: number];

/** The window of a large input a block draws; the owner of a scrolling view supplies it. */
export interface CodeBlockRange {
  /** Zero-based first line drawn. */
  readonly first: number;
  /** Lines drawn, at most 4096. */
  readonly count: number;
}

export interface CodeBlockProps {
  id?: string;
  "aria-label"?: string;
  /** The code to show. */
  code: string;
  /** A language name or alias (`ts`, `python`, `sh`); empty or unknown draws plain text. */
  language?: string;
  /** Draw a line-number gutter. Default `CODE_BLOCK_DEFAULTS.lineNumbers`. */
  lineNumbers?: boolean;
  /** Fold long lines onto further rows, breaking inside a token wider than the line; off clips them. Default `CODE_BLOCK_DEFAULTS.wrap`. */
  wrap?: boolean;
  /** Columns between tab stops. Selecting the drawn code then copies spaces; the copy button keeps the tabs. Default: the terminal's 4. */
  tabSize?: number;
  /** Lines to mark, numbered from 1 as the gutter shows them: `[3, [7, 9]]`. */
  highlightLines?: readonly CodeBlockLineSelector[];
  /** Draw only this window of the code; the rest is neither drawn nor highlighted. */
  range?: CodeBlockRange;
  /** Draw the language name above the lines. Default `CODE_BLOCK_DEFAULTS.showLanguage`. */
  showLanguage?: boolean;
  /** Draw a copy button above the lines that writes the whole code to the clipboard. Default `CODE_BLOCK_DEFAULTS.copyButton`. */
  copyButton?: boolean;
  /** The label of the copy button. Default `CODE_BLOCK_DEFAULTS.copyLabel`. */
  copyLabel?: CodeBlockDefaults["copyLabel"];
  /** The icon before the copy label. Default `CODE_BLOCK_DEFAULTS.copyIcon`. */
  copyIcon?: CodeBlockDefaults["copyIcon"];
  /** Called with the text the copy button wrote to the clipboard. */
  onCopy?: (text: string) => void;
  /** The gutter number of the code's first line. Default `CODE_BLOCK_DEFAULTS.firstLineNumber`. */
  firstLineNumber?: number;
  /** Most lines drawn when there is no `range`. Default `CODE_BLOCK_DEFAULTS.maxLines`. */
  maxLines?: number;
  /** Most lines parsed only to reach the window per render. Default `CODE_BLOCK_DEFAULTS.parseBudget`. */
  parseBudget?: number;
  /** Replaces the classes of the named elements, token classes included. */
  classes?: Partial<Omit<CodeBlockClasses, "tokens">> & {
    readonly tokens?: Partial<CodeBlockClasses["tokens"]>;
  };
  /** The note under a capped block. Default `CODE_BLOCK_DEFAULTS.moreLabel`. */
  moreLabel?: CodeBlockDefaults["moreLabel"];
  /** Added to the root's classes. */
  className?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `CodeBlock`: a parent supplies the props of the blocks below it. */
export const CodeBlockContext = createSlotContext<CodeBlockProps, DirectHandle>();

/**
 * With `layout: "pixels"` the block can start between two cells while its lines stay in them, up to
 * half a row off their boxes: that much is kept free over the first line and under the last.
 */
const PIXEL_LAYOUT_CLASSES: CodeBlockClasses = Object.freeze({
  ...CODE_BLOCK_CLASSES,
  root: cn(CODE_BLOCK_CLASSES.root, "py-2"),
  header: cn(CODE_BLOCK_CLASSES.header, "mb-2"),
});

function mergedClasses(
  base: CodeBlockClasses,
  overrides: CodeBlockProps["classes"],
): CodeBlockClasses {
  if (overrides === undefined) return base;
  return { ...base, ...overrides, tokens: { ...base.tokens, ...overrides.tokens } };
}

function marked(
  selectors: readonly CodeBlockLineSelector[] | undefined,
): (line: number) => boolean {
  if (selectors === undefined || selectors.length === 0) return () => false;
  return (line) =>
    selectors.some((selector) =>
      typeof selector === "number" ? selector === line : line >= selector[0] && line <= selector[1],
    );
}

/** The runs of a line with each tab turned into the spaces that reach the next stop of `size` columns. */
// shortcut: counts a column per code point, so a tab after wide characters stops a column early.
function expandTabs(tokens: readonly HighlightToken[], size: number): readonly HighlightToken[] {
  let column = 0;
  return tokens.map((token) => {
    let text = "";
    for (const character of token.text) {
      const added = character === "\t" ? " ".repeat(size - (column % size)) : character;
      text += added;
      column += character === "\t" ? added.length : 1;
    }
    return { ...token, text };
  });
}

function codeLine(
  tokens: readonly HighlightToken[],
  classes: CodeBlockClasses,
  clipped: boolean,
  key: string,
): ReactElement {
  // An empty line still takes a row: its single blank run is trimmed when the selection is copied.
  const runs = tokens.length === 0 ? [{ text: " ", class: "plain" as const }] : tokens;
  return createParent(
    "div",
    {
      key,
      className: `${classes.code} ${clipped ? classes.codeClipped : classes.codeWrapped}`,
      "data-text-line": "",
    },
    runs.map((token, index) =>
      createElement(
        "span",
        {
          key: index,
          className: `${classes.token} ${classes.tokens[token.class]}`,
          selectable: true,
          "data-token": token.class,
        },
        token.text,
      ),
    ),
  );
}

/** The copy button: an icon in its own run (so the label keeps the interface face) and the label, which is also its name. */
function copyControl(label: string, icon: ReactNode, onPress: () => void): ReactElement {
  return createElement(
    Button,
    { key: "copy", size: "small", variant: "secondary", onPress, "aria-label": label },
    createElement(
      "div",
      { className: "flex flex-row items-center gap-1" },
      typeof icon === "string" && icon !== ""
        ? createElement("span", { key: "icon" }, icon)
        : icon || null,
      createElement("span", { key: "text" }, label),
    ),
  );
}

/** The note under a capped block: the application's own as written, else the library's, in ASCII there. */
function useMoreNote(
  own: CodeBlockDefaults["moreLabel"] | undefined,
): CodeBlockDefaults["moreLabel"] {
  const ascii = useAscii();
  const label = own ?? CODE_BLOCK_DEFAULTS.moreLabel;
  if (!ascii || label !== CODE_BLOCK_DEFAULTS.moreLabel) return label;
  return (hidden, locale) => asciiText(label(hidden, locale));
}

/** The row above the code: the language's name and the copy button. */
function codeHeader(classes: CodeBlockClasses, language: string, copy: ReactNode): ReactElement {
  return createElement(
    "div",
    { key: "header", className: classes.header },
    createElement("span", { key: "label", className: classes.label }, language),
    copy,
  );
}

/**
 * Source code with syntax highlighting done by the native engine, one element per line. The
 * language grammar names each run's token class and `classes.tokens` maps the class to Tailwind
 * utilities, so a theme re-skins the highlighting without touching the component. The gutter is
 * not selectable: a copy holds the code only.
 */
export function CodeBlock(props: CodeBlockProps): ReactElement {
  const [merged, ref] = useContextProps(props, CodeBlockContext);
  const markup = useRenderContext().markup;
  if (markup === undefined) throw new MarkupUnavailableError();
  const [, again] = useReducer((tick: number) => tick + 1, 0);
  const clipboard = useOptionalClipboard();
  const [copied, setCopied] = useState<CodeCopyState>("idle");
  const { locale } = useLocale();
  const {
    code,
    language = "",
    lineNumbers = CODE_BLOCK_DEFAULTS.lineNumbers,
    wrap = CODE_BLOCK_DEFAULTS.wrap,
    showLanguage = CODE_BLOCK_DEFAULTS.showLanguage,
    copyButton = CODE_BLOCK_DEFAULTS.copyButton,
    copyLabel = CODE_BLOCK_DEFAULTS.copyLabel,
    copyIcon = CODE_BLOCK_DEFAULTS.copyIcon,
    firstLineNumber = CODE_BLOCK_DEFAULTS.firstLineNumber,
    maxLines = CODE_BLOCK_DEFAULTS.maxLines,
    parseBudget = CODE_BLOCK_DEFAULTS.parseBudget,
    tabSize,
  } = merged;
  const pixelLayout = usePixelLayout();
  const classes = mergedClasses(
    pixelLayout ? PIXEL_LAYOUT_CLASSES : CODE_BLOCK_CLASSES,
    merged.classes,
  );
  const first = merged.range?.first ?? 0;
  // Each press of the note under a capped block draws one more window of lines.
  const [opened, openMore] = useOpened(code);
  const limit =
    merged.range === undefined
      ? Math.max(1, Math.min(maxLines, HIGHLIGHT_MAX_WINDOW_LINES)) +
        opened * HIGHLIGHT_MAX_WINDOW_LINES
      : Math.max(1, Math.min(merged.range.count, HIGHLIGHT_MAX_WINDOW_LINES));
  const [cache] = useState(() => new CodeCache());
  const {
    result,
    lines: drawn,
    pending,
  } = cache.windows(markup, { language, code, firstLine: first, lineLimit: limit, parseBudget });
  // Reaching a window far into a huge input takes several budgeted calls; each one continues
  // where the last stopped, so a timer asks again until the window is highlighted.
  useEffect(() => {
    if (pending === null) return undefined;
    const timer = startTimer(again, 0);
    return () => timer.cancel();
  }, [pending]);
  useEffect(() => {
    if (copied === "idle") return undefined;
    const timer = startTimer(() => setCopied("idle"), CODE_BLOCK_DEFAULTS.copiedForMs);
    return () => timer.cancel();
  }, [copied]);
  const copy = (): void => {
    if (clipboard === undefined) return;
    void clipboard
      .write(code)
      .then((receipt) =>
        setCopied(!receipt.ok ? "failed" : receipt.acceptance === "expected" ? "copied" : "sent"),
      );
    merged.onCopy?.(code);
  };
  const named = showLanguage && result.language !== "";
  const isMarked = marked(merged.highlightLines);
  const width = String(Math.max(firstLineNumber + first + drawn.length - 1, 1)).length;
  const look = JSON.stringify([merged.classes, wrap, lineNumbers, firstLineNumber, width, tabSize]);
  const lines = cache.lines(look, drawn, first, merged.highlightLines, (tokens, index) => {
    const number = firstLineNumber + first + index;
    const key = String(first + index);
    const runs = tabSize === undefined ? tokens : expandTabs(tokens, Math.max(1, tabSize));
    const body = codeLine(runs, classes, !wrap, "code");
    const gutter = lineNumbers
      ? createElement(
          "span",
          { key: "gutter", className: classes.gutter, ...IN_CELLS },
          `${String(number).padStart(width)}${CODE_BLOCK_DEFAULTS.gutterGap}`,
        )
      : null;
    return createElement(
      "div",
      {
        key,
        // Code reads left to right in every language.
        dir: "ltr",
        className: isMarked(number) ? `${classes.line} ${classes.lineHighlighted}` : classes.line,
        "data-line": number,
        ...(isMarked(number) ? { "data-highlighted": "true" } : {}),
      },
      gutter,
      body,
    );
  });
  const moreLabel = useMoreNote(merged.moreLabel);
  const hidden =
    merged.range === undefined ? Math.max(0, result.totalLines - first - drawn.length) : 0;
  return createParent(
    "div",
    {
      ...forwardedAttributes(merged),
      ...(merged.id === undefined ? {} : { id: merged.id }),
      "aria-label": merged["aria-label"],
      ref,
      className: cn(classes.root, merged.className),
      "data-code-block": result.language === "" ? "plain" : result.language,
    },
    [
      named || copyButton
        ? codeHeader(
            classes,
            named ? result.language : "",
            copyButton ? copyControl(copyLabel(copied, locale), copyIcon(copied), copy) : null,
          )
        : null,
      ...lines,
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
