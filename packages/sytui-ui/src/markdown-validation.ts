import type { InlineToken } from "./markdown-inline.ts";
import { MAX_MARKDOWN_LABEL_LENGTH, MAX_MARKDOWN_SOURCE_LENGTH } from "./markdown-stream.ts";
import {
  joinedMarkdownChunks,
  type BoundedSource,
  type JoinedChunkCache,
} from "./markdown-model.ts";

export function boundedSource(source: string): BoundedSource {
  const value = boundedText(source);
  return {
    truncated: value.length < source.length,
    truncatedCharacters: Math.max(0, source.length - value.length),
    value,
  };
}

export function joinChunks(chunks: readonly string[] | undefined): BoundedSource {
  if (chunks === undefined || chunks.length === 0) {
    return { truncated: false, truncatedCharacters: 0, value: "" };
  }
  const cached = joinedMarkdownChunks.get(chunks);
  if (cached !== undefined && canReuseJoinedChunks(chunks, cached)) {
    if (chunks.length === cached.length) return cached;
    return appendJoinedChunks(chunks, cached);
  }
  return joinChunksFromStart(chunks);
}

function joinChunksFromStart(chunks: readonly string[]): BoundedSource {
  const retained: string[] = [];
  let length = 0;
  let truncatedCharacters = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    if (accepted.length > 0) retained.push(accepted);
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value: retained.join(""),
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

function canReuseJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  if (chunks.length < cached.length) return false;
  // A caller that preserves the array identity opts into the documented
  // append-only stream contract. The retained source is bounded, but the
  // caller-owned chunk list can contain an unbounded discarded tail; do not
  // retain a second copy of that list just to validate a later revision.
  if (chunks !== cached.source) return false;
  if (chunks.length > cached.length) return true;
  return joinedChunksMatch(chunks, cached);
}

function joinedChunksMatch(chunks: readonly string[], cached: JoinedChunkCache): boolean {
  let sourceOffset = 0;
  let totalLength = 0;
  for (const chunk of chunks) {
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    totalLength += chunk.length;
    if (sourceOffset >= cached.value.length) continue;
    const available = Math.min(chunk.length, cached.value.length - sourceOffset);
    if (chunk.slice(0, available) !== cached.value.slice(sourceOffset, sourceOffset + available)) {
      return false;
    }
    sourceOffset += available;
  }
  return (
    sourceOffset === cached.value.length &&
    totalLength === cached.value.length + cached.truncatedCharacters
  );
}

function appendJoinedChunks(chunks: readonly string[], cached: JoinedChunkCache): BoundedSource {
  let value = cached.value;
  let length = value.length;
  let truncatedCharacters = cached.truncatedCharacters;
  for (let index = cached.length; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (typeof chunk !== "string") throw new TypeError("markdown chunk must be a string");
    if (length >= MAX_MARKDOWN_SOURCE_LENGTH) {
      truncatedCharacters += chunk.length;
      continue;
    }
    const accepted = chunk.slice(0, MAX_MARKDOWN_SOURCE_LENGTH - length);
    value += accepted;
    length += accepted.length;
    truncatedCharacters += chunk.length - accepted.length;
  }
  const result = {
    truncated: truncatedCharacters > 0,
    truncatedCharacters,
    value,
  };
  joinedMarkdownChunks.set(chunks, {
    ...result,
    length: chunks.length,
    source: chunks,
  });
  return result;
}

export function boundedText(value: string, maximum = MAX_MARKDOWN_SOURCE_LENGTH): string {
  if (value.length <= maximum) return value;
  const result = value.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

export function boundedLabel(value: string): string {
  const bounded = boundedText(value.trim(), MAX_MARKDOWN_LABEL_LENGTH);
  return bounded.length === 0 ? "markdown" : bounded;
}

export function boundedSemanticValue(value: string): string {
  return boundedText(value, 65_536);
}

export function linkActionId(
  token: Extract<InlineToken, { readonly kind: "link" }>,
  blockIndex: number,
  index: number,
): bigint {
  let hash = 14_695_981_039_346_656_037n;
  const source = `${String(blockIndex)}\u0000${String(index)}\u0000${token.text}\u0000${token.href}`;
  for (let offset = 0; offset < source.length; offset += 1) {
    hash ^= BigInt(source.charCodeAt(offset));
    hash = (hash * 1_099_511_628_211n) & 18_446_744_073_709_551_615n;
  }
  return hash === 0n || hash === 1n ? 2n : hash;
}
