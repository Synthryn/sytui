import {
  MAX_MARKDOWN_LABEL_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
  type MarkdownBlock,
  type MarkdownController,
  type MarkdownControllerSnapshot,
} from "./markdown-stream.ts";
import { parseMarkdown } from "./markdown-parser.ts";
import type { MarkdownProps, ResolvedMarkdownInput } from "./markdown-model.ts";
import {
  boundedLabel,
  boundedSemanticValue,
  boundedSource,
  boundedText,
  joinChunks,
} from "./markdown-validation.ts";
import { boundedCodeBlockIndent } from "./markdown-theme.ts";

export function resolveMarkdownInput(props: MarkdownProps): ResolvedMarkdownInput {
  const {
    children,
    source,
    chunks,
    controller,
    label: sourceLabel,
    emptyLabel = "no content",
    streaming = false,
    highlighter,
    theme,
    partStyles,
    codeBlockIndent,
    ...rest
  } = props;
  const label = boundedLabel(sourceLabel ?? "markdown");
  const boundedEmptyLabel = boundedText(emptyLabel);
  const snapshot =
    controller === undefined ? undefined : updateController(controller, source, chunks);
  const input =
    snapshot === undefined
      ? source === undefined
        ? joinChunks(chunks)
        : boundedSource(source)
      : undefined;
  const text = snapshot === undefined ? input?.value : undefined;
  const blocks = snapshot?.blocks ?? parseBlocks(text ?? "", input?.truncated ?? false);
  return {
    children,
    highlighter,
    theme,
    partStyles,
    codeBlockIndent: boundedCodeBlockIndent(codeBlockIndent ?? theme?.codeBlockIndent),
    label,
    boundedEmptyLabel,
    streaming,
    rest,
    snapshot,
    input,
    text,
    blocks,
  };
}

function updateController(
  controller: MarkdownController,
  source: string | undefined,
  chunks: readonly string[] | undefined,
): MarkdownControllerSnapshot {
  if (source !== undefined) return controller.setSource(source);
  if (chunks !== undefined) return controller.setChunks(chunks);
  return controller.snapshot;
}

function parseBlocks(source: string, sourceTruncated = false): readonly MarkdownBlock[] {
  return parseMarkdown(source, sourceTruncated).blocks;
}

export function markdownSemanticValue(
  blocks: readonly MarkdownBlock[],
  snapshot: MarkdownControllerSnapshot | undefined,
  input: { readonly truncated: boolean } | undefined,
  text: string | undefined,
  emptyLabel: string,
): string {
  if (blocks.length === 0) return emptyLabel;
  if (snapshot !== undefined) return semanticValueForSnapshot(snapshot);
  if (input?.truncated) return MARKDOWN_TRUNCATION_MARKER;
  return boundedSemanticValue(text ?? "");
}

function semanticValueForSnapshot(snapshot: MarkdownControllerSnapshot): string {
  if (snapshot.truncated) return MARKDOWN_TRUNCATION_MARKER;
  if (snapshot.metrics.parsedCharacters <= MAX_MARKDOWN_LABEL_LENGTH) {
    return boundedSemanticValue(snapshot.source);
  }
  // Long retained streams use a bounded block summary instead of flattening the source chain.
  const first = snapshot.blocks[0];
  if (first === undefined) return "";
  if (!snapshot.complete && snapshot.blocks.length === 1) return "";
  if (first.kind === "code") return boundedSemanticValue(first.language ?? "code");
  if (first.kind === "thematic") return "---";
  if (first.kind === "table") {
    return boundedSemanticValue(
      [first.columns.join(" | "), ...first.rows.map((row) => row.cells.join(" | "))].join("\n"),
    );
  }
  if (first.kind === "list") {
    return boundedSemanticValue(
      first.items
        .map((item, index) => `${first.ordered ? `${String(index + 1)}. ` : "- "}${item.source}`)
        .join("\n"),
    );
  }
  return boundedSemanticValue(first.source);
}
