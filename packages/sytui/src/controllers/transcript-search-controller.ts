import {
  ControllerBase,
  ControllerInputError,
  invalidInput,
  isFiniteInteger,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import { searchDispatch, type TranscriptActionId } from "./transcript-search-actions.ts";
import {
  boundedMaximum,
  findTranscriptMatches,
  normalizeBoolean,
  normalizeQuery,
  normalizeQueryResult,
  MAX_TRANSCRIPT_SEARCH_MATCHES,
  MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
  MAX_TRANSCRIPT_SEARCH_WINDOW,
  type TranscriptSearchOptions,
  type TranscriptSearchResult,
} from "./transcript-search-matcher.ts";
import {
  makeTranscriptSearchSnapshot,
  preserveMatch,
  type TranscriptSearchSnapshot,
} from "./transcript-search-snapshot.ts";
import {
  TranscriptController,
  type TranscriptEntry,
  type TranscriptSnapshot,
  type TranscriptWindow,
} from "./transcript.ts";
import { success, failure } from "../runtime/result.ts";

/** Query options that can be changed without replacing the transcript source. */
export interface TranscriptSearchOptionsPatch {
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly wrap?: boolean;
}

export interface TranscriptSearchControllerOptions extends TranscriptSearchOptions {
  /** Source controller is read by reference; entries are never copied into this controller. */
  readonly transcript: TranscriptController;
  readonly wrap?: boolean;
  readonly windowSize?: number;
}

/**
 * Bounded literal search and history navigation for a TranscriptController.
 * The source remains authoritative: this controller stores only query state,
 * match metadata, and one bounded materialized window.
 */
export class TranscriptSearchController extends ControllerBase<TranscriptSearchSnapshot> {
  readonly #transcript: TranscriptController;
  readonly #maxMatches: number;
  readonly #maxScanBytes: number;
  readonly #windowSize: number;
  #windowStart: number;

  constructor(options: TranscriptSearchControllerOptions) {
    const transcript = requireTranscript(options.transcript);
    const query = normalizeQuery(options.query ?? "", "transcript.search.create");
    const caseSensitive = normalizeBoolean(
      options.caseSensitive ?? true,
      "transcript.search.create.case-sensitive",
    );
    const wholeWord = normalizeBoolean(
      options.wholeWord ?? false,
      "transcript.search.create.whole-word",
    );
    const wrap = normalizeBoolean(options.wrap ?? true, "transcript.search.create.wrap");
    const maxMatches = boundedMaximum(
      options.maxMatches ?? MAX_TRANSCRIPT_SEARCH_MATCHES,
      MAX_TRANSCRIPT_SEARCH_MATCHES,
      "maxMatches",
    );
    const maxScanBytes = boundedMaximum(
      options.maxScanBytes ?? MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
      MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
      "maxScanBytes",
    );
    const windowSize = boundedMaximum(
      options.windowSize ?? Math.min(MAX_TRANSCRIPT_SEARCH_WINDOW, 128),
      MAX_TRANSCRIPT_SEARCH_WINDOW,
      "windowSize",
    );
    const source = transcript.snapshot;
    const result = findTranscriptMatches(source.entries, {
      query,
      caseSensitive,
      wholeWord,
      maxMatches,
      maxScanBytes,
    });
    const activeIndex = result.matches.length > 0 ? 0 : -1;
    const window = transcript.materialize(windowSize);
    super(
      makeTranscriptSearchSnapshot({
        source,
        revision: 0n,
        query,
        caseSensitive,
        wholeWord,
        wrap,
        maxMatches,
        maxScanBytes,
        windowSize,
        result,
        activeIndex,
        window,
      }),
    );
    this.#transcript = transcript;
    this.#maxMatches = maxMatches;
    this.#maxScanBytes = maxScanBytes;
    this.#windowSize = windowSize;
    this.#windowStart = window.start;
  }

  /** Reconcile source revisions without copying its full entry array. */
  refresh(): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.refresh");
    if (!active.ok) return active;
    return this.syncSource();
  }

  setQuery(query: string): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.set-query");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return synced;
    const normalized = normalizeQueryResult(query, "transcript.search.set-query");
    if (!normalized.ok) return normalized;
    if (normalized.value === this.snapshot.query) return success(this.snapshot);
    const source = this.#transcript.snapshot;
    const result = this.search(source.entries, normalized.value);
    return this.publish(source, {
      query: normalized.value,
      result,
      activeIndex: result.matches.length > 0 ? 0 : -1,
      window: this.readWindow(source),
    });
  }

  setOptions(options: TranscriptSearchOptionsPatch): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.set-options");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return synced;
    const caseSensitive =
      options.caseSensitive === undefined
        ? this.snapshot.caseSensitive
        : normalizeBoolean(options.caseSensitive, "transcript.search.set-options.case-sensitive");
    const wholeWord =
      options.wholeWord === undefined
        ? this.snapshot.wholeWord
        : normalizeBoolean(options.wholeWord, "transcript.search.set-options.whole-word");
    const wrap =
      options.wrap === undefined
        ? this.snapshot.wrap
        : normalizeBoolean(options.wrap, "transcript.search.set-options.wrap");
    if (
      caseSensitive === this.snapshot.caseSensitive &&
      wholeWord === this.snapshot.wholeWord &&
      wrap === this.snapshot.wrap
    ) {
      return success(this.snapshot);
    }
    const source = this.#transcript.snapshot;
    const result = this.search(source.entries, this.snapshot.query, {
      caseSensitive,
      wholeWord,
    });
    return this.publish(source, {
      caseSensitive,
      wholeWord,
      wrap,
      result,
      activeIndex: result.matches.length > 0 ? 0 : -1,
      window: this.readWindow(source),
    });
  }

  clear(): ControllerResult<TranscriptSearchSnapshot> {
    return this.setQuery("");
  }

  next(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.next");
    if (!synced.ok) return synced;
    const count = this.snapshot.matches.length;
    if (count === 0) return success(this.snapshot);
    const current = this.snapshot.activeIndex;
    if (current < 0) return this.selectMatch(0);
    if (current + 1 < count) return this.selectMatch(current + 1);
    return this.snapshot.wrap ? this.selectMatch(0) : success(this.snapshot);
  }

  previous(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.previous");
    if (!synced.ok) return synced;
    const count = this.snapshot.matches.length;
    if (count === 0) return success(this.snapshot);
    const current = this.snapshot.activeIndex;
    if (current <= 0)
      return this.snapshot.wrap ? this.selectMatch(count - 1) : success(this.snapshot);
    return this.selectMatch(current - 1);
  }

  first(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.first");
    if (!synced.ok) return synced;
    return this.snapshot.matches.length === 0 ? success(this.snapshot) : this.selectMatch(0);
  }

  last(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.last");
    if (!synced.ok) return synced;
    const last = this.snapshot.matches.length - 1;
    return last < 0 ? success(this.snapshot) : this.selectMatch(last);
  }

  selectMatch(index: number): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.select");
    if (!synced.ok) return synced;
    if (!isFiniteInteger(index) || index < 0 || index >= this.snapshot.matches.length) {
      return failure(
        invalidInput(
          "transcript.search.select",
          String(index),
          `an integer match index between 0 and ${Math.max(0, this.snapshot.matches.length - 1)}`,
        ),
      );
    }
    const match = this.snapshot.matches[index];
    if (match === undefined) {
      return failure(invalidInput("transcript.search.select", String(index), "an existing match"));
    }
    const unlocked = this.lockHistory("transcript.search.select");
    if (!unlocked.ok) return unlocked;
    const source = this.#transcript.snapshot;
    const currentWindow = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    const start =
      match.entryIndex >= currentWindow.start && match.entryIndex < currentWindow.end
        ? currentWindow.start
        : Math.max(0, match.entryIndex - Math.floor(this.#windowSize / 2));
    this.#windowStart = start;
    const window = this.#transcript.materialize(this.#windowSize, start);
    return this.publish(source, { activeIndex: index, window });
  }

  /** Move one bounded viewport toward older transcript rows. */
  older(): ControllerResult<TranscriptSearchSnapshot> {
    return this.moveHistory("older");
  }

  /** Move one bounded viewport toward newer transcript rows. */
  newer(): ControllerResult<TranscriptSearchSnapshot> {
    return this.moveHistory("newer");
  }

  /** Explicitly release the history lock and return to the live tail. */
  followTail(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.follow-tail");
    if (!synced.ok) return synced;
    const changed = this.#transcript.setFollowTail(true);
    if (!changed.ok) return failure(changed.error);
    const source = this.#transcript.snapshot;
    const window = this.#transcript.materialize(this.#windowSize);
    this.#windowStart = window.start;
    return this.publish(source, { window });
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TranscriptSearchSnapshot>> {
    const active = this.active("transcript.search.dispatch");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return failure(synced.error);
    const before = this.snapshot;
    if (input.kind === "command") {
      const result = this.dispatchCommand(input.commandId, input.text, input.index);
      if (!result.ok) return result;
      return searchDispatch(input.commandId, before, result.value);
    }
    if (input.kind === "keyboard") {
      const shift = input.modifiers?.includes("shift") ?? false;
      const commandId: TranscriptActionId | undefined =
        input.key === "Escape"
          ? "transcript.search.clear"
          : input.key === "Enter" || input.key === "F3"
            ? shift
              ? "transcript.search.previous"
              : "transcript.search.next"
            : input.key === "PageUp"
              ? "transcript.history.older"
              : input.key === "PageDown"
                ? "transcript.history.newer"
                : undefined;
      if (commandId === undefined) {
        return failure(
          invalidInput(
            "transcript.search.keyboard",
            input.key,
            "Enter, F3, PageUp, PageDown, or Escape",
          ),
        );
      }
      const result = this.dispatchCommand(commandId, undefined, undefined);
      if (!result.ok) return result;
      return searchDispatch(commandId, before, result.value);
    }
    if (input.gesture === "activate" && input.index !== undefined) {
      const result = this.selectMatch(input.index);
      if (!result.ok) return result;
      return searchDispatch("transcript.search.select", before, result.value);
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(
          invalidInput("transcript.search.pointer", String(delta), "a non-zero scroll delta"),
        );
      }
      const commandId: TranscriptActionId =
        delta < 0 ? "transcript.history.older" : "transcript.history.newer";
      const result = this.dispatchCommand(commandId, undefined, undefined);
      if (!result.ok) return result;
      return searchDispatch(commandId, before, result.value);
    }
    return failure(invalidInput("transcript.search.pointer", input.gesture, "activate or scroll"));
  }

  private dispatchCommand(
    commandId: string,
    text: string | undefined,
    index: number | undefined,
  ): ControllerResult<TranscriptSearchSnapshot> {
    switch (commandId) {
      case "transcript.search.query":
      case "transcript.search.set-query":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "a bounded search query"))
          : this.setQuery(text);
      case "transcript.search.next":
        return this.next();
      case "transcript.search.previous":
        return this.previous();
      case "transcript.search.first":
        return this.first();
      case "transcript.search.last":
        return this.last();
      case "transcript.search.clear":
        return this.clear();
      case "transcript.search.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing match index"))
          : this.selectMatch(index);
      case "transcript.search.toggle-case":
        return this.setOptions({ caseSensitive: !this.snapshot.caseSensitive });
      case "transcript.search.toggle-word":
        return this.setOptions({ wholeWord: !this.snapshot.wholeWord });
      case "transcript.search.toggle-wrap":
        return this.setOptions({ wrap: !this.snapshot.wrap });
      case "transcript.history.older":
        return this.older();
      case "transcript.history.newer":
        return this.newer();
      case "transcript.follow-tail":
        return this.followTail();
      default:
        return failure(
          invalidInput("transcript.search.command", commandId, "a transcript search command"),
        );
    }
  }

  private moveHistory(direction: "older" | "newer"): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready(`transcript.history.${direction}`);
    if (!synced.ok) return synced;
    const current = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    const canMove = direction === "older" ? current.hasEarlier : current.hasLater;
    if (!canMove) return success(this.snapshot);
    const unlocked = this.lockHistory(`transcript.history.${direction}`);
    if (!unlocked.ok) return unlocked;
    const source = this.#transcript.snapshot;
    const start =
      direction === "older"
        ? Math.max(0, current.start - this.#windowSize)
        : Math.min(Math.max(0, current.total - this.#windowSize), current.start + this.#windowSize);
    this.#windowStart = start;
    const window = this.#transcript.materialize(this.#windowSize, start);
    return this.publish(source, { window });
  }

  private lockHistory(operation: string): ControllerResult<TranscriptSnapshot> {
    const source = this.#transcript.snapshot;
    if (!source.followTail) return success(source);
    const changed = this.#transcript.setFollowTail(false);
    if (!changed.ok) {
      return failure(
        invalidInput(operation, changed.error.operation, "an active transcript source"),
      );
    }
    return changed;
  }

  private ready(operation: string): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    return this.syncSource();
  }

  private syncSource(): ControllerResult<TranscriptSearchSnapshot> {
    const source = this.#transcript.snapshot;
    if (source.revision === this.snapshot.sourceRevision) return success(this.snapshot);
    const previous = this.snapshot.activeMatch;
    const result = this.search(source.entries, this.snapshot.query);
    const activeIndex = preserveMatch(result.matches, previous);
    const window = this.readWindow(source);
    return this.publish(source, { result, activeIndex, window });
  }

  private search(
    entries: readonly TranscriptEntry[],
    query: string,
    overrides: TranscriptSearchOptionsPatch = {},
  ): TranscriptSearchResult {
    return findTranscriptMatches(entries, {
      query,
      caseSensitive: overrides.caseSensitive ?? this.snapshot.caseSensitive,
      wholeWord: overrides.wholeWord ?? this.snapshot.wholeWord,
      maxMatches: this.#maxMatches,
      maxScanBytes: this.#maxScanBytes,
    });
  }

  private readWindow(source: TranscriptSnapshot): TranscriptWindow {
    const window = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    if (source.followTail) this.#windowStart = window.start;
    else this.#windowStart = Math.max(0, window.start);
    return window;
  }

  private publish(
    source: TranscriptSnapshot,
    overrides: {
      readonly query?: string;
      readonly caseSensitive?: boolean;
      readonly wholeWord?: boolean;
      readonly wrap?: boolean;
      readonly result?: TranscriptSearchResult;
      readonly activeIndex?: number;
      readonly window: TranscriptWindow;
    },
  ): ControllerResult<TranscriptSearchSnapshot> {
    const result = overrides.result ?? this.snapshot.result;
    const activeIndex = overrides.activeIndex ?? this.snapshot.activeIndex;
    return this.commit(
      makeTranscriptSearchSnapshot({
        source,
        revision: this.nextRevision(),
        query: overrides.query ?? this.snapshot.query,
        caseSensitive: overrides.caseSensitive ?? this.snapshot.caseSensitive,
        wholeWord: overrides.wholeWord ?? this.snapshot.wholeWord,
        wrap: overrides.wrap ?? this.snapshot.wrap,
        maxMatches: this.#maxMatches,
        maxScanBytes: this.#maxScanBytes,
        windowSize: this.#windowSize,
        result,
        activeIndex,
        window: overrides.window,
      }),
    );
  }
}
function requireTranscript(value: TranscriptController): TranscriptController {
  if (!(value instanceof TranscriptController)) {
    throw new ControllerInputError("transcript must be a TranscriptController");
  }
  return value;
}
