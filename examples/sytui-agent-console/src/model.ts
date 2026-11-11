import { createElement, type ReactElement } from "react";
import { run, type RunOptions, type SytuiHandle } from "sytui";
import { createConsoleStore, type ConsoleStore } from "./console-store.ts";
import { TranscriptStore, type TranscriptEntry } from "./transcript.ts";
import { AgentConsoleView } from "./view.tsx";

export interface AgentConsoleState {
  readonly status: "ready" | "streaming" | "saved";
  readonly streamEntries: number;
  /** Number of older stream rows evicted by the bounded transcript store. */
  readonly streamTrimmed: number;
  /** The run job picked in the table, by id. */
  readonly selectedJob: number | null;
  readonly paletteOpen: boolean;
  readonly paletteQuery: string;
  readonly dialogOpen: boolean;
  /** The note as edited, and the last text saved. */
  readonly note: string;
  readonly savedNote: string;
}

/** What the view may do to the console; every change goes through the store. */
export interface AgentConsoleActions {
  readonly openPalette: () => void;
  readonly closePalette: () => void;
  readonly setPaletteQuery: (query: string) => void;
  readonly runCommand: (commandId: string) => void;
  readonly openDialog: () => void;
  readonly closeDialog: () => void;
  readonly confirmDialog: () => void;
  readonly setNote: (note: string) => void;
  readonly saveNote: () => void;
  readonly cancelNote: () => void;
  readonly selectJob: (jobId: number) => void;
}

export interface AgentConsoleModel {
  /** The console's state; transcript changes also move its revision. */
  readonly store: ConsoleStore<AgentConsoleState>;
  readonly transcript: TranscriptStore;
  readonly actions: AgentConsoleActions;
  /** The console as one React element, for `run` or a test root. */
  readonly element: ReactElement;
  readonly appendStreamChunk: (chunk: string) => void;
  readonly flushStream: () => void;
  readonly dispose: () => void;
}

export type AgentConsoleOptions = RunOptions;

export interface AgentConsoleRun {
  readonly handle: SytuiHandle;
  readonly model: AgentConsoleModel;
  /** Close the terminal session, then release the model. */
  readonly close: () => Promise<void>;
}

const TRANSCRIPT_MAX_ENTRIES = 10_000;
const TRANSCRIPT_MAX_BYTES = 16 * 1024 * 1024;
const MAX_PENDING_STREAM_BYTES = 1_000_000;
const MAX_PENDING_STREAM_CHUNKS = 4_096;
const MAX_STREAM_BATCH_ENTRIES = 256;
const STREAM_OVERFLOW_MARKER = `stream: line truncated after ${MAX_PENDING_STREAM_BYTES} bytes`;
const INITIAL_NOTE = "review the latest run";

const INITIAL_TRANSCRIPT: readonly TranscriptEntry[] = Object.freeze([
  Object.freeze({
    id: "welcome",
    content: "# agent console\n\nstream output stays bounded and inspectable",
    kind: "markdown" as const,
    role: "system" as const,
  }),
  Object.freeze({
    id: "bootstrap",
    content: "const ready = true;",
    kind: "code" as const,
    language: "typescript",
    role: "tool" as const,
  }),
]);

type StateUpdater = (updater: (state: AgentConsoleState) => AgentConsoleState) => void;

export function createAgentConsoleModel(): AgentConsoleModel {
  const transcript = new TranscriptStore(INITIAL_TRANSCRIPT, {
    maxEntries: TRANSCRIPT_MAX_ENTRIES,
    maxBytes: TRANSCRIPT_MAX_BYTES,
  });
  const store = createConsoleStore<AgentConsoleState>({
    status: "ready",
    streamEntries: INITIAL_TRANSCRIPT.length,
    streamTrimmed: 0,
    selectedJob: null,
    paletteOpen: false,
    paletteQuery: "",
    dialogOpen: false,
    note: INITIAL_NOTE,
    savedNote: INITIAL_NOTE,
  });
  // A transcript append moves the store revision so the stream surface renders again.
  const unsubscribeTranscript = transcript.subscribe(() => store.touch());
  let disposed = false;
  const update: StateUpdater = (updater) => {
    if (!disposed) store.update(updater);
  };
  const stream = createStreamHandlers(transcript, update, () => disposed);
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    stream.dispose();
    unsubscribeTranscript();
    store.dispose();
    transcript.dispose();
  };
  const actions = createActions(update);
  return Object.freeze({
    store,
    transcript,
    actions,
    element: createElement(AgentConsoleView, { store, transcript, actions }),
    appendStreamChunk: stream.appendStreamChunk,
    flushStream: stream.flushStream,
    dispose,
  });
}

