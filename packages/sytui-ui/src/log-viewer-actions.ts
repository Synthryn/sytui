import type { SelectionController } from "@sytui/controllers";
import type { UICommonProps, UISemantics } from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import type { LogViewerSelection } from "./log-viewer-model.ts";
import type { LogViewerStatus } from "./log-viewer.ts";
import type { LogSearchSpec, PhysicalLogLine } from "./log-viewer-filtering.ts";
import {
  LOG_VIEWER_SEARCH_TRUNCATION_MARKER,
  MAX_LOG_VIEWER_LABEL_LENGTH,
  MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH,
  boundedText,
} from "./log-viewer-validation.ts";

export function resolveLogSelection(
  selection: LogViewerSelection | SelectionController | undefined,
  direct: LogViewerSelection,
): LogViewerSelection | undefined {
  const state =
    selection === undefined ? undefined : "snapshot" in selection ? selection.snapshot : selection;
  if (state === undefined) {
    return Object.values(direct).some((value) => value !== undefined) ? direct : undefined;
  }
  return {
    activeId: state.activeId ?? direct.activeId,
    focusedId: state.focusedId ?? direct.focusedId,
    selectedId: state.selectedId ?? direct.selectedId,
    selectedIds: state.selectedIds ?? direct.selectedIds,
    selectionAnchorId: state.selectionAnchorId ?? direct.selectionAnchorId,
  };
}

export function isLogSelected(
  line: PhysicalLogLine,
  selection: LogViewerSelection | undefined,
): boolean {
  if (selection === undefined) return false;
  const ids =
    selection.selectedIds ?? (selection.selectedId === undefined ? [] : [selection.selectedId]);
  return ids.some((id) => String(id) === String(line.id) || String(id) === String(line.recordId));
}

export function logSemantics(
  source: UISemantics | undefined,
  label: string,
  count: number,
  semanticCount: string,
  status: LogViewerStatus,
  followTail: boolean,
  paused: boolean,
  overflowed: boolean,
  search: LogSearchSpec,
  disabled: boolean,
): UISemantics {
  const value =
    search.value.length === 0
      ? `${semanticCount} ${count === 1 ? "entry" : "entries"}`
      : `${semanticCount} matching ${semanticCount === "1" ? "entry" : "entries"} of ${String(count)}`;
  const searchDescription =
    search.value.length === 0
      ? undefined
      : `${search.truncated ? `${LOG_VIEWER_SEARCH_TRUNCATION_MARKER}; ` : ""}searching for ${search.value}`;
  return {
    ...source,
    role: "log",
    name: boundedText(source?.name, MAX_LOG_VIEWER_LABEL_LENGTH, label),
    value: boundedText(source?.value, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, value),
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ??
      [
        ...(searchDescription === undefined ? [] : [searchDescription]),
        ...(paused ? ["paused"] : []),
        followTail ? "following tail" : "scroll position retained",
        ...(overflowed ? ["older entries omitted"] : []),
      ].join("; "),
  };
}

function logNavigationBindings(
  label: string,
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return Object.freeze([
    createActionBinding({
      commandId: "log.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-previous",
      title: `page up ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageUp"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-next",
      title: `page down ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageDown"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["End"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ]);
}

export function logBindings(
  navigation: boolean,
  label: string,
  disabled: boolean,
  source: UICommonProps["bindings"],
): UICommonProps["bindings"] {
  const navigationBindings = navigation ? logNavigationBindings(label, disabled) : [];
  if (source === undefined && navigationBindings.length === 0) return undefined;
  return [...(source ?? []), ...navigationBindings];
}
