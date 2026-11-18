import { type ControllerDispatch, type ControllerResult } from "./shared.ts";
import type { TranscriptWindow } from "./transcript.ts";
import type { TranscriptSearchResult } from "./transcript-search-matcher.ts";
import type { TranscriptSearchSnapshot } from "./transcript-search-snapshot.ts";
import { success } from "../runtime/result.ts";

export type TranscriptActionId =
  | "transcript.search.next"
  | "transcript.search.previous"
  | "transcript.search.first"
  | "transcript.search.last"
  | "transcript.search.clear"
  | "transcript.search.select"
  | "transcript.search.toggle-case"
  | "transcript.search.toggle-word"
  | "transcript.search.toggle-wrap"
  | "transcript.history.older"
  | "transcript.history.newer"
  | "transcript.follow-tail";

/** Declarative keyboard/pointer parity for a transcript command palette. */
export interface TranscriptActionDescriptor {
  readonly id: TranscriptActionId;
  readonly label: string;
  readonly shortcut?: string;
  readonly enabled: boolean;
}

export function actionDescriptors(
  query: string,
  result: TranscriptSearchResult,
  activeIndex: number,
  window: TranscriptWindow,
  followTail: boolean,
): readonly TranscriptActionDescriptor[] {
  return Object.freeze([
    action("transcript.search.next", "next match", "Enter", result.matches.length > 0),
    action(
      "transcript.search.previous",
      "previous match",
      "Shift+Enter",
      result.matches.length > 0,
    ),
    action("transcript.search.first", "first match", undefined, result.matches.length > 0),
    action("transcript.search.last", "last match", undefined, result.matches.length > 0),
    action("transcript.search.clear", "clear search", "Escape", query.length > 0),
    action("transcript.search.select", "select match", undefined, activeIndex >= 0),
    action("transcript.search.toggle-case", "toggle case", undefined, true),
    action("transcript.search.toggle-word", "toggle whole word", undefined, true),
    action("transcript.search.toggle-wrap", "toggle wrap", undefined, true),
    action("transcript.history.older", "older entries", "PageUp", window.hasEarlier),
    action("transcript.history.newer", "newer entries", "PageDown", window.hasLater),
    action("transcript.follow-tail", "follow tail", "End", !followTail),
  ]);
}

export function searchDispatch(
  commandId: string,
  before: TranscriptSearchSnapshot,
  snapshot: TranscriptSearchSnapshot,
): ControllerResult<ControllerDispatch<TranscriptSearchSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated: false,
      snapshot,
    }),
  );
}

function action(
  id: TranscriptActionId,
  label: string,
  shortcut: string | undefined,
  enabled: boolean,
): TranscriptActionDescriptor {
  return Object.freeze({
    id,
    label,
    ...(shortcut === undefined ? {} : { shortcut }),
    enabled,
  });
}
