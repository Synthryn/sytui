import {
  MAX_CODE_BLOCK_LINES,
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_SOURCE_LENGTH,
  type MarkdownBlock,
} from "./markdown-parser.ts";
import {
  markdownRenderedRowWindow,
  type MarkdownRenderedRowRange,
  type MarkdownRenderedRowWindowOptions,
} from "./markdown-window.ts";
import {
  appendCodeLine,
  appendPending,
  appendSourceText,
  clearCodeSource,
  clearChunkInput,
  clearPending,
  pendingText,
  rememberChunkCursor,
  rememberSourceInput,
  sourceText,
} from "./markdown-stream-anchoring.ts";
import { materializeTextNode } from "./markdown-stream-text.ts";
import {
  appendChunks,
  findChunkBoundary,
  markChunkInputOverflow,
  matchesChunkOverflowWitness,
  rememberChunkOverflowWitness,
} from "./markdown-stream-chunking.ts";
import {
  captureMarkdownStreamRenderInput,
  codeBlockFor,
  renderMarkdownStreamBlocks,
} from "./markdown-stream-rendering.ts";
import {
  createMarkdownStreamState,
  resetMarkdownStreamInput,
  type MarkdownControllerMetrics,
  type MarkdownControllerSnapshot,
} from "./markdown-stream-state.ts";
import {
  assertMarkdownChunk,
  assertMarkdownSource,
  fenceLanguage,
  hasRichBlockSyntax,
  headingSource,
} from "./markdown-stream-validation.ts";

export {
  MAX_MARKDOWN_SOURCE_LENGTH,
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_INLINE_NODES,
  MAX_CODE_BLOCK_LINES,
  MAX_MARKDOWN_LABEL_LENGTH,
  MARKDOWN_TRUNCATION_MARKER,
} from "./markdown-parser.ts";
export type { MarkdownBlock, MarkdownListItem, MarkdownTableRow } from "./markdown-parser.ts";
export type {
  MarkdownControllerMetrics,
  MarkdownControllerSnapshot,
} from "./markdown-stream-state.ts";
export { withTruncationNotice } from "./markdown-stream-rendering.ts";

export const CODE_TRUNCATION_MARKER = "code: content truncated";

/** Incremental, bounded Markdown ingestion with lazy snapshot materialization. */
export class MarkdownController {
  private readonly state = createMarkdownStreamState();

  get snapshot(): MarkdownControllerSnapshot {
    const state = this.state;
    if (state.snapshotValue !== undefined) return state.snapshotValue;
    const truncated = state.truncatedValue || state.chunkInputOverflowValue;
    const renderInput = captureMarkdownStreamRenderInput(state);
    const complete =
      state.pendingLengthValue === 0 && state.activeCodeLanguage === null && !truncated;
    const metrics: MarkdownControllerMetrics = Object.freeze({
      parsedCharacters: state.parsedCharactersValue,
      parsedChunks: state.parsedChunksValue,
      resets: state.resetsValue,
      truncatedCharacters: state.truncatedCharactersValue,
    });
    let source: string | undefined;
    let blocks: readonly MarkdownBlock[] | undefined;
    const revision = state.revisionValue;
    state.snapshotValue = Object.freeze({
      get blocks(): readonly MarkdownBlock[] {
        if (blocks !== undefined) return blocks;
        blocks = renderMarkdownStreamBlocks(renderInput, truncated);
        return blocks;
      },
      complete,
      metrics,
      revision,
      truncated,
      get source(): string {
        if (source === undefined) source = materializeTextNode(renderInput.sourceNode);
        return source;
      },
    });
    return state.snapshotValue;
  }

  /** Return bounded physical-row evidence for the retained parsed document. */
  renderedRowWindow(options: MarkdownRenderedRowWindowOptions = {}): MarkdownRenderedRowRange {
    return markdownRenderedRowWindow(this.snapshot.blocks, options);
  }

  /** Alias for callers that use the controller materialization vocabulary. */
  materializeRows(options: MarkdownRenderedRowWindowOptions = {}): MarkdownRenderedRowRange {
    return this.renderedRowWindow(options);
  }

  /** Add one chunk without reparsing any earlier chunk. */
  append(chunk: string): MarkdownControllerSnapshot {
    assertMarkdownChunk(chunk);
    this.state.sourceInputValue = undefined;
    this.state.sourceInputOverflowValue = false;
    clearChunkInput(this.state);
    this.appendInternal(chunk);
    return this.snapshot;
  }

  /** Add a burst of chunks and publish one resulting snapshot. */
  appendMany(chunks: readonly string[]): MarkdownControllerSnapshot {
    this.state.sourceInputValue = undefined;
    this.state.sourceInputOverflowValue = false;
    clearChunkInput(this.state);
    for (const chunk of chunks) {
      assertMarkdownChunk(chunk);
      this.appendInternal(chunk);
    }
    return this.snapshot;
  }

