import type { ControllerSnapshot } from "./shared.ts";
import type { TranscriptSnapshot, TranscriptWindow } from "./transcript.ts";
import { actionDescriptors, type TranscriptActionDescriptor } from "./transcript-search-actions.ts";
import type { TranscriptSearchMatch, TranscriptSearchResult } from "./transcript-search-matcher.ts";

export interface TranscriptSearchSnapshot extends ControllerSnapshot {
  readonly kind: "transcript-search";
  readonly sourceRevision: bigint;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly wrap: boolean;
  readonly maxMatches: number;
  readonly maxScanBytes: number;
  readonly windowSize: number;
  readonly result: TranscriptSearchResult;
  readonly matches: readonly TranscriptSearchMatch[];
  readonly activeIndex: number;
  readonly activeMatch: TranscriptSearchMatch | undefined;
  readonly window: TranscriptWindow;
  readonly followTail: boolean;
  readonly actions: readonly TranscriptActionDescriptor[];
}

export interface TranscriptSearchSnapshotInput {
  readonly source: TranscriptSnapshot;
  readonly revision: bigint;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly wrap: boolean;
  readonly maxMatches: number;
  readonly maxScanBytes: number;
  readonly windowSize: number;
  readonly result: TranscriptSearchResult;
  readonly activeIndex: number;
  readonly window: TranscriptWindow;
}

export function makeTranscriptSearchSnapshot({
  source,
  revision,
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
}: TranscriptSearchSnapshotInput): TranscriptSearchSnapshot {
  const safeIndex = activeIndex >= 0 && activeIndex < result.matches.length ? activeIndex : -1;
  const activeMatch = safeIndex < 0 ? undefined : result.matches[safeIndex];
  return Object.freeze({
    kind: "transcript-search" as const,
    revision,
    status: "active" as const,
    sourceRevision: source.revision,
    query,
    caseSensitive,
    wholeWord,
    wrap,
    maxMatches,
    maxScanBytes,
    windowSize,
    result,
    matches: result.matches,
    activeIndex: safeIndex,
    activeMatch,
    window,
    followTail: source.followTail,
    actions: actionDescriptors(query, result, safeIndex, window, source.followTail),
  });
}

export function preserveMatch(
  matches: readonly TranscriptSearchMatch[],
  previous: TranscriptSearchMatch | undefined,
): number {
  if (matches.length === 0) return -1;
  if (previous !== undefined) {
    const index = matches.findIndex(
      (match) =>
        match.entryKey === previous.entryKey &&
        match.start === previous.start &&
        match.end === previous.end,
    );
    if (index >= 0) return index;
  }
  return 0;
}
