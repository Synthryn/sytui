import {
  createViewportElement,
  jsx,
  Text as NativeText,
  View as NativeView,
  type UIElement,
} from "@sytui/jsx";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { applyPartStyle } from "./component-utils.ts";
import { CodeBlock as CanonicalCodeBlock, type CodeHighlighter } from "./code-block.ts";
import { Text } from "./controls.ts";
import { RichText, type RichTextRun } from "./rich-text.ts";
import { renderWrappedRichTextBlocks, requireTextWrap } from "./rich-text-blocks.ts";
import { Table } from "./table.ts";
import { markdownCodeLineStart } from "./markdown-parser.ts";
import { parseInline, plainInlineText, type InlineToken } from "./markdown-inline.ts";
import {
  DEFAULT_MARKDOWN_CODE_BLOCK_INDENT,
  markdownCodePartStyles,
  markdownListPartStyles,
  markdownPart,
  markdownParts,
  markdownQuotePartStyles,
  markdownRenderOptions,
  richTextSlot,
  type MarkdownRenderOptions,
} from "./markdown-theme.ts";
import type { MarkdownBlock } from "./markdown-stream.ts";
import {
  renderedMarkdownBlocks,
  renderedMarkdownCodeBlocks,
  type ResolvedMarkdownInput,
} from "./markdown-model.ts";
import { linkActionId } from "./markdown-validation.ts";
import {
  renderMarkdownSurface,
  responsiveRichTextBlocks,
  withElementKey,
} from "./markdown-layout.ts";

export function renderMarkdown(resolved: ResolvedMarkdownInput): UIElement {
  const renderOptions = markdownRenderOptions(resolved);
  const content =
    resolved.blocks.length === 0
      ? [Text({ text: resolved.boundedEmptyLabel, tone: "muted" })]
      : resolved.blocks.map((block, index) => renderCachedBlock(block, index, renderOptions));
  return renderMarkdownSurface(resolved, content);
}

export function renderCachedBlock(
  block: MarkdownBlock,
  index: number,
  options: MarkdownRenderOptions,
): UIElement {
  const cacheable =
    options.rowWindow === undefined &&
    options.textWrap === undefined &&
    options.theme === undefined &&
    options.partStyles === undefined &&
    options.codeBlockIndent === DEFAULT_MARKDOWN_CODE_BLOCK_INDENT;
  if (!cacheable) return renderBlock(block, index, options);
  if (block.kind === "code" && options.highlighter !== undefined) {
    const cachedByHighlighter = renderedMarkdownCodeBlocks.get(block);
    const cached = cachedByHighlighter?.get(options.highlighter);
    if (cached !== undefined) return cached;
    const rendered = renderBlock(block, index, options);
    if (cachedByHighlighter === undefined) {
      const entries = new WeakMap<CodeHighlighter, UIElement>();
      entries.set(options.highlighter, rendered);
      renderedMarkdownCodeBlocks.set(block, entries);
    } else {
      cachedByHighlighter.set(options.highlighter, rendered);
    }
    return rendered;
  }
  const cached = renderedMarkdownBlocks.get(block);
  if (cached !== undefined) return cached;
  const rendered = renderBlock(block, index, options);
  renderedMarkdownBlocks.set(block, rendered);
  return rendered;
}

function renderBlock(
  block: MarkdownBlock,
  index: number,
  options: MarkdownRenderOptions,
): UIElement {
  const key = `markdown-block:${String(index)}:${block.kind}`;
  if (block.kind === "code") {
    const codePartStyles = markdownCodePartStyles(options);
    return jsx(
      CanonicalCodeBlock,
      {
        code: block.source,
        language: block.language,
        linePrefix: options.codeBlockIndent,
        lineNumberStart: markdownCodeLineStart(block) + 1,
        truncated: block.truncated,
        ...(options.highlighter === undefined ? {} : { highlighter: options.highlighter }),
        ...(codePartStyles === undefined ? {} : { partStyles: codePartStyles }),
      },
      key,
    );
  }
  if (block.kind === "notice") {
    return jsx(
      Text,
      {
        text: block.source,
        tone: "muted",
        semantics: {
          role: "status",
          name: "markdown truncation",
          value: block.source,
          live: "polite",
        },
      },
      key,
    );
  }
  if (block.kind === "table") {
    return jsx(
      Table,
      {
        id: `markdown-table-${String(index)}`,
        label: "markdown table",
        columns: block.columns.map((label, columnIndex) => ({
          id: `markdown-column-${String(columnIndex)}`,
          label,
        })),
        rows: block.rows.map((row, rowIndex) => ({
          id: `markdown-row-${String(rowIndex)}`,
          cells: row.cells,
        })),
      },
      key,
    );
  }
  if (block.kind === "list") {
    return renderList(block, key, index, options);
  }
  if (block.kind === "quote") {
    const tokens = parseInline(block.source);
    return responsiveRichTextBlocks(
      [{ kind: "quote", runs: richTextRuns(tokens, index, options) }],
      key,
      "quote",
      markdownQuotePartStyles(options),
      options.textWrap,
    );
  }
  if (block.kind === "thematic") {
    return applyPartStyle(
      jsx(
        NativeText,
        {
          text: "---",
          style: { paint: { foreground: "muted" } },
          semantics: { role: "separator", name: "separator", value: "---" },
        },
        key,
      ),
      markdownPart(options, "hr"),
    );
  }
  const tokens = parseInline(block.source);
  if (block.kind === "heading") {
    return applyPartStyle(
      jsx(
        NativeView,
        {
          children: [responsiveInline(tokens, index, `${key}:inline`, options)],
          // Headings stand out from body text: the heading colour for the top levels, bold for all.
          className: block.level <= 2 ? "fg-heading bold" : "bold",
          style: mergeLayout(undefined, {
            direction: "row",
            width: fraction(1),
            overflow: "clip",
          }),
          semantics: {
            role: "heading",
            name: plainInlineText(tokens),
            value: `level ${String(block.level)}`,
          },
        },
        key,
      ),
      markdownPart(options, "heading"),
    );
  }
  return responsiveInline(tokens, index, key, options);
}

