import type { ProcessSessionOutputChunk } from "@sytui/controllers";

import { boundedText } from "./catalogue-phase2-shared.ts";
import type { LogViewerController } from "./log-viewer-model.ts";
import type { LogViewerEntry } from "./log-viewer.ts";
import type { ProcessViewOutput } from "./process-view-model.ts";

export { boundedText } from "./catalogue-phase2-shared.ts";

export const MAX_PROCESS_VIEW_LABEL_LENGTH = 4_096;
export const MAX_PROCESS_VIEW_STATUS_LENGTH = 4_096;
export const MAX_PROCESS_VIEW_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_PROCESS_VIEW_OUTPUT_CHUNKS = 8_192;
export const PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER = "process: older output omitted";

export interface NormalizedProcessOutput {
  readonly entries: readonly LogViewerEntry[];
  readonly omitted: boolean;
}

export function resolveOutputEntries(options: {
  readonly entries: readonly LogViewerEntry[] | undefined;
  readonly lines: readonly string[] | undefined;
  readonly output: readonly ProcessViewOutput[] | undefined;
  readonly outputChunks: readonly ProcessSessionOutputChunk[] | undefined;
}): NormalizedProcessOutput | undefined {
  if (options.entries !== undefined) return { entries: options.entries, omitted: false };
  if (options.output !== undefined) return normalizeOutput(options.output);
  if (options.outputChunks !== undefined) {
    const start = retainedOutputStart(options.outputChunks.length);
    const items = options.outputChunks
      .slice(start)
      .map((chunk, index) => ({ chunk, index: start + index }));
    return normalizeOutputItems(items, start > 0);
  }
  return undefined;
}

export function outputCountFor(
  entries: readonly LogViewerEntry[] | undefined,
  lines: readonly string[] | undefined,
  controller: LogViewerController | undefined,
): number {
  return controller?.snapshot.entries.length ?? entries?.length ?? lines?.length ?? 0;
}

export function normalizeOutput(output: readonly ProcessViewOutput[]): NormalizedProcessOutput {
  const start = retainedOutputStart(output.length);
  const items: ProcessOutputItem[] = [];
  for (let index = start; index < output.length; index += 1) {
    const value = output[index];
    if (typeof value === "string") {
      items.push({
        index,
        entry: { id: `process-output-${String(index)}`, message: value, level: "info" },
      });
    } else if (isOutputChunk(value)) {
      items.push({ chunk: value, index });
    } else if (value !== undefined) {
      items.push({ entry: value, index });
    }
  }
  return normalizeOutputItems(items, start > 0);
}

interface ProcessOutputItem {
  readonly chunk?: ProcessSessionOutputChunk;
  readonly entry?: LogViewerEntry;
  readonly index: number;
}

interface RetainedProcessOutputItem {
  readonly bytes?: Uint8Array;
  readonly item: ProcessOutputItem;
  omittedPrefix?: boolean;
}

