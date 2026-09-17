import { createCellSurface, type CellSurface, type UnicodeProfileId } from "@sytui/core";
import {
  createViewportElement,
  mountCellSurface,
  retainElementUnmount,
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  boundedChildDimension,
  boundedOffset,
  normalizeFrame,
  normalizeScrollback,
  normalizeState,
  resolveSelection,
} from "./terminal-surface-controller.ts";
import {
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  TERMINAL_SURFACE_PROTOCOL,
  type TerminalSurfaceControllerLike,
  type TerminalSurfaceFrame,
  type TerminalSurfaceNativeAdmission,
  type TerminalSurfaceProps,
  type TerminalSurfaceSelection,
  type TerminalSurfaceState,
} from "./terminal-surface-types.ts";
import { ScrollArea, createScrollBarModel } from "./scroll-area.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "./catalogue/shell-policy.ts";
import { FailureState, LoadingState } from "./states.ts";

export {
  TERMINAL_SURFACE_DISCLOSURE,
  TERMINAL_SURFACE_PROTOCOL,
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS,
  MAX_TERMINAL_SURFACE_LINE_LENGTH,
  MAX_TERMINAL_SURFACE_INPUT_BYTES,
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
} from "./terminal-surface-types.ts";
export type {
  TerminalSurfaceControllerOptions,
  TerminalSurfaceControllerLike,
  TerminalSurfaceFrame,
  TerminalSurfaceNativeAdmission,
  TerminalSurfacePoint,
  TerminalSurfaceSelection,
  TerminalSurfaceSize,
  TerminalSurfaceSnapshot,
  TerminalSurfaceState,
  TerminalSurfaceViewport,
  TerminalSurfaceProps,
} from "./terminal-surface-types.ts";
export { TerminalSurfaceController } from "./terminal-surface-controller.ts";

/** Presents a caller-owned child terminal frame through the canonical cell path. */
export const TerminalSurface: CatalogueComponent<TerminalSurfaceProps> = (
  props: TerminalSurfaceProps,
): UIElement => {
  if (!needsViewport(props)) return renderTerminalSurface(withDimensions(props));
  const fallback = renderTerminalSurface(withDimensions(props, DEFAULT_COLUMNS, DEFAULT_ROWS));
  return createViewportElement(
    ({ viewport: liveViewport }) =>
      renderTerminalSurface(withDimensions(props, liveViewport.columns, liveViewport.rows)),
    undefined,
    fallback.key,
    fallback,
  );
};

function renderTerminalSurface(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): UIElement {
  const options = surfaceOptions(props);
  const content = surfaceContent(options);
  const scrollbar = createScrollBarModel({
    contentSize: options.contentRows,
    viewportSize: options.rows,
    offset: options.offsetRow,
    visibility: "auto",
  });
  const bindings = Object.freeze([...(options.bindings ?? []), ...surfaceBindings(options)]);
  const root = ScrollArea({
    ...options.rest,
    children: options.children === undefined ? content : [...content, options.children],
    label: options.label,
    offsetColumn: boundedOffset(options.offsetColumn, options.maxOffsetColumn),
    offsetRow: scrollbar.offset,
    scrollbar,
    bindings: options.unavailable ? disableBindings(bindings) : bindings,
    style: mergeInteraction(
      mergeLayout(options.rest.style, {
        direction: "column",
        width: fraction(1),
        height: cells(options.rows),
        overflow: "scroll",
        overflowX: "scroll",
        overflowY: "scroll",
      }),
      { disabled: options.unavailable, focusable: options.interactive },
    ),
    semantics: surfaceSemantics(options, surfaceValue(options, scrollbar.offset)),
  });
  return options.cleanup === undefined ? root : retainElementUnmount(root, options.cleanup);
}

interface SurfaceOptions {
  readonly children: TerminalSurfaceProps["children"];
  readonly bindings: TerminalSurfaceProps["bindings"];
  readonly frame: TerminalSurfaceFrame | null;
  readonly surface: CellSurface | undefined;
  readonly surfaceFailure: string | undefined;
  readonly nativeAdmission: TerminalSurfaceNativeAdmission | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly scrollback: readonly string[];
  readonly state: TerminalSurfaceState;
  readonly error: string | undefined;
  readonly label: string;
  readonly loadingLabel: string;
  readonly exitedLabel: string;
  readonly errorLabel: string;
  readonly unsupportedLabel: string;
  readonly closedLabel: string;
  readonly disclosure: string;
  readonly columns: number;
  readonly rows: number;
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly selection: TerminalSurfaceSelection | null;
  readonly focused: boolean;
  readonly focusCommandId: string;
  readonly copyCommandId: string;
  readonly captureCommandId: string;
  readonly scrollCommandId: string;
  readonly unavailable: boolean;
  readonly interactive: boolean;
  readonly contentRows: number;
  readonly maxOffsetColumn: number;
  readonly cleanup: (() => void) | undefined;
  readonly inputSupported: boolean;
  readonly resizeSupported: boolean;
  readonly rest: UICommonProps;
}

