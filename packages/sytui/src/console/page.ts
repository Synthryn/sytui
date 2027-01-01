import type { NativeAppliedCommit } from "../host/index.ts";
import type { ConsoleAppView } from "./port.ts";
import type { PageSource } from "./sources.ts";

/** The size of the page and how it is drawn; zero and null before the first frame. */
function surfaceOf(
  view: ConsoleAppView | null,
  commit: NativeAppliedCommit | null,
): ReturnType<PageSource["surface"]> {
  if (commit === null) return { columns: 0, rows: 0, route: null, cellPixels: null };
  const observed = view?.session()?.terminalObservation?.() ?? null;
  const cell = commit.geometry?.placements.find(({ pixelBox }) => pixelBox !== undefined)?.pixelBox;
  return {
    columns: commit.columns,
    rows: commit.rows,
    route: observed === null ? null : (observed.paintedBackend ?? observed.renderBackend),
    cellPixels: cell === undefined ? null : [cell.cellWidth, cell.cellHeight],
  };
}

/** Reads the page of an app when asked; a frame costs nothing but keeping it. */
export function createPageSource(): PageSource {
  let view: ConsoleAppView | null = null;
  let last: NativeAppliedCommit | null = null;
  return {
    attach: (attached) => {
      view = attached;
    },
    committed: (commit) => {
      last = commit;
    },
    surface: () => surfaceOf(view, last),
    maskedValues: () => view?.direct.events.fields?.hiddenValues() ?? [],
  };
}
