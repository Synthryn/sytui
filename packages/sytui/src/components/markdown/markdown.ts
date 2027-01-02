import {
  createElement,
  useEffect,
  useLayoutEffect,
  useReducer,
  useState,
  type ReactElement,
  type RefCallback,
  type Ref,
} from "react";
import { useOptionalClipboard, useRenderContext, type DirectHandle } from "../../react/index.ts";
import { MarkupUnavailableError, type MarkupProvider } from "../../jsx/index.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { cn } from "../../jsx/class-names.ts";
import { NONE } from "../../react/direct/amounts.ts";
import { useRoomSharing } from "../../react/direct/room-sharing.ts";
import { useAscii, useDrawing, usePixelLayout } from "../../react/root-context.ts";
import { HEADING_CELL_CLASS } from "../heading/heading.ts";
import { useLocale } from "../shared/i18n.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { defineStrings } from "../shared/strings.ts";
import { SIXTEEN_CODE_FILL, useLostFills } from "../shared/lost-fills.ts";
import { forwardedAttributes } from "../shared/props-render.ts";
import type { CodeBlockProps } from "../code-block/index.ts";
import {
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
  type MarkdownClasses,
  type MarkdownDefaults,
  type MarkdownMarkers,
} from "./markdown-defaults.ts";
import { useEvent, useMergedRefs } from "../shared/utils.ts";
import { normalizeAppLinkSchemes } from "../../core/link-policy.ts";
import { OpenLinkContext } from "./markdown-inline.ts";
import { copiedText } from "./markdown-render.ts";
import { MarkdownElements, noteOf, type MarkdownPart } from "./markdown-elements.ts";
import { MarkdownFit, MarkdownFrame } from "./markdown-fit.ts";
import { MarkdownStream } from "./markdown-stream.ts";

const markdownString = defineStrings("markdown", {
  en: {
    noRoom: "There is no room to show this text.",
    tooLong: "This text is too long to show whole. Lines shown: {count}",
  },
  de: {
    noRoom: "Für diesen Text ist kein Platz.",
    tooLong: "Dieser Text ist zu lang, um ihn ganz zu zeigen. Gezeigte Zeilen: {count}",
  },
  ja: {
    noRoom: "このテキストを表示する余裕がありません。",
    tooLong: "テキストが長すぎるため、全体を表示できません。表示中の行数: {count}",
  },
  he: {
    noRoom: "אין מקום להציג את הטקסט הזה.",
    tooLong: "הטקסט ארוך מכדי להציג את כולו. שורות מוצגות: {count}",
  },
});

/** A window of top-level blocks. */
export interface MarkdownRange {
  /** Zero-based first block drawn. */
  readonly first: number;
  /** Blocks drawn. */
  readonly count: number;
}

