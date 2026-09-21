import { MAX_MARKDOWN_LABEL_LENGTH, MAX_MARKDOWN_SOURCE_LENGTH } from "./markdown-parser.ts";
import { appendTextNode, materializeTextNode } from "./markdown-stream-text.ts";
import { type MarkdownStreamCursor, type MarkdownStreamState } from "./markdown-stream-state.ts";

/** Materialize the retained source once, keeping later snapshot reads cheap. */
export function sourceText(state: MarkdownStreamState): string {
  if (state.sourceTextValue === undefined) {
    state.sourceTextValue = materializeTextNode(state.sourceNode);
  }
  return state.sourceTextValue;
}

export function pendingText(state: MarkdownStreamState): string {
  return materializeTextNode(state.pendingNode);
}

export function appendPending(state: MarkdownStreamState, value: string): void {
  if (value.length === 0) return;
  state.pendingNode = appendTextNode(state.pendingNode, value);
  state.pendingLengthValue += value.length;
  state.pendingHasVisibleValue ||= value.trim().length > 0;
  const previewLimit = MAX_MARKDOWN_LABEL_LENGTH + 16;
  if (state.pendingPreviewValue.length < previewLimit) {
    state.pendingPreviewValue += value.slice(0, previewLimit - state.pendingPreviewValue.length);
  }
}

export function clearPending(state: MarkdownStreamState): void {
  state.pendingNode = null;
  state.pendingLengthValue = 0;
  state.pendingPreviewValue = "";
  state.pendingHasVisibleValue = false;
}

export function appendCodeLine(state: MarkdownStreamState, line: string): void {
  state.codeSourceNode = appendTextNode(
    state.codeSourceNode,
    state.codeLineCountValue === 0 ? line : `\n${line}`,
  );
  state.codeLineCountValue += 1;
}

export function clearCodeSource(state: MarkdownStreamState): void {
  state.codeSourceNode = null;
  state.codeLineCountValue = 0;
}

export function clearChunkInput(state: MarkdownStreamState): void {
  state.chunkCursors = new WeakMap<readonly string[], MarkdownStreamCursor>();
  state.lastChunkCursor = undefined;
}

export function rememberChunkCursor(
  state: MarkdownStreamState,
  chunks: readonly string[],
  index: number,
  offset: number,
): void {
  const cursor: MarkdownStreamCursor = {
    index,
    offset,
    revision: state.revisionValue,
  };
  state.chunkCursors.set(chunks, cursor);
  state.lastChunkCursor = cursor;
}

export function rememberSourceInput(state: MarkdownStreamState, source: string): void {
  state.sourceInputValue = source.slice(0, MAX_MARKDOWN_SOURCE_LENGTH);
  state.sourceInputOverflowValue = source.length > MAX_MARKDOWN_SOURCE_LENGTH;
}

export function appendSourceText(state: MarkdownStreamState, value: string): void {
  state.sourceNode = appendTextNode(state.sourceNode, value);
  state.sourceTextValue = undefined;
  state.sourceLengthValue += value.length;
  state.parsedCharactersValue += value.length;
  state.parsedChunksValue += 1;
}