function createActions(update: StateUpdater): AgentConsoleActions {
  const patch = (changes: Partial<AgentConsoleState>): void =>
    update((state) => ({ ...state, ...changes }));
  return Object.freeze<AgentConsoleActions>({
    openPalette: () => patch({ paletteOpen: true, paletteQuery: "", status: "ready" }),
    closePalette: () => patch({ paletteOpen: false, paletteQuery: "", status: "ready" }),
    setPaletteQuery: (paletteQuery) => patch({ paletteQuery }),
    runCommand: (commandId) =>
      patch({
        paletteOpen: false,
        paletteQuery: "",
        status: commandId === "command.save" ? "saved" : "ready",
      }),
    openDialog: () => patch({ dialogOpen: true, status: "ready" }),
    closeDialog: () => patch({ dialogOpen: false, status: "ready" }),
    confirmDialog: () => patch({ dialogOpen: false, status: "saved" }),
    setNote: (note) => patch({ note }),
    saveNote: () => update((state) => ({ ...state, savedNote: state.note, status: "saved" })),
    cancelNote: () => update((state) => ({ ...state, note: state.savedNote, status: "ready" })),
    selectJob: (selectedJob) => patch({ selectedJob }),
  });
}

/**
 * Start the console on the terminal with `run`. The model is the caller's: feed it stream chunks
 * while the handle is alive; `close` ends the session and disposes it.
 */
export function runAgentConsole(options: AgentConsoleOptions = {}): AgentConsoleRun {
  const model = createAgentConsoleModel();
  const handle = run(model.element, options);
  return Object.freeze({
    handle,
    model,
    close: async () => {
      handle.exit();
      try {
        await handle.waitUntilExit();
      } finally {
        model.dispose();
      }
    },
  });
}

interface StreamHandlers {
  readonly appendStreamChunk: (chunk: string) => void;
  readonly flushStream: () => void;
  readonly dispose: () => void;
}

type CompletedStreamLine = Readonly<{
  readonly content: string;
  readonly role: "assistant" | "error";
}>;