  /** Replace unrelated input, or append the suffix of a growing source revision. */
  setSource(source: string): MarkdownControllerSnapshot {
    assertMarkdownSource(source);
    clearChunkInput(this.state);
    const previousInput = this.state.sourceInputValue;
    if (previousInput !== undefined) {
      if (source === previousInput && !this.state.sourceInputOverflowValue) return this.snapshot;
      if (source === previousInput && this.state.sourceInputOverflowValue) {
        // The exact retained prefix is a new, complete source revision. Do
        // not keep the truncation receipt from the previously oversized input.
        this.replaceInput();
        this.appendInternal(source);
        rememberSourceInput(this.state, source);
        return this.snapshot;
      }
      if (source.startsWith(previousInput)) {
        if (
          this.state.truncatedValue &&
          this.state.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH
        ) {
          rememberSourceInput(this.state, source);
          return this.snapshot;
        }
        this.appendInternal(source.slice(previousInput.length));
        rememberSourceInput(this.state, source);
        return this.snapshot;
      }
    }
    const current = sourceText(this.state);
    if (source === current) {
      if (this.state.sourceOverflowValue) {
        this.replaceInput();
        this.appendInternal(source);
        rememberSourceInput(this.state, source);
        return this.snapshot;
      }
      rememberSourceInput(this.state, source);
      return this.snapshot;
    }
    if (source.startsWith(current)) {
      // Once the retained prefix is full, later source revisions cannot alter
      // the bounded surface. Avoid allocating and counting the discarded
      // suffix again on every render of the same oversized revision.
      if (this.state.truncatedValue && current.length >= MAX_MARKDOWN_SOURCE_LENGTH) {
        rememberSourceInput(this.state, source);
        return this.snapshot;
      }
      this.appendInternal(source.slice(current.length));
      rememberSourceInput(this.state, source);
      return this.snapshot;
    }
    this.replaceInput();
    this.appendInternal(source);
    rememberSourceInput(this.state, source);
    return this.snapshot;
  }

