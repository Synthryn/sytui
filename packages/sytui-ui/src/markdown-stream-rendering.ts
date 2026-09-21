import {
  MAX_CODE_BLOCK_LINES,
  MAX_MARKDOWN_BLOCKS,
  MARKDOWN_TRUNCATION_MARKER,
  parseMarkdown,
  type MarkdownBlock,
} from "./markdown-parser.ts";
import { materializeTextNode, type TextNode } from "./markdown-stream-text.ts";
import type { MarkdownStreamState } from "./markdown-stream-state.ts";
import { fenceLanguage } from "./markdown-stream-validation.ts";

export interface MarkdownStreamRenderInput {
  readonly blocks: readonly MarkdownBlock[];
  readonly blockCount: number;
  readonly pendingNode: TextNode | null;
  readonly pendingPreview: string;
  readonly pendingHasVisible: boolean;
  readonly activeCodeLanguage: string | null;
  readonly codeSourceNode: TextNode | null;
  readonly codeLineCount: number;
  readonly codeTruncated: boolean;
  readonly richBlockSyntax: boolean;
  readonly sourceNode: TextNode | null;
}

export function captureMarkdownStreamRenderInput(
  state: MarkdownStreamState,
): MarkdownStreamRenderInput {
  return {
    blocks: state.blocksValue,
    blockCount: state.blocksValue.length,
    pendingNode: state.pendingNode,
    pendingPreview: state.pendingPreviewValue,
    pendingHasVisible: state.pendingHasVisibleValue,
    activeCodeLanguage: state.activeCodeLanguage,
    codeSourceNode: state.codeSourceNode,
    codeLineCount: state.codeLineCountValue,
    codeTruncated: state.codeTruncatedValue,
    richBlockSyntax: state.richBlockSyntaxValue,
    sourceNode: state.sourceNode,
  };
}

export function renderMarkdownStreamBlocks(
  input: MarkdownStreamRenderInput,
  truncated: boolean,
): readonly MarkdownBlock[] {
  if (input.richBlockSyntax) {
    const parsed = parseMarkdown(materializeTextNode(input.sourceNode), truncated).blocks;
    return Object.freeze(
      parsed.map((block, index) => {
        const previous = input.blocks[index];
        return previous !== undefined && equivalentBlock(previous, block) ? previous : block;
      }),
    );
  }
  const pending = pendingBlocksFor(input);
  return withTruncationNotice(input.blocks.slice(0, input.blockCount).concat(pending), truncated);
}

function pendingBlocksFor(input: MarkdownStreamRenderInput): readonly MarkdownBlock[] {
  if (input.activeCodeLanguage !== null) {
    const pendingFence = input.pendingPreview.trimStart().startsWith("```");
    return [
      codeBlockFor(
        input.activeCodeLanguage,
        () => {
          let source = materializeTextNode(input.codeSourceNode);
          const pending = materializeTextNode(input.pendingNode);
          if (pending.length > 0 && !pendingFence && input.codeLineCount < MAX_CODE_BLOCK_LINES) {
            source = appendCodeLineText(source, pending);
          }
          return source;
        },
        input.codeTruncated,
      ),
    ];
  }
  if (!input.pendingHasVisible || input.blockCount >= MAX_MARKDOWN_BLOCKS) return [];
  const fence = fenceLanguage(input.pendingPreview);
  if (fence !== null) {
    return [
      Object.freeze({
        kind: "code" as const,
        ...(fence === "" ? {} : { language: fence }),
        source: "",
      }),
    ];
  }
  const heading = headingLevelFromPreview(input.pendingPreview);
  if (heading === null) return [lazyParagraphBlock(input.pendingNode)];
  return [lazyHeadingBlock(input.pendingNode, heading)];
}

function lazyParagraphBlock(pendingNode: TextNode | null): MarkdownBlock {
  let source: string | undefined;
  return Object.freeze({
    kind: "paragraph" as const,
    get source(): string {
      if (source === undefined) source = materializeTextNode(pendingNode);
      return source;
    },
  });
}

function lazyHeadingBlock(pendingNode: TextNode | null, level: number): MarkdownBlock {
  let source: string | undefined;
  return Object.freeze({
    kind: "heading" as const,
    level,
    get source(): string {
      if (source === undefined) {
        source = materializeTextNode(pendingNode).slice(level).trim();
      }
      return source;
    },
  });
}

function headingLevelFromPreview(preview: string): number | null {
  let level = 0;
  while (level < preview.length && level < 6 && preview[level] === "#") level += 1;
  return level > 0 && preview[level] === " " ? level : null;
}

function appendCodeLineText(source: string, line: string): string {
  return source.length === 0 ? line : `${source}\n${line}`;
}

function equivalentBlock(left: MarkdownBlock, right: MarkdownBlock): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "code" && right.kind === "code") {
    return (
      left.language === right.language &&
      left.source === right.source &&
      left.truncated === right.truncated
    );
  }
  if (left.kind === "heading" && right.kind === "heading") {
    return left.level === right.level && left.source === right.source;
  }
  if (
    (left.kind === "paragraph" || left.kind === "quote" || left.kind === "notice") &&
    (right.kind === "paragraph" || right.kind === "quote" || right.kind === "notice")
  ) {
    return left.source === right.source;
  }
  if (left.kind === "thematic" && right.kind === "thematic") return true;
  if (left.kind === "list" && right.kind === "list") {
    return (
      left.ordered === right.ordered &&
      left.items.length === right.items.length &&
      left.items.every(
        (item, index) =>
          item.source === right.items[index]?.source &&
          item.checked === right.items[index]?.checked,
      )
    );
  }
  if (left.kind === "table" && right.kind === "table") {
    return (
      left.columns.length === right.columns.length &&
      left.columns.every((column, index) => column === right.columns[index]) &&
      left.rows.length === right.rows.length &&
      left.rows.every(
        (row, index) =>
          row.cells.length === right.rows[index]?.cells.length &&
          row.cells.every((cell, cellIndex) => cell === right.rows[index]?.cells[cellIndex]),
      )
    );
  }
  return false;
}

export function codeBlockFor(
  activeCodeLanguage: string | null,
  source: string | (() => string),
  truncated = false,
): MarkdownBlock {
  let materialized: string | undefined;
  return Object.freeze({
    kind: "code" as const,
    ...(activeCodeLanguage === "" || activeCodeLanguage === null
      ? {}
      : { language: activeCodeLanguage }),
    ...(truncated ? { truncated: true } : {}),
    get source(): string {
      if (typeof source === "string") return source;
      if (materialized === undefined) materialized = source();
      return materialized;
    },
  });
}

export function withTruncationNotice(
  blocks: readonly MarkdownBlock[],
  truncated: boolean,
): readonly MarkdownBlock[] {
  if (!truncated) return Object.freeze([...blocks]);
  const last = blocks.at(-1);
  if (last?.kind === "code" && last.truncated === true) return Object.freeze([...blocks]);
  const notice: MarkdownBlock = Object.freeze({
    kind: "notice",
    source: MARKDOWN_TRUNCATION_MARKER,
  });
  return Object.freeze([...blocks.slice(0, Math.max(0, MAX_MARKDOWN_BLOCKS - 1)), notice]);
}