function createStreamHandlers(
  transcript: TranscriptStore,
  update: StateUpdater,
  isDisposed: () => boolean,
): StreamHandlers {
  let pendingChunks: string[] = [];
  let pendingBytes = 0;
  let pendingTrailingHighSurrogate = false;
  let droppingLine = false;
  let nextStreamId = INITIAL_TRANSCRIPT.length;

  function appendStreamChunk(chunk: string): void {
    if (isDisposed() || chunk.length === 0) return;
    const completedLines: CompletedStreamLine[] = [];
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      if (newline < 0) {
        bufferPartial(chunk, start, chunk.length, completedLines);
        break;
      }
      bufferPartial(chunk, start, newline, completedLines);
      appendPendingLine(completedLines);
      start = newline + 1;
    }
    appendCompletedStreamLines(completedLines, appendLines);
  }

  function flushStream(): void {
    if (isDisposed() || (pendingBytes === 0 && !droppingLine)) return;
    if (droppingLine) {
      resetPendingLine();
      return;
    }
    const content = pendingChunks.join("");
    clearPending();
    appendLines([content]);
  }

  function dispose(): void {
    resetPendingLine();
  }

  function appendLines(lines: readonly string[], role: "assistant" | "error" = "assistant"): void {
    if (lines.length === 0) return;
    const entries = lines.map((content) => {
      const id = `stream-${nextStreamId++}`;
      return {
        id,
        content,
        kind:
          role === "error"
            ? ("plain" as const)
            : isDiffLine(content)
              ? ("diff" as const)
              : content.trimStart().startsWith("```")
                ? ("code" as const)
                : ("markdown" as const),
        role,
      };
    });
    if (!transcript.append(entries)) return;
    const { entries: kept, trimmed } = transcript.snapshot;
    update((state) => ({
      ...state,
      status: "streaming",
      streamEntries: kept.length,
      streamTrimmed: trimmed,
    }));
  }

  function bufferPartial(
    source: string,
    start: number,
    end: number,
    completedLines: CompletedStreamLine[],
  ): void {
    if (droppingLine || start >= end) return;
    const pairCorrection =
      pendingTrailingHighSurrogate && isLowSurrogate(source.charCodeAt(start)) ? 2 : 0;
    const remainingBytes = MAX_PENDING_STREAM_BYTES - pendingBytes;
    // Stop measuring once the bounded line cannot fit. The caller owns the
    // input chunk, so skipping its discarded suffix does not retain it here.
    const bytes = utf8ByteLength(source, start, end, remainingBytes + pairCorrection);
    const appendedBytes = bytes - pairCorrection;
    if (appendedBytes > remainingBytes) {
      markLineOverflow(completedLines);
      return;
    }
    pendingChunks.push(source.slice(start, end));
    pendingBytes += appendedBytes;
    pendingTrailingHighSurrogate = isHighSurrogate(source.charCodeAt(end - 1));
    if (pendingChunks.length >= MAX_PENDING_STREAM_CHUNKS) {
      pendingChunks = [pendingChunks.join("")];
    }
  }

  function appendPendingLine(completedLines: CompletedStreamLine[]): void {
    if (droppingLine) {
      resetPendingLine();
      return;
    }
    const content = pendingChunks.join("");
    clearPending();
    completedLines.push({ content, role: "assistant" });
    if (completedLines.length >= MAX_STREAM_BATCH_ENTRIES) {
      appendCompletedStreamLines(completedLines, appendLines);
    }
  }

  function clearPending(): void {
    pendingChunks = [];
    pendingBytes = 0;
    pendingTrailingHighSurrogate = false;
  }

  function resetPendingLine(): void {
    clearPending();
    droppingLine = false;
  }

  function markLineOverflow(completedLines: CompletedStreamLine[]): void {
    clearPending();
    droppingLine = true;
    completedLines.push({ content: STREAM_OVERFLOW_MARKER, role: "error" });
    if (completedLines.length >= MAX_STREAM_BATCH_ENTRIES) {
      appendCompletedStreamLines(completedLines, appendLines);
    }
  }

  return Object.freeze({ appendStreamChunk, flushStream, dispose });
}

function appendCompletedStreamLines(
  completedLines: CompletedStreamLine[],
  appendLines: (lines: readonly string[], role?: "assistant" | "error") => void,
): void {
  while (completedLines.length > 0) {
    const role = completedLines[0]?.role;
    if (role === undefined) return;
    let count = 1;
    while (
      count < completedLines.length &&
      count < MAX_STREAM_BATCH_ENTRIES &&
      completedLines[count]?.role === role
    ) {
      count += 1;
    }
    const lines = completedLines.splice(0, count).map((line) => line.content);
    appendLines(lines, role);
  }
}

function isDiffLine(content: string): boolean {
  const line = content.trimStart();
  return (
    line.startsWith("diff --git ") ||
    line.startsWith("@@ ") ||
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    (line.startsWith("+") && !line.startsWith("+++")) ||
    (line.startsWith("-") && !line.startsWith("---"))
  );
}

function utf8ByteLength(
  value: string,
  start = 0,
  end = value.length,
  maxBytes = Number.POSITIVE_INFINITY,
): number {
  let bytes = 0;
  for (let index = start; index < end; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (
      isHighSurrogate(code) &&
      index + 1 < end &&
      isLowSurrogate(value.charCodeAt(index + 1))
    ) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
    if (bytes > maxBytes) return bytes;
  }
  return bytes;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export { MAX_PENDING_STREAM_BYTES, STREAM_OVERFLOW_MARKER, TRANSCRIPT_MAX_ENTRIES };