export interface MarkdownProps {
  id?: string;
  "aria-label"?: string;
  /** The Markdown text: CommonMark plus GFM tables, task lists, strikethrough and autolinks. */
  source: string;
  /** The source may still grow; only its trailing open blocks are parsed again. Default `MARKDOWN_DEFAULTS.streaming`. */
  streaming?: boolean;
  /** What copying returns, `source` Markdown or `rendered` text. Default `MARKDOWN_DEFAULTS.copyAs`. */
  copyAs?: MarkdownDefaults["copyAs"];
  /** The document takes focus and copies on `copyKey`. Default `MARKDOWN_DEFAULTS.copyable`. */
  copyable?: boolean;
  /** The key that copies a focused document, such as `y` or `ctrl+shift+c`. Default `MARKDOWN_DEFAULTS.copyKey`. */
  copyKey?: string;
  /**
   * Mount only these top-level blocks, numbered from 0; the rest are parsed but not drawn. The
   * engine lays out every mounted node on each frame, so a viewer over a very long answer
   * mounts the window it shows and gives the rest their height itself.
   */
  range?: MarkdownRange;
  /** Called with the number of top-level blocks whenever it changes. */
  onBlockCount?: (count: number) => void;
  /** Called with the text the copy key wrote to the clipboard. */
  onCopy?: (text: string) => void;
  /** Called with the destination of a pressed link; links are not pressable without it. */
  onOpenLink?: (uri: string) => void;
  /**
   * Schemes the app handles itself, such as `"app-address"` (names without the colon). A link
   * to one is drawn as a link, takes focus and calls `onOpenLink`, but is never written to the
   * terminal as an OSC 8 hyperlink. `http`, `https`, `mailto` and `file` keep their usual
   * behaviour; any other scheme stays plain text, with its address after the label.
   */
  appLinkSchemes?: readonly string[];
  /** Replaces the classes of the named elements. */
  classes?: Partial<MarkdownClasses>;
  /**
   * Headings of this level and above (1 is `#` only, 2 adds `##`, ...) draw at `textScale` 2:
   * twice as wide and tall where the app runs with `textSizing`, unchanged elsewhere. Default 0.
   */
  scaleHeadings?: number;
  /** Replaces the list markers. */
  markers?: Partial<MarkdownMarkers>;
  /** The text standing in for an image. Default `MARKDOWN_DEFAULTS.imageLabel`. */
  imageLabel?: MarkdownDefaults["imageLabel"];
  /** The title line of a GFM alert. Default `MARKDOWN_DEFAULTS.alertTitle`. */
  alertTitle?: MarkdownDefaults["alertTitle"];
  /** Props for every fenced code block (`lineNumbers`, `wrap`, `classes`, ...). */
  codeBlock?: Partial<CodeBlockProps>;
  /** Added to the root's classes. */
  className?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

/** Slot context of `Markdown`: a parent supplies the props of the documents below it. */
export const MarkdownContext = createSlotContext<MarkdownProps, DirectHandle>();

/** Whether `event` is the key `spec` names: `y`, `ctrl+c`, `ctrl+shift+c`. */
function pressed(event: DirectKeyEvent, spec: string): boolean {
  const parts = spec.toLowerCase().split("+");
  const key = parts.pop();
  const held = new Set(event.modifiers.map((name) => name.toLowerCase()));
  return (
    event.key.toLowerCase() === key &&
    held.size === parts.length &&
    parts.every((name) => held.has(name))
  );
}

/** The lines of `text` before `end`, the last one whether it is complete or not. */
function linesBefore(text: string, end: number): number {
  let count = 0;
  for (let at = 0; at !== -1 && at < end; at = text.indexOf("\n", at) + 1 || -1) count += 1;
  return count;
}

/** A last line that is only a pipe, a number or a list marker so far: what it becomes is unknown. */
const UNDECIDED = /^[ \t]*(?:\||\d{1,9}[.)]?|[-*+])[ \t]*$/u;

/** `source` without an undecided last line, so a growing table or list never flashes as text. */
function settled(source: string): string {
  const start = source.lastIndexOf("\n") + 1;
  return UNDECIDED.test(source.slice(start)) ? source.slice(0, start) : source;
}

const isClassName = (key: string): key is keyof MarkdownClasses =>
  Object.hasOwn(MARKDOWN_CLASSES, key);

const ASCII_BULLETS = Object.freeze(["*", "-", "+"]);

const CELL_CLASSES: MarkdownClasses = {
  ...MARKDOWN_CLASSES,
  ...Object.fromEntries(
    HEADING_CELL_CLASS.flatMap((cell, index) => {
      const key = `heading${String(index + 1)}`;
      return isClassName(key) ? [[key, cn(MARKDOWN_CLASSES[key], cell)]] : [];
    }),
  ),
};

/** More digits than a number of lines has. */
const MANY = "0,000,000,000";
const NO_BLOCKS: MarkdownPart = Object.freeze({ elements: [], held: NONE, end: 0 });

/** What one document keeps of its blocks, and how much of it the app has room for. */
function useFit(
  markup: MarkupProvider,
  givenRef: Ref<DirectHandle> | undefined,
): {
  readonly blocks: MarkdownElements;
  readonly fit: MarkdownFit;
  readonly ref: RefCallback<DirectHandle> | undefined;
} {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const sharing = useRoomSharing();
  const [{ blocks, fit, rootRef }] = useState(() => {
    const text = new MarkdownFit(sharing, redraw);
    const setRoot = (root: DirectHandle | null): void => {
      text.root = root;
    };
    return { blocks: new MarkdownElements(sharing, markup), fit: text, rootRef: setRoot };
  });
  useLayoutEffect(() => fit.mount(), [fit]);
  return { blocks, fit, ref: useMergedRefs(givenRef, rootRef) };
}

/**
 * Markdown drawn as SyTUI elements. The block tree comes from the native parser; headings,
 * lists, quotes, tables and the rest are HTML-vocabulary elements whose Tailwind classes all come
 * from one class map (`classes`), and fenced code goes to `CodeBlock`. With `streaming`, text
 * appended to `source` parses only the trailing open blocks. Of a text with more elements than the
 * app has room for it draws the beginning, and a line that says how much that is.
 */