function renderList(
  block: Extract<MarkdownBlock, { readonly kind: "list" }>,
  key: string,
  blockIndex: number,
  options: MarkdownRenderOptions,
): UIElement {
  return responsiveRichTextBlocks(
    [
      {
        kind: "list",
        ordered: block.ordered,
        ...(block.start === undefined ? {} : { start: block.start }),
        items: block.items.map((item, itemIndex) => ({
          runs: richTextRuns(parseInline(item.source), blockIndex * 4_096 + itemIndex, options),
          ...(item.checked === undefined ? {} : { checked: item.checked }),
        })),
      },
    ],
    key,
    undefined,
    markdownListPartStyles(options),
    options.textWrap,
  );
}

function renderInline(
  tokens: readonly InlineToken[],
  blockIndex: number,
  key?: string,
  options?: MarkdownRenderOptions,
): UIElement {
  return jsx(RichText, { runs: richTextRuns(tokens, blockIndex, options), selectable: true }, key);
}

/**
 * Keep the authoring fallback as the compact inline surface, but resolve the
 * live terminal width through RichTextBlocks so long Markdown paragraphs and
 * headings wrap instead of being clipped by their row container.
 */
function responsiveInline(
  tokens: readonly InlineToken[],
  blockIndex: number,
  key: string,
  options?: MarkdownRenderOptions,
): UIElement {
  const runs = richTextRuns(tokens, blockIndex, options);
  const paragraph = options === undefined ? undefined : markdownPart(options, "paragraph");
  const fallback = applyPartStyle(renderInline(tokens, blockIndex, key, options), paragraph);
  const partStyles = paragraph === undefined ? undefined : { paragraph };
  return createViewportElement(
    (context) =>
      withElementKey(
        renderWrappedRichTextBlocks(
          {
            blocks: [{ kind: "paragraph", runs }],
            columns: context.viewport.columns,
            gap: 0,
            ...(partStyles === undefined ? {} : { partStyles }),
          },
          {
            textWrap: options?.textWrap ?? requireTextWrap(context),
            ...(options?.rowWindow === undefined ? {} : { rowWindow: options.rowWindow }),
          },
        ),
        key,
      ),
    undefined,
    key,
    fallback,
  );
}

function richTextRuns(
  tokens: readonly InlineToken[],
  blockIndex: number,
  options?: MarkdownRenderOptions,
): readonly RichTextRun[] {
  const runs: RichTextRun[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.kind === "link") {
      runs.push({
        text: token.text,
        kind: "link",
        href: token.href,
        ...richTextSlot(markdownParts(options, ["link", "underline"])),
        linkCommandId: "markdown.open-link",
        linkActionId: linkActionId(token, blockIndex, index),
      });
      const linkUrl = markdownPart(options, "linkUrl");
      if (linkUrl !== undefined) {
        runs.push({ text: ` (${token.href})`, ...richTextSlot(linkUrl) });
      }
      continue;
    }
    if (token.kind === "emphasis") {
      runs.push({
        text: token.text,
        kind: "emphasis",
        strong: token.strong,
        ...richTextSlot(markdownPart(options, token.strong ? "bold" : "italic")),
      });
      continue;
    }
    if (token.kind === "code") {
      runs.push({
        text: token.text,
        kind: "code",
        ...richTextSlot(markdownParts(options, ["code"])),
      });
      continue;
    }
    if (token.kind === "strike") {
      runs.push({
        text: token.text,
        style: { paint: { emphasis: ["dim"] } },
        ...richTextSlot(markdownParts(options, ["strike"])),
      });
      continue;
    }
    runs.push({ text: token.text });
  }
  return runs;
}
