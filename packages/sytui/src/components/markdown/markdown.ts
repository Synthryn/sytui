import { createElement, useRef, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useOptionalClipboard, useRenderContext } from "../../react/index.ts";
import { MarkupUnavailableError, type MarkdownNode } from "../../jsx/index.ts";
import type { KeyboardEvent } from "../shared/events.ts";
import type { CodeBlockProps } from "../code-block/index.ts";
import {
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
  type MarkdownClasses,
  type MarkdownDefaults,
  type MarkdownMarkers,
} from "./markdown-defaults.ts";
import { renderBlock, renderedText, type MarkdownRenderOptions } from "./markdown-render.ts";
import { MarkdownStream } from "./markdown-stream.ts";

export interface MarkdownProps {
  id?: string;
  /** The Markdown text: CommonMark plus GFM tables, task lists, strikethrough and autolinks. */
  source: string;
  /** The source may still grow; only its trailing open block is parsed again. Default `MARKDOWN_DEFAULTS.streaming`. */
  streaming?: boolean;
  /** What copying returns, `source` Markdown or `rendered` text. Default `MARKDOWN_DEFAULTS.copyAs`. */
  copyAs?: MarkdownDefaults["copyAs"];
  /** The document takes focus and copies on Ctrl+C. Default `MARKDOWN_DEFAULTS.copyable`. */
  copyable?: boolean;
  /** Called with the text the copy key wrote to the clipboard. */
  onCopy?: (text: string) => void;
  /** Called with the destination of a pressed link; links are not pressable without it. */
  onOpenLink?: (uri: string) => void;
  /** Replaces the classes of the named elements. */
  classes?: Partial<MarkdownClasses>;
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
  ref?: Ref<DirectHandle>;
}

type Record_ = Readonly<Record<string, unknown>>;

/** Whether two option records hold the same values, so an inline literal does not drop the render cache. */
function sameValues(left: Record_, right: Record_): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => {
      const a = left[key];
      const b = right[key];
      return Object.is(a, b) || (isPlain(a) && isPlain(b) && sameValues(a, b));
    })
  );
}

function isPlain(value: unknown): value is Record_ {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Blocks as elements, kept while the options stay the same so a closed block renders once. */
class ElementCache {
  #options: MarkdownRenderOptions | null = null;
  #elements = new WeakMap<MarkdownNode, ReactElement | null>();

  render(nodes: readonly MarkdownNode[], options: MarkdownRenderOptions): ReactElement[] {
    if (this.#options === null || !sameOptions(this.#options, options)) {
      this.#options = options;
      this.#elements = new WeakMap();
    }
    const used = this.#options;
    const out: ReactElement[] = [];
    nodes.forEach((node, index) => {
      let element = this.#elements.get(node);
      if (element === undefined) {
        element = renderBlock(node, index, used);
        this.#elements.set(node, element);
      }
      if (element !== null) out.push(element);
    });
    return out;
  }
}

function sameOptions(left: MarkdownRenderOptions, right: MarkdownRenderOptions): boolean {
  return (
    left.openLink === right.openLink &&
    left.imageLabel === right.imageLabel &&
    left.alertTitle === right.alertTitle &&
    sameValues(left.classes as unknown as Record_, right.classes as unknown as Record_) &&
    sameValues(left.markers as unknown as Record_, right.markers as unknown as Record_) &&
    sameValues(left.codeBlock as Record_, right.codeBlock as Record_)
  );
}

/**
 * Markdown drawn as SyTUI elements. The block tree comes from the native parser; headings,
 * lists, quotes, tables and the rest are HTML-vocabulary elements whose Tailwind classes all come
 * from one class map (`classes`), and fenced code goes to `CodeBlock`. With `streaming`, text
 * appended to `source` parses only the trailing open block.
 */
export function Markdown(props: MarkdownProps): ReactElement {
  const context = useRenderContext();
  const markup = context.markup;
  if (markup === undefined) throw new MarkupUnavailableError();
  const clipboard = useOptionalClipboard();
  const stream = useRef<MarkdownStream | null>(null);
  const cache = useRef<ElementCache | null>(null);
  if (stream.current === null) stream.current = new MarkdownStream(markup);
  if (cache.current === null) cache.current = new ElementCache();
  const {
    source,
    streaming = MARKDOWN_DEFAULTS.streaming,
    copyAs = MARKDOWN_DEFAULTS.copyAs,
    copyable = MARKDOWN_DEFAULTS.copyable,
    imageLabel = MARKDOWN_DEFAULTS.imageLabel,
    alertTitle = MARKDOWN_DEFAULTS.alertTitle,
  } = props;
  const parsed = stream.current.update(source, streaming);
  const markers: MarkdownMarkers = { ...MARKDOWN_DEFAULTS.markers, ...props.markers };
  const classes: MarkdownClasses = { ...MARKDOWN_CLASSES, ...props.classes };
  // One stable callback reaches the latest handler, so a new inline handler keeps the cache.
  const latest = useRef(props.onOpenLink);
  latest.current = props.onOpenLink;
  const stable = useRef((uri: string): void => latest.current?.(uri));
  const press = props.onOpenLink === undefined ? undefined : stable.current;
  const elements = cache.current.render(parsed.blocks, {
    classes,
    markers,
    imageLabel,
    alertTitle,
    codeBlock: { ...MARKDOWN_DEFAULTS.codeBlock, ...props.codeBlock },
    openLink: press,
  });
  const copy = (): string => (copyAs === "source" ? source : renderedText(parsed.blocks, markers));
  const onKeyDown = (event: KeyboardEvent): void => {
    const copyKey = event.key.toLowerCase() === "c" && event.modifiers.includes("ctrl");
    if (!copyKey) {
      event.continuePropagation();
      return;
    }
    const text = copy();
    void clipboard?.write(text);
    props.onCopy?.(text);
  };
  return createElement(
    "div",
    {
      ...(props.id === undefined ? {} : { id: props.id }),
      ref: props.ref,
      className: props.className === undefined ? classes.root : `${classes.root} ${props.className}`,
      "data-markdown": "document",
      "data-copy-as": copyAs,
      ...(copyable ? { tabIndex: 0, onKeyDown } : {}),
    },
    ...elements,
  );
}
