import { createElement, useEffect, useState, type ReactElement, type Ref } from "react";
import { useOptionalClipboard, useRenderContext, type DirectHandle } from "../../react/index.ts";
import { MarkupUnavailableError, type MarkdownNode } from "../../jsx/index.ts";
import type { DirectKeyEvent } from "../../direct-events.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import type { CodeBlockProps } from "../code-block/index.ts";
import {
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
  type MarkdownClasses,
  type MarkdownDefaults,
  type MarkdownMarkers,
} from "./markdown-defaults.ts";
import {
  OpenLinkContext,
  renderBlock,
  renderedText,
  type MarkdownRenderOptions,
} from "./markdown-render.ts";
import { MarkdownStream } from "./markdown-stream.ts";

/** A window of top-level blocks. */
export interface MarkdownRange {
  /** Zero-based first block drawn. */
  readonly first: number;
  /** Blocks drawn. */
  readonly count: number;
}

export interface MarkdownProps {
  id?: string;
  /** The Markdown text: CommonMark plus GFM tables, task lists, strikethrough and autolinks. */
  source: string;
  /** The source may still grow; only its trailing open block is parsed again. Default `MARKDOWN_DEFAULTS.streaming`. */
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

/** Whether two option values are equal, so an inline literal does not drop the render cache. */
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([key, value]) => same(value, Reflect.get(right, key)))
  );
}

/** Blocks as elements, kept while the options stay the same so a closed block renders once. */
class ElementCache {
  #options: MarkdownRenderOptions | null = null;
  #elements = new WeakMap<MarkdownNode, ReactElement>();

  render(
    nodes: readonly MarkdownNode[],
    first: number,
    options: MarkdownRenderOptions,
  ): ReactElement[] {
    if (this.#options === null || !same(this.#options, options)) {
      this.#options = options;
      this.#elements = new WeakMap();
    }
    const used = this.#options;
    return nodes.map((node, index) => {
      let element = this.#elements.get(node);
      if (element === undefined) {
        element = renderBlock(node, first + index, used);
        this.#elements.set(node, element);
      }
      return element;
    });
  }
}

/**
 * Markdown drawn as SyTUI elements. The block tree comes from the native parser; headings,
 * lists, quotes, tables and the rest are HTML-vocabulary elements whose Tailwind classes all come
 * from one class map (`classes`), and fenced code goes to `CodeBlock`. With `streaming`, text
 * appended to `source` parses only the trailing open block.
 */
export function Markdown(props: MarkdownProps): ReactElement {
  const [merged, ref] = useContextProps(props, MarkdownContext);
  const markup = useRenderContext().markup;
  if (markup === undefined) throw new MarkupUnavailableError();
  const clipboard = useOptionalClipboard();
  const [stream] = useState(() => new MarkdownStream(markup));
  const [cache] = useState(() => new ElementCache());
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
  const parsed = stream.update(source, streaming);
  const blockCount = parsed.blocks.length;
  useEffect(() => {
    onBlockCount?.(blockCount);
  }, [onBlockCount, blockCount]);
  const markers: MarkdownMarkers = { ...MARKDOWN_DEFAULTS.markers, ...merged.markers };
  const classes: MarkdownClasses = { ...MARKDOWN_CLASSES, ...merged.classes };
  const shown = range === undefined ? 0 : Math.max(0, range.first);
  const drawn =
    range === undefined
      ? parsed.blocks
      : parsed.blocks.slice(shown, shown + Math.max(0, range.count));
  const elements = cache.render(drawn, shown, {
    classes,
    markers,
    imageLabel,
    alertTitle,
    codeBlock: { ...MARKDOWN_DEFAULTS.codeBlock, ...merged.codeBlock },
  });
  const onKeyDown = (event: DirectKeyEvent): void => {
    if (!pressed(event, copyKey)) return;
    const text = copyAs === "source" ? source : renderedText(parsed.blocks, markers);
    void clipboard?.write(text);
    onCopy?.(text);
  };
  return createElement(
    "div",
    {
      ...(merged.id === undefined ? {} : { id: merged.id }),
      ref,
      className:
        merged.className === undefined ? classes.root : `${classes.root} ${merged.className}`,
      "data-markdown": "document",
      "data-copy-as": copyAs,
      ...(copyable ? { tabIndex: 0, onKeyDown } : {}),
    },
    createElement(OpenLinkContext.Provider, { value: onOpenLink }, ...elements),
  );
}