function surfaceOptions(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): SurfaceOptions {
  const input = surfaceInputs(props);
  const snapshot = input.controller?.snapshot;
  const sourceFrame = snapshot === undefined ? (input.frame ?? null) : snapshot.frame;
  const frame = normalizeFrame(sourceFrame);
  const scrollback = normalizeScrollback(
    snapshot === undefined ? input.scrollback : snapshot.scrollback,
  );
  const label = boundedText(input.label, "terminal");
  const resolution = resolveCellSurface(snapshot?.surface ?? input.surface, frame, label);
  const state = normalizeState(
    input.state ?? input.status ?? snapshot?.state ?? defaultState(frame),
  );
  const effectiveState = resolution.failure === undefined ? state : "unsupported";
  const safeColumns = boundedChildDimension(input.columns, MAX_TERMINAL_SURFACE_COLUMNS);
  const safeRows = boundedChildDimension(input.rows, MAX_TERMINAL_SURFACE_ROWS);
  const offsetColumn = snapshot?.viewport.offsetColumn ?? input.offsetColumn;
  const offsetRow = snapshot?.viewport.offsetRow ?? input.offsetRow;
  const selection = resolveSelection(input.selection ?? snapshot?.selection, frame, scrollback);
  const focused = input.focused ?? snapshot?.focused ?? false;
  const interactive = isInteractive(effectiveState, resolution.frame, resolution.surface);
  const contentRows = Math.max(1, scrollback.length + (resolution.frame?.rows ?? 0));
  const contentColumns = Math.max(1, resolution.frame?.columns ?? safeColumns);
  return {
    children: input.children,
    bindings: input.bindings,
    frame: resolution.frame,
    surface: resolution.surface,
    surfaceFailure: resolution.failure,
    nativeAdmission: resolveNativeAdmission(input.nativeAdmission, snapshot),
    profile: input.profile,
    scrollback,
    state: effectiveState,
    error: input.error,
    label,
    loadingLabel: boundedText(input.loadingLabel, "loading terminal..."),
    exitedLabel: boundedText(input.exitedLabel, "terminal exited"),
    errorLabel: boundedText(input.errorLabel, "terminal unavailable"),
    unsupportedLabel: boundedText(input.unsupportedLabel, "terminal unsupported"),
    closedLabel: boundedText(input.closedLabel, "terminal closed"),
    disclosure: boundedText(input.disclosure, "embedded child terminal"),
    columns: safeColumns,
    rows: safeRows,
    offsetColumn,
    offsetRow,
    selection,
    focused,
    focusCommandId: input.focusCommandId,
    copyCommandId: input.copyCommandId,
    captureCommandId: input.captureCommandId,
    scrollCommandId: input.scrollCommandId,
    unavailable: !interactive,
    interactive,
    contentRows,
    maxOffsetColumn: Math.max(0, contentColumns - safeColumns),
    cleanup: cleanupFor(input.controller, resolution.surface),
    inputSupported: snapshot?.inputSupported ?? false,
    resizeSupported: snapshot?.resizeSupported ?? false,
    rest: input.rest,
  };
}

interface SurfaceInputs {
  readonly children: TerminalSurfaceProps["children"];
  readonly controller: TerminalSurfaceControllerLike | undefined;
  readonly bindings: TerminalSurfaceProps["bindings"];
  readonly frame: TerminalSurfaceFrame | null | undefined;
  readonly surface: CellSurface | undefined;
  readonly scrollback: readonly string[] | undefined;
  readonly state: TerminalSurfaceState | undefined;
  readonly status: TerminalSurfaceState | undefined;
  readonly error: string | undefined;
  readonly label: string;
  readonly loadingLabel: string;
  readonly exitedLabel: string;
  readonly errorLabel: string;
  readonly unsupportedLabel: string;
  readonly closedLabel: string;
  readonly disclosure: string;
  readonly columns: number;
  readonly rows: number;
  readonly offsetColumn: number;
  readonly offsetRow: number;
  readonly selection: TerminalSurfaceProps["selection"];
  readonly focused: boolean | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly nativeAdmission: TerminalSurfaceNativeAdmission | undefined;
  readonly focusCommandId: string;
  readonly copyCommandId: string;
  readonly captureCommandId: string;
  readonly scrollCommandId: string;
  readonly rest: UICommonProps;
}