function normalizeOutputItems(
  items: readonly ProcessOutputItem[],
  omittedPrefix: boolean,
): NormalizedProcessOutput {
  const retained: RetainedProcessOutputItem[] = [];
  const omittedStreams = new Set<string>();
  let bytes = 0;
  let omitted = omittedPrefix;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) {
      omitted = true;
      continue;
    }
    const chunk = item.chunk;
    if (chunk === undefined) {
      if (retained.length >= MAX_PROCESS_VIEW_OUTPUT_CHUNKS) {
        omitted = true;
        continue;
      }
      retained.push({ item });
      continue;
    }
    if (!isOutputChunk(chunk)) {
      omitted = true;
      continue;
    }
    const available = chunk.bytes.byteLength;
    if (available === 0) continue;
    if (
      retained.length >= MAX_PROCESS_VIEW_OUTPUT_CHUNKS ||
      bytes >= MAX_PROCESS_VIEW_OUTPUT_BYTES
    ) {
      omittedStreams.add(`${chunk.generation.toString(10)}:${chunk.stream}`);
      omitted = true;
      continue;
    }
    const remaining = MAX_PROCESS_VIEW_OUTPUT_BYTES - bytes;
    const bounded =
      available > remaining ? utf8Suffix(chunk.bytes, available - remaining) : chunk.bytes;
    if (bounded.byteLength < available) omitted = true;
    const retainedItem: RetainedProcessOutputItem = {
      bytes: bounded,
      item,
      omittedPrefix: available > remaining,
    };
    retained.push(retainedItem);
    bytes += bounded.byteLength;
  }
  retained.reverse();
  const entries: LogViewerEntry[] = [];
  const sourceIndices: number[] = [];
  const decoders = new Map<string, TextDecoder>();
  const lastChunkByStream = new Map<string, readonly [ProcessSessionOutputChunk, number]>();
  const discardingStreams = new Set<string>();
  for (const item of retained) {
    const entry = item.item.entry;
    if (entry !== undefined) {
      entries.push(entry);
      sourceIndices.push(item.item.index);
      continue;
    }
    const chunk = item.item.chunk;
    if (chunk === undefined || item.bytes === undefined) continue;
    const streamKey = `${chunk.generation.toString(10)}:${chunk.stream}`;
    markOmittedStream(omittedStreams, streamKey, omittedPrefix);
    if (item.omittedPrefix || (omittedStreams.has(streamKey) && !decoders.has(streamKey)))
      discardingStreams.add(streamKey);
    const discarding = discardingStreams.has(streamKey);
    if (discarding) decoders.delete(streamKey);
    const decodedOutput = discarding ? utf8Suffix(item.bytes, 0) : item.bytes;
    if (decodedOutput.byteLength === 0) continue;
    discardingStreams.delete(streamKey);
    const decoder = decoders.get(streamKey) ?? new TextDecoder();
    decoders.set(streamKey, decoder);
    lastChunkByStream.set(streamKey, [chunk, item.item.index]);
    const text = decoder.decode(decodedOutput, { stream: true });
    if (text.length === 0) continue;
    entries.push(outputChunkEntry(chunk, item.item.index, text));
    sourceIndices.push(item.item.index);
  }
  for (const [streamKey, decoder] of decoders) {
    const tail = decoder.decode();
    if (tail.length === 0) continue;
    const lastChunk = lastChunkByStream.get(streamKey);
    if (lastChunk === undefined) continue;
    const [chunk, index] = lastChunk;
    const id = outputChunkId(chunk, index);
    const existing = entries.findIndex(
      (entry, entryIndex) => sourceIndices[entryIndex] === index && entry.id === id,
    );
    if (existing >= 0) {
      const entry = entries[existing];
      if (entry !== undefined)
        entries[existing] = { ...entry, message: `${entry.message ?? ""}${tail}` };
      continue;
    }
    const insertion = sourceIndices.findIndex((sourceIndex) => sourceIndex > index);
    const position = insertion < 0 ? entries.length : insertion;
    entries.splice(position, 0, outputChunkEntry(chunk, index, tail));
    sourceIndices.splice(position, 0, index);
  }
  return Object.freeze({ entries: Object.freeze(entries), omitted });
}

function retainedOutputStart(length: number): number {
  return Math.max(0, length - MAX_PROCESS_VIEW_OUTPUT_CHUNKS);
}

function utf8Suffix(bytes: Uint8Array, start: number): Uint8Array {
  while (bytes[start] >= 0x80 && bytes[start] <= 0xbf) start += 1;
  return bytes.slice(start);
}

function outputChunkEntry(
  chunk: ProcessSessionOutputChunk,
  index: number,
  text: string,
): LogViewerEntry {
  return {
    id: outputChunkId(chunk, index),
    message: text,
    level: chunk.stream === "stderr" ? "error" : "info",
    stream: chunk.stream,
  };
}

function markOmittedStream(streams: Set<string>, key: string, prefixOmitted: boolean): void {
  if (prefixOmitted) streams.add(key);
}

function isOutputChunk(value: ProcessViewOutput): value is ProcessSessionOutputChunk {
  return (
    typeof value === "object" &&
    value !== null &&
    "generation" in value &&
    typeof value.generation === "bigint" &&
    "stream" in value &&
    (value.stream === "stdout" || value.stream === "stderr") &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}

function outputChunkId(chunk: ProcessSessionOutputChunk, index: number): string {
  return `process-output:${chunk.generation.toString(10)}:${chunk.stream}:${String(index)}`;
}

export function boundedCommandId(value: string, fallback: string): string {
  return boundedText(value, 128, fallback).replace(/[\r\n]+/gu, "_");
}
