import type { SytuiApp } from "../facade-types.ts";
import type { NativeAppliedCommit } from "../host/index.ts";
import { maskedValues, readPage } from "./elements-tree.ts";
import type { ConsoleAppView } from "./port.ts";
import { queryElements } from "./query.ts";
import { screenRecord } from "./screen.ts";
import type { PageSource } from "./sources.ts";
import { cellOf } from "./svg.ts";

/** The size of the page and how it is drawn; zero and null before the first frame. */
function surfaceOf(
  view: ConsoleAppView | null,
  commit: NativeAppliedCommit | null,
): ReturnType<PageSource["surface"]> {
  if (commit === null) return { columns: 0, rows: 0, route: null, cellPixels: null };
  const observed = view?.session()?.terminalObservation?.() ?? null;
  const cell = cellOf({ commit });
  return {
    columns: commit.columns,
    rows: commit.rows,
    route: observed === null ? null : (observed.paintedBackend ?? observed.renderBackend),
    cellPixels: cell === null ? null : [cell.width, cell.height],
  };
}

/** Reads the page of an app when asked; a frame costs nothing but keeping it. */
export function createPageSource(): PageSource {
  let view: ConsoleAppView | null = null;
  let running: SytuiApp<null> | null = null;
  let last: NativeAppliedCommit | null = null;
  return {
    attach: (attached) => {
      view = attached;
    },
    started: (app) => {
      running = app;
    },
    committed: (commit) => {
      last = commit;
    },
    surface: () => surfaceOf(view, last),
    elements: (query) =>
      view === null || last === null
        ? []
        : queryElements(readPage(view, last, running?.styleEnvironment ?? null), query),
    screen: ({ svg }) =>
      view === null || last === null
        ? null
        : screenRecord(readPage(view, last, running?.styleEnvironment ?? null), svg),
    maskedValues: () => (view === null ? [] : maskedValues(view)),
    keepMasked: () => view?.direct.events.fields?.keepHidden(),
    dropMasked: () => view?.direct.events.fields?.dropHidden(),
  };
}
