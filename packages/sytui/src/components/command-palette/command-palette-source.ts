import { useEffect, useMemo, useState } from "react";
import { startTimer, type Timer } from "../../runtime/timers.ts";
import { fuzzyMatch } from "./fuzzy.ts";

/** One command, file, session or any other result the palette can run. */
export interface CommandPaletteItem {
  /** Unique within its source. */
  readonly id: string;
  /** The text matched against the query and drawn as the result. */
  readonly label: string;
  /** The group title; default: the source's `title`. Items sharing a title share a group. */
  readonly group?: string;
  /** Text after the label; not matched against the query. */
  readonly description?: string;
  /** The key binding hint drawn as a chip, `Ctrl+K`. */
  readonly shortcut?: string;
  /** Who contributed the item, drawn after the label. */
  readonly owner?: string;
  /** Extra words the query may match without being drawn. */
  readonly keywords?: string;
  readonly isDisabled?: boolean;
}

export type CommandPaletteItems = readonly CommandPaletteItem[];

/** A set of results: a list the palette ranks, or a function the palette asks on each query. */
export interface CommandPaletteSource {
  /** Unique among the sources; it scopes the item ids. */
  readonly id: string;
  /** The title of the group the source's items are drawn under. */
  readonly title?: string;
  /**
   * Items the palette fuzzy-matches and ranks itself; or a function of the query that returns
   * them, synchronously or as a promise. The items a function returns are drawn in that order
   * unfiltered: the source does its own matching. A request is cancelled through `signal` when
   * the query changes or the palette closes.
   */
  readonly items:
    | CommandPaletteItems
    | ((query: string, signal: AbortSignal) => CommandPaletteItems | Promise<CommandPaletteItems>);
  /** Milliseconds the query must rest before a function source is asked. Default 0. */
  readonly debounce?: number;
}

export interface Result {
  readonly key: string;
  readonly item: CommandPaletteItem;
  readonly source: CommandPaletteSource;
  readonly positions: readonly number[];
}

export interface Group {
  readonly title: string;
  readonly results: Result[];
}

/** What a source's function last returned for the current query. */
export type Loaded =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly items: CommandPaletteItems }
  | { readonly state: "failed" };

const keyOf = (source: CommandPaletteSource, item: CommandPaletteItem): string =>
  `${String(source.id.length)}:${source.id}:${item.id}`;

const HIDDEN_MATCH_PENALTY = 1000;

/** Static items matching `query`, best first; every item in its own order for an empty query. */
function rankStatic(
  source: CommandPaletteSource,
  items: CommandPaletteItems,
  query: string,
): Result[] {
  const ranked: { result: Result; score: number }[] = [];
  for (const item of items) {
    const label = fuzzyMatch(query, item.label);
    const extra =
      label === null ? fuzzyMatch(query, `${item.keywords ?? ""} ${item.owner ?? ""}`) : null;
    const hit = label ?? extra;
    if (hit === null) continue;
    ranked.push({
      result: {
        key: keyOf(source, item),
        item,
        source,
        positions: label === null ? [] : label.positions,
      },
      // A match only in the hidden words ranks below any match in the label.
      score: label === null ? hit.score - HIDDEN_MATCH_PENALTY : hit.score,
    });
  }
  if (query !== "") ranked.sort((a, b) => b.score - a.score);
  return ranked.map((entry) => entry.result);
}

type Settle = (id: string, value: Loaded) => void;

/** Asks one function source about `query`: a list settles at once, a promise after it resolves. */
function ask(
  id: string,
  fetch: (query: string, signal: AbortSignal) => CommandPaletteItems | Promise<CommandPaletteItems>,
  query: string,
  signal: AbortSignal,
  settle: Settle,
): void {
  let answer: CommandPaletteItems | Promise<CommandPaletteItems>;
  try {
    answer = fetch(query, signal);
  } catch {
    settle(id, { state: "failed" });
    return;
  }
  if (!(answer instanceof Promise)) {
    settle(id, { state: "ready", items: answer });
    return;
  }
  settle(id, { state: "loading" });
  void answer
    .then((items) => settle(id, { state: "ready", items }))
    .catch(() => settle(id, { state: "failed" }));
}

/**
 * What each function source answered for the current query. Each is asked again on every query;
 * `signal` drops a stale answer.
 */
export function useLoaded(
  sources: readonly CommandPaletteSource[],
  query: string,
): ReadonlyMap<string, Loaded> {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Loaded>>(new Map());
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const settle: Settle = (id, value) => {
      if (!signal.aborted) setLoaded((now) => new Map(now).set(id, value));
    };
    const timers: Timer[] = [];
    for (const source of sources) {
      const { id, items, debounce = 0 } = source;
      if (typeof items !== "function") continue;
      if (debounce <= 0) ask(id, items, query, signal, settle);
      else {
        settle(id, { state: "loading" });
        timers.push(startTimer(() => ask(id, items, query, signal, settle), debounce));
      }
    }
    return () => {
      controller.abort();
      for (const timer of timers) timer.cancel();
    };
  }, [sources, query]);
  return loaded;
}

/** How many of each list to show: one each in turn, so that no long list crowds out the others. */
function shares(lists: readonly (readonly Result[])[], limit: number): number[] {
  const taken = lists.map(() => 0);
  let left = limit;
  for (let round = 0; left > 0 && lists.some((list) => list.length > round); round += 1) {
    for (const [index, list] of lists.entries()) {
      if (left === 0 || list.length <= round) continue;
      taken[index] = round + 1;
      left -= 1;
    }
  }
  return taken;
}

/** The results of every source, grouped by title in source order, at most `maxResults` in all. */
export function useGroups(
  sources: readonly CommandPaletteSource[],
  loaded: ReadonlyMap<string, Loaded>,
  query: string,
  maxResults: number,
): Group[] {
  return useMemo(() => {
    const byTitle = new Map<string, Group>();
    const lists = sources.map((source): Result[] => {
      const state = loaded.get(source.id);
      if (typeof source.items !== "function") return rankStatic(source, source.items, query);
      if (state?.state !== "ready") return [];
      return state.items.map((item) => ({
        key: keyOf(source, item),
        item,
        source,
        positions: [],
      }));
    });
    const taken = shares(lists, maxResults);
    for (const [index, list] of lists.entries()) {
      for (const result of list.slice(0, taken[index])) {
        const title = result.item.group ?? sources[index]?.title ?? "";
        const group = byTitle.get(title) ?? { title, results: [] };
        byTitle.set(title, group);
        group.results.push(result);
      }
    }
    return [...byTitle.values()];
  }, [sources, loaded, query, maxResults]);
}