function surfaceInputs(
  props: TerminalSurfaceProps & { readonly columns: number; readonly rows: number },
): SurfaceInputs {
  const {
    children,
    controller,
    bindings,
    frame,
    surface,
    scrollback,
    state,
    status,
    error,
    label = "terminal",
    loadingLabel = "loading terminal...",
    exitedLabel = "terminal exited",
    errorLabel = "terminal unavailable",
    unsupportedLabel = "terminal unsupported",
    closedLabel = "terminal closed",
    disclosure = "embedded child terminal; rendering remains child-owned and is not migrated or restyled",
    columns,
    rows,
    offsetColumn = 0,
    offsetRow = 0,
    selection,
    focused,
    profile,
    nativeAdmission,
    forceCell: _forceCell,
    focusCommandId = "terminal-surface.focus",
    copyCommandId = "terminal-surface.copy",
    captureCommandId = "terminal-surface.capture",
    scrollCommandId = "terminal-surface.scroll",
    ...rest
  } = props;
  return {
    children,
    controller,
    bindings,
    frame,
    surface,
    scrollback,
    state,
    status,
    error,
    label,
    loadingLabel,
    exitedLabel,
    errorLabel,
    unsupportedLabel,
    closedLabel,
    disclosure,
    columns,
    rows,
    offsetColumn,
    offsetRow,
    selection,
    focused,
    profile,
    nativeAdmission,
    focusCommandId,
    copyCommandId,
    captureCommandId,
    scrollCommandId,
    rest,
  };
}

function resolveCellSurface(
  supplied: CellSurface | undefined,
  frame: TerminalSurfaceFrame | null,
  label: string,
): {
  readonly frame: TerminalSurfaceFrame | null;
  readonly surface: CellSurface | undefined;
  readonly failure: string | undefined;
} {
  if (supplied !== undefined) {
    return supplied.disposed
      ? {
          frame: supplied.frame,
          surface: undefined,
          failure: "the child CellSurface is disposed",
        }
      : { frame: supplied.frame, surface: supplied, failure: undefined };
  }
  if (frame === null) return { frame: null, surface: undefined, failure: undefined };
  const result = createCellSurface({
    alt: label,
    frame,
    protocol: TERMINAL_SURFACE_PROTOCOL,
  });
  return result.ok
    ? { frame: result.value.frame, surface: result.value, failure: undefined }
    : {
        frame,
        surface: undefined,
        failure: "the child CellFrame is unsupported by the canonical cell-surface boundary",
      };
}

function cleanupFor(
  controller: TerminalSurfaceControllerLike | undefined,
  surface: CellSurface | undefined,
): (() => void) | undefined {
  if (controller?.unmount !== undefined) return () => void controller.unmount?.();
  if (surface === undefined) return undefined;
  return () => {
    const result = surface.dispose();
    if (!result.ok) {
      throw new Error(`terminal surface child cleanup failed: ${result.error.code}`, {
        cause: result.error,
      });
    }
  };
}

function resolveNativeAdmission(
  prop: TerminalSurfaceNativeAdmission | undefined,
  snapshot: TerminalSurfaceControllerLike["snapshot"] | undefined,
): TerminalSurfaceNativeAdmission | undefined {
  return prop ?? snapshot?.nativeAdmission;
}

function surfaceContent(options: SurfaceOptions): readonly UIElement[] {
  if (!options.interactive || options.surface === undefined) {
    const state = statusChild(options);
    return state === undefined ? [] : [state];
  }
  const rows = options.scrollback.map((text, row) => textRow(text, row, options.selection));
  rows.push(
    mountCellSurface(options.surface, {
      nativeAdmission: options.nativeAdmission,
      profile: options.profile,
      fallback: NativeText({ text: options.label }),
    }),
  );
  return Object.freeze(rows);
}

function textRow(text: string, row: number, selection: TerminalSurfaceSelection | null): UIElement {
  return NativeView(
    cleanProps({
      children: NativeText({ text }),
      label: `terminal scrollback row ${String(row + 1)}`,
      style: {
        layout: {
          direction: "row",
          width: cells(Math.max(1, text.length)),
          height: cells(1),
          overflow: "clip",
        },
      },
      semantics: {
        role: "row",
        name: `terminal scrollback row ${String(row + 1)}`,
        value: text,
        state: { selected: selectedRow(selection, row) },
      },
    }),
  );
}