export function Markdown(props: MarkdownProps): ReactElement {
  const [merged, givenRef] = useContextProps(props, MarkdownContext);
  const markup = useRenderContext().markup;
  if (markup === undefined) throw new MarkupUnavailableError();
  const clipboard = useOptionalClipboard();
  const [stream] = useState(() => new MarkdownStream(markup));
  const { blocks, fit, ref } = useFit(markup, givenRef);
  const { locale } = useLocale();
  const {
    source,
    streaming = MARKDOWN_DEFAULTS.streaming,
    copyAs = MARKDOWN_DEFAULTS.copyAs,
    copyable = MARKDOWN_DEFAULTS.copyable,
    copyKey = MARKDOWN_DEFAULTS.copyKey,
    imageLabel = MARKDOWN_DEFAULTS.imageLabel,
    alertTitle = MARKDOWN_DEFAULTS.alertTitle,
    onOpenLink,
    onCopy,
    onBlockCount,
    range,
  } = merged;
  // One function for the life of the document: a new handler must not render every link again.
  const open = useEvent(onOpenLink);
  const text = streaming ? settled(source) : source;
  const parsed = stream.update(text, streaming);
  const blockCount = parsed.blocks.length;
  useEffect(() => {
    onBlockCount?.(blockCount);
  }, [onBlockCount, blockCount]);
  const ascii = useAscii();
  const markers: MarkdownMarkers = {
    ...MARKDOWN_DEFAULTS.markers,
    ...(ascii ? { bullets: ASCII_BULLETS } : {}),
    ...merged.markers,
  };
  const drawing = useDrawing();
  const pixelLayout = usePixelLayout();
  // In 16 colours the chip's own fill is the page's colour; the border's is not.
  const lost = useLostFills();
  const named: MarkdownClasses = {
    ...(drawing === "cells" ? CELL_CLASSES : MARKDOWN_CLASSES),
    ...(lost ? { inlineCode: cn(CELL_CLASSES.inlineCode, SIXTEEN_CODE_FILL) } : {}),
    ...merged.classes,
  };
  // The terminal's own text stays on its row, so a table's pictures move nothing around it. With
  // `layout: "pixels"` no line takes a row of its own, so a table's text is not moved either: the
  // head's padding and margin hold it clear of the line (a stacked table has no head).
  const unmoved = drawing === "mixed" || pixelLayout;
  const classes: MarkdownClasses = unmoved
    ? {
        ...named,
        tableHead: cn(named.tableHead, "pixel:*:translate-y-0", pixelLayout && "py-2 mb-2"),
        tableBody: cn(named.tableBody, "pixel:*:translate-y-0"),
      }
    : named;
  const shown = range === undefined ? 0 : Math.max(0, range.first);
  const drawn =
    range === undefined
      ? parsed.blocks
      : parsed.blocks.slice(shown, shown + Math.max(0, range.count));
  const appLinkSchemes = normalizeAppLinkSchemes(merged.appLinkSchemes);
  const need = blocks.take(drawn, shown, {
    classes,
    markers,
    imageLabel,
    alertTitle,
    scaleHeadings: merged.scaleHeadings ?? 0,
    taskCells: drawing === "cells" ? 3 : 2,
    appLinkSchemes,
    codeBlock: { ...MARKDOWN_DEFAULTS.codeBlock, ...merged.codeBlock },
  });
  const [noRoom, tooLong] = [markdownString(locale, "noRoom"), markdownString(locale, "tooLong")];
  const noteCost = blocks.noteCost(`${noRoom}${tooLong}${MANY}`);
  const share = fit.choose(need, noteCost);
  const { elements, held, end } =
    share.kind === "whole"
      ? blocks.whole(need)
      : share.kind === "part"
        ? blocks.beginning(text, fit.within(share.most))
        : NO_BLOCKS;
  useLayoutEffect(() => fit.drew(share, need, held, noteCost));
  const onKeyDown = (event: DirectKeyEvent): void => {
    if (!pressed(event, copyKey)) return;
    const copied =
      copyAs === "source" ? source : copiedText(parsed.blocks, markers, appLinkSchemes);
    void clipboard?.write(copied);
    onCopy?.(copied);
  };
  const document = createElement(
    "div",
    {
      ...forwardedAttributes(merged),
      ...(merged.id === undefined ? {} : { id: merged.id }),
      "aria-label": merged["aria-label"],
      ref,
      className: cn(classes.root, merged.className),
      "data-markdown": "document",
      "data-copy-as": copyAs,
      ...(copyable ? { tabIndex: 0, onKeyDown } : {}),
    },
    createElement(
      OpenLinkContext.Provider,
      { key: fit.edition, value: onOpenLink === undefined ? undefined : open },
      ...elements,
    ),
    share.kind === "whole" || share.kind === "none"
      ? null
      : noteOf(
          elements.length === 0
            ? noRoom
            : tooLong.replace(
                "{count}",
                new Intl.NumberFormat(locale).format(linesBefore(text, end)),
              ),
        ),
  );
  return createElement(MarkdownFrame, { fit, round: fit.round }, document);
}