  /**
   * Consume an append-only chunk list. The retained source prefix is
   * authenticated in full before parsing a suffix; unrelated input starts a
   * bounded replacement parse.
   */
  setChunks(chunks: readonly string[]): MarkdownControllerSnapshot {
    const state = this.state;
    state.sourceInputValue = undefined;
    state.sourceInputOverflowValue = false;
    const overflowWitness = state.chunkOverflowWitnessValue;
    if (state.chunkInputOverflowValue && overflowWitness?.revision === state.revisionValue) {
      if (matchesChunkOverflowWitness(chunks, overflowWitness)) {
        rememberChunkCursor(state, chunks, chunks.length, 0);
        return this.snapshot;
      }
      this.replaceInput();
    } else if (state.chunkInputOverflowValue) {
      this.replaceInput();
    }
    const previous = state.chunkCursors.get(chunks);
    const candidate =
      previous?.revision === state.revisionValue
        ? previous
        : state.lastChunkCursor?.revision === state.revisionValue
          ? state.lastChunkCursor
          : undefined;
    let consumedChunks: number;
    let consumedChunkOffset: number;
    if (candidate !== undefined) {
      if (Object.isFrozen(chunks) && candidate.index === chunks.length && candidate.offset === 0) {
        // Frozen chunk lists cannot mutate behind the cursor. Avoid walking
        // the retained source again when a render repeats the same revision.
        rememberChunkCursor(state, chunks, candidate.index, candidate.offset);
        return this.snapshot;
      }
      const boundary = findChunkBoundary(state.sourceNode, state.sourceLengthValue, chunks);
      if (boundary.kind === "mismatch" || boundary.kind === "overflow") {
        this.replaceInput();
        if (boundary.kind === "overflow") markChunkInputOverflow(state);
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (
        state.truncatedValue &&
        state.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH &&
        chunks.length <= candidate.index
      ) {
        rememberChunkCursor(state, chunks, chunks.length, 0);
        return this.snapshot;
      } else if (state.truncatedValue && state.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH) {
        // The retained source prefix is authenticated in full. Continue from
        // the previous cursor so discarded suffixes are admitted once.
        consumedChunks = candidate.index;
        consumedChunkOffset = candidate.offset;
      } else {
        consumedChunks = boundary.boundary.index;
        consumedChunkOffset = boundary.boundary.offset;
      }
    } else {
      const boundary = findChunkBoundary(state.sourceNode, state.sourceLengthValue, chunks);
      if (boundary.kind === "mismatch") {
        this.replaceInput();
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (boundary.kind === "overflow") {
        this.replaceInput();
        markChunkInputOverflow(state);
        consumedChunks = 0;
        consumedChunkOffset = 0;
      } else if (state.truncatedValue && state.sourceLengthValue >= MAX_MARKDOWN_SOURCE_LENGTH) {
        // Once the bounded source is full, an equivalent growing-prefix
        // revision can only repeat discarded suffix bytes. Keep the
        // truncation receipt stable instead of publishing a new snapshot for
        // every recreated chunk array.
        rememberChunkCursor(state, chunks, chunks.length, 0);
        return this.snapshot;
      } else {
        consumedChunks = boundary.boundary.index;
        consumedChunkOffset = boundary.boundary.offset;
      }
    }
    const cursor = appendChunks(chunks, consumedChunks, consumedChunkOffset, {
      append: (chunk) => this.appendInternal(chunk),
      markOverflow: () => markChunkInputOverflow(state),
      rememberOverflowWitness: (prefix) => rememberChunkOverflowWitness(state, chunks, prefix),
    });
    rememberChunkCursor(state, chunks, cursor.index, cursor.offset);
    return this.snapshot;
  }

  /** Discard retained parser state and begin the next input at an empty source. */
  reset(): MarkdownControllerSnapshot {
    this.resetInternal();
    return this.snapshot;
  }

  private appendInternal(chunk: string): void {
    if (chunk.length === 0) return;
    const state = this.state;
    const remaining = MAX_MARKDOWN_SOURCE_LENGTH - state.sourceLengthValue;
    const accepted = remaining <= 0 ? "" : chunk.slice(0, remaining);
    const dropped = chunk.length - accepted.length;
    if (accepted.length > 0) {
      appendSourceText(state, accepted);
      this.consumeChunk(accepted);
    }
    if (dropped > 0) {
      state.sourceOverflowValue = true;
      state.truncatedValue = true;
      state.truncatedCharactersValue += dropped;
    }
    if (accepted.length === 0 && dropped === 0) return;
    state.revisionValue += 1;
    state.snapshotValue = undefined;
  }

  private consumeChunk(chunk: string): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) {
        appendPending(this.state, chunk.slice(start));
        return;
      }
      if (newline > start) appendPending(this.state, chunk.slice(start, newline));
      this.consumeLine(pendingText(this.state));
      clearPending(this.state);
      start = newline + 1;
    }
  }

  private consumeLine(line: string): void {
    const state = this.state;
    if (hasRichBlockSyntax(line)) state.richBlockSyntaxValue = true;
    if (state.activeCodeLanguage !== null) {
      if (line.trimStart().startsWith("```")) {
        state.blocksValue.push(this.codeBlock());
        state.activeCodeLanguage = null;
        clearCodeSource(state);
        state.codeTruncatedValue = false;
      } else if (state.codeLineCountValue < MAX_CODE_BLOCK_LINES) {
        appendCodeLine(state, line);
      } else {
        state.codeTruncatedValue = true;
        state.truncatedValue = true;
        state.truncatedCharactersValue += line.length;
      }
      return;
    }
    if (state.blocksValue.length >= MAX_MARKDOWN_BLOCKS) {
      state.truncatedValue = true;
      state.truncatedCharactersValue += line.length;
      return;
    }
    const fence = fenceLanguage(line);
    if (fence !== null) {
      state.activeCodeLanguage = fence;
      clearCodeSource(state);
      return;
    }
    if (line.trim().length === 0) return;
    const heading = headingSource(line);
    state.blocksValue.push(
      Object.freeze(
        heading === null
          ? { kind: "paragraph" as const, source: line }
          : { kind: "heading" as const, level: heading.level, source: heading.source },
      ),
    );
  }

  private codeBlock(): MarkdownBlock {
    const state = this.state;
    const activeCodeLanguage = state.activeCodeLanguage;
    const codeSourceNode = state.codeSourceNode;
    const codeTruncated = state.codeTruncatedValue;
    return codeBlockFor(
      activeCodeLanguage,
      () => materializeTextNode(codeSourceNode),
      codeTruncated,
    );
  }

  private resetInternal(): void {
    resetMarkdownStreamInput(this.state);
    this.state.revisionValue += 1;
    this.state.resetsValue += 1;
  }

  private replaceInput(): void {
    const state = this.state;
    if (
      state.sourceLengthValue > 0 ||
      state.blocksValue.length > 0 ||
      state.pendingLengthValue > 0 ||
      state.codeLineCountValue > 0 ||
      state.activeCodeLanguage !== null ||
      state.truncatedValue ||
      state.chunkInputOverflowValue
    ) {
      this.resetInternal();
      return;
    }
    state.sourceInputValue = undefined;
    state.sourceInputOverflowValue = false;
    state.snapshotValue = undefined;
    clearChunkInput(state);
  }
}