function selectedRow(selection: TerminalSurfaceSelection | null, row: number): boolean {
  if (selection === null) return false;
  const start = Math.min(selection.anchor.row, selection.extent.row);
  const end = Math.max(selection.anchor.row, selection.extent.row);
  return row >= start && row <= end;
}

function statusChild(options: SurfaceOptions): UIElement | undefined {
  if (options.state === "running" && options.frame === null) {
    return LoadingState({ message: options.loadingLabel });
  }
  if (options.state === "loading") return LoadingState({ message: options.loadingLabel });
  if (options.state === "failed")
    return FailureState({ message: options.error ?? options.errorLabel });
  if (options.surfaceFailure !== undefined) return NativeText({ text: options.surfaceFailure });
  if (options.state === "exited") return NativeText({ text: options.exitedLabel });
  if (options.state === "unsupported") return NativeText({ text: options.unsupportedLabel });
  if (options.state === "closed") return NativeText({ text: options.closedLabel });
  return undefined;
}

function surfaceBindings(
  options: SurfaceOptions,
): readonly ReturnType<typeof createActionBinding>[] {
  const disabled = options.unavailable;
  return Object.freeze([
    createActionBinding({
      commandId: options.scrollCommandId,
      title: `scroll ${options.label}`,
      disabled,
      keyboardRoutes: ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].map((key) => ({
        keys: [key],
      })),
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
    createActionBinding({
      commandId: options.focusCommandId,
      title: `focus ${options.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
    createActionBinding({
      commandId: options.copyCommandId,
      title: `copy ${options.label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Control+Shift+C"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: options.captureCommandId,
      title: `capture ${options.label} pointer`,
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    }),
  ]);
}

function surfaceSemantics(options: SurfaceOptions, value: string): UISemantics {
  const cursor = options.frame?.cursor;
  const cursorText =
    cursor === null || cursor === undefined
      ? "cursor unavailable"
      : `cursor ${String(cursor.column)},${String(cursor.row)}${cursor.visible ? " visible" : " hidden"}`;
  const status = `${options.state}; ${options.frame?.columns ?? 0}x${options.frame?.rows ?? 0}; ${String(options.scrollback.length)} scrollback rows; ${cursorText}${options.focused ? "; focused" : ""}${options.surfaceFailure === undefined ? "" : `; ${options.surfaceFailure}`}`;
  const capabilities = `input ${options.inputSupported ? "available" : "unsupported"}; resize ${options.resizeSupported ? "available" : "unsupported"}`;
  return withRole(
    {
      ...options.rest.semantics,
      name: options.rest.semantics?.name ?? options.label,
      value: options.rest.semantics?.value ?? value,
      description:
        options.rest.semantics?.description ?? `${options.disclosure}; ${status}; ${capabilities}`,
      state: {
        ...options.rest.semantics?.state,
        disabled: options.unavailable,
        selected: options.selection !== null,
      },
      live: options.rest.semantics?.live ?? (options.state === "failed" ? "assertive" : "off"),
    },
    "region",
    options.label,
  );
}

function surfaceValue(options: SurfaceOptions, offsetRow: number): string {
  return `${options.state} ${options.frame?.columns ?? 0}x${options.frame?.rows ?? 0} at row ${String(offsetRow)}${options.scrollback.length > 0 ? ` with ${String(options.scrollback.length)} scrollback rows` : ""}${options.focused ? " focused" : ""}`;
}

function needsViewport(props: TerminalSurfaceProps): boolean {
  return (
    props.columns === undefined ||
    props.columns === "auto" ||
    props.rows === undefined ||
    props.rows === "auto"
  );
}

function withDimensions(
  props: TerminalSurfaceProps,
  columns: number = DEFAULT_COLUMNS,
  rows: number = DEFAULT_ROWS,
): TerminalSurfaceProps & { readonly columns: number; readonly rows: number } {
  return {
    ...props,
    columns: explicitDimension(props.columns, columns),
    rows: explicitDimension(props.rows, rows),
  };
}

function explicitDimension(value: number | "auto" | undefined, fallback: number): number {
  return value === undefined || value === "auto" ? fallback : value;
}

function defaultState(frame: TerminalSurfaceFrame | null): TerminalSurfaceState {
  return frame === null ? "loading" : "running";
}

function isInteractive(
  state: TerminalSurfaceState,
  frame: TerminalSurfaceFrame | null,
  surface: CellSurface | undefined,
): boolean {
  return surface !== undefined && frame !== null && (state === "running" || state === "exited");
}

function boundedText(value: string, fallback: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return fallback;
  return value.length <= 16_384 ? value : value.slice(0, 16_384);
}
