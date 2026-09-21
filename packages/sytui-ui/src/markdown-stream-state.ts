import type { MarkdownBlock } from "./markdown-parser.ts";
import type { TextNode } from "./markdown-stream-text.ts";

export interface MarkdownControllerMetrics {
  readonly parsedCharacters: number;
  readonly parsedChunks: number;
  readonly resets: number;
  /** Source characters accepted by the stream but omitted from the surface. */
  readonly truncatedCharacters: number;
}

export interface MarkdownControllerSnapshot {
  readonly blocks: readonly MarkdownBlock[];
  readonly complete: boolean;
  readonly metrics: MarkdownControllerMetrics;
  readonly revision: number;
  readonly source: string;
  readonly truncated: boolean;
}

export interface MarkdownStreamCursor {
  readonly index: number;
  readonly offset: number;
  readonly revision: number;
}

export interface MarkdownStreamOverflowWitness {
  readonly prefix: readonly string[];
  readonly revision: number;
}

/** Mutable, private state retained by one append-only Markdown controller. */
export interface MarkdownStreamState {
  sourceNode: TextNode | null;
  sourceInputValue: string | undefined;
  sourceInputOverflowValue: boolean;
  sourceTextValue: string | undefined;
  sourceLengthValue: number;
  blocksValue: MarkdownBlock[];
  pendingNode: TextNode | null;
  pendingLengthValue: number;
  pendingPreviewValue: string;
  pendingHasVisibleValue: boolean;
  codeSourceNode: TextNode | null;
  codeLineCountValue: number;
  activeCodeLanguage: string | null;
  codeTruncatedValue: boolean;
  revisionValue: number;
  parsedCharactersValue: number;
  parsedChunksValue: number;
  resetsValue: number;
  truncatedCharactersValue: number;
  truncatedValue: boolean;
  sourceOverflowValue: boolean;
  chunkInputOverflowValue: boolean;
  richBlockSyntaxValue: boolean;
  snapshotValue: MarkdownControllerSnapshot | undefined;
  lastChunkCursor: MarkdownStreamCursor | undefined;
  chunkOverflowWitnessValue: MarkdownStreamOverflowWitness | undefined;
  chunkCursors: WeakMap<readonly string[], MarkdownStreamCursor>;
}

export function createMarkdownStreamState(): MarkdownStreamState {
  return {
    sourceNode: null,
    sourceInputValue: undefined,
    sourceInputOverflowValue: false,
    sourceTextValue: undefined,
    sourceLengthValue: 0,
    blocksValue: [],
    pendingNode: null,
    pendingLengthValue: 0,
    pendingPreviewValue: "",
    pendingHasVisibleValue: false,
    codeSourceNode: null,
    codeLineCountValue: 0,
    activeCodeLanguage: null,
    codeTruncatedValue: false,
    revisionValue: 0,
    parsedCharactersValue: 0,
    parsedChunksValue: 0,
    resetsValue: 0,
    truncatedCharactersValue: 0,
    truncatedValue: false,
    sourceOverflowValue: false,
    chunkInputOverflowValue: false,
    richBlockSyntaxValue: false,
    snapshotValue: undefined,
    lastChunkCursor: undefined,
    chunkOverflowWitnessValue: undefined,
    chunkCursors: new WeakMap<readonly string[], MarkdownStreamCursor>(),
  };
}

/** Clear retained input while leaving cumulative revision and reset metrics intact. */
export function resetMarkdownStreamInput(state: MarkdownStreamState): void {
  state.sourceNode = null;
  state.sourceInputValue = undefined;
  state.sourceInputOverflowValue = false;
  state.sourceTextValue = undefined;
  state.sourceLengthValue = 0;
  state.blocksValue = [];
  state.pendingNode = null;
  state.pendingLengthValue = 0;
  state.pendingPreviewValue = "";
  state.pendingHasVisibleValue = false;
  state.codeSourceNode = null;
  state.codeLineCountValue = 0;
  state.activeCodeLanguage = null;
  state.codeTruncatedValue = false;
  state.truncatedCharactersValue = 0;
  state.truncatedValue = false;
  state.sourceOverflowValue = false;
  state.chunkInputOverflowValue = false;
  state.richBlockSyntaxValue = false;
  state.snapshotValue = undefined;
  state.lastChunkCursor = undefined;
  state.chunkOverflowWitnessValue = undefined;
  state.chunkCursors = new WeakMap<readonly string[], MarkdownStreamCursor>();
}
