import { MAX_MARKDOWN_SOURCE_LENGTH } from "./markdown-parser.ts";
import { textNodeParts, type TextNode } from "./markdown-stream-text.ts";
import {
  type MarkdownStreamOverflowWitness,
  type MarkdownStreamState,
} from "./markdown-stream-state.ts";
import { assertMarkdownChunk } from "./markdown-stream-validation.ts";

/** Bound authentication work even when callers provide pathological chunk lists. */
export const MAX_CHUNK_CURSOR_WORK = MAX_MARKDOWN_SOURCE_LENGTH;

export interface ChunkBoundary {
  readonly index: number;
  readonly offset: number;
}

export type ChunkBoundaryResult =
  | { readonly kind: "match"; readonly boundary: ChunkBoundary }
  | { readonly kind: "mismatch" }
  | { readonly kind: "overflow" };

export interface ChunkAppendCallbacks {
  readonly append: (chunk: string) => void;
  readonly markOverflow: () => void;
  readonly rememberOverflowWitness: (prefix: string[] | undefined) => void;
}

export function findChunkBoundary(
  sourceNode: TextNode | null,
  sourceLength: number,
  chunks: readonly string[],
): ChunkBoundaryResult {
  if (sourceLength === 0) return { kind: "match", boundary: { index: 0, offset: 0 } };
  const sourceParts = textNodeParts(sourceNode);
  let sourcePartIndex = 0;
  let sourcePartOffset = 0;
  let sourceOffset = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    if (index >= MAX_CHUNK_CURSOR_WORK) return { kind: "overflow" };
    const chunk = chunks[index];
    assertMarkdownChunk(chunk);
    let chunkOffset = 0;
    while (chunkOffset < chunk.length && sourceOffset < sourceLength) {
      const sourcePart = sourceParts[sourcePartIndex];
      if (sourcePart === undefined) return { kind: "mismatch" };
      const available = Math.min(chunk.length - chunkOffset, sourcePart.length - sourcePartOffset);
      if (
        sourcePart.slice(sourcePartOffset, sourcePartOffset + available) !==
        chunk.slice(chunkOffset, chunkOffset + available)
      ) {
        return { kind: "mismatch" };
      }
      sourceOffset += available;
      chunkOffset += available;
      sourcePartOffset += available;
      if (sourcePartOffset === sourcePart.length) {
        sourcePartIndex += 1;
        sourcePartOffset = 0;
      }
    }
    if (sourceOffset === sourceLength) {
      if (chunkOffset < chunk.length) {
        return { kind: "match", boundary: { index, offset: chunkOffset } };
      }
      return { kind: "match", boundary: { index: index + 1, offset: 0 } };
    }
  }
  return sourceOffset === sourceLength
    ? { kind: "match", boundary: { index: chunks.length, offset: 0 } }
    : { kind: "mismatch" };
}

export function appendChunks(
  chunks: readonly string[],
  startIndex: number,
  startOffset: number,
  callbacks: ChunkAppendCallbacks,
): ChunkBoundary {
  const overflowPrefix =
    chunks.length > MAX_CHUNK_CURSOR_WORK
      ? Array.from<string>({ length: MAX_CHUNK_CURSOR_WORK })
      : undefined;
  let index = startIndex;
  let offset = startOffset;
  for (; index < chunks.length; index += 1) {
    if (index >= MAX_CHUNK_CURSOR_WORK) {
      callbacks.markOverflow();
      callbacks.rememberOverflowWitness(overflowPrefix);
      return { index, offset };
    }
    const chunk = chunks[index];
    assertMarkdownChunk(chunk);
    if (overflowPrefix !== undefined) overflowPrefix[index] = chunk;
    callbacks.append(offset === 0 ? chunk : chunk.slice(offset));
    offset = 0;
  }
  return { index, offset };
}

export function markChunkInputOverflow(state: MarkdownStreamState): void {
  if (state.chunkInputOverflowValue) return;
  state.chunkInputOverflowValue = true;
  state.revisionValue += 1;
  state.snapshotValue = undefined;
}

export function rememberChunkOverflowWitness(
  state: MarkdownStreamState,
  chunks: readonly string[],
  prefix: string[] | undefined,
): void {
  const values = prefix ?? Array.from<string>({ length: MAX_CHUNK_CURSOR_WORK });
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] !== undefined) continue;
    const chunk = chunks[index];
    assertMarkdownChunk(chunk);
    values[index] = chunk;
  }
  state.chunkOverflowWitnessValue = {
    prefix: Object.freeze([...values]),
    revision: state.revisionValue,
  } satisfies MarkdownStreamOverflowWitness;
}

export function matchesChunkOverflowWitness(
  chunks: readonly string[],
  witness: MarkdownStreamOverflowWitness,
): boolean {
  if (chunks.length <= MAX_CHUNK_CURSOR_WORK) return false;
  for (let index = 0; index < witness.prefix.length; index += 1) {
    const chunk = chunks[index];
    if (typeof chunk !== "string" || chunk !== witness.prefix[index]) return false;
  }
  return true;
}
