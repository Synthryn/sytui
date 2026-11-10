import { createElementFallback as createJSXElement } from "@sytui/jsx";
import type * as PublicTypes from "./public-types.ts";
import { adaptPublicPromise } from "./error-boundary.ts";
import {
  DEFAULT_FOOTER_HEIGHT,
  DEFAULT_RESOURCE_PROFILE,
  type SytuiRenderOptions,
  type SytuiRenderRoot,
} from "./facade-types.ts";
import { projectCellFrame } from "./cell-frame-projection.ts";
import { createSytuiRenderRootWithProvider } from "./host-app.ts";

export type * from "./public-types.ts";
export type * from "./capabilities.ts";
export * from "./adapters.ts";

export {
  compileKeymap,
  defineKeymap,
  formatCommandConflict,
  formatCanonicalKeySequence,
  formatKeySequence,
  formatKeySignature,
  parseKeySequence,
} from "./keymap.ts";

export { cx } from "./class-names.ts";

export function createElement(
  type: PublicTypes.SytuiUIElementKind | ((...args: never[]) => PublicTypes.UIElement),
  props: Readonly<object> | null = {},
  ...children: PublicTypes.UIChild[]
): PublicTypes.UIElement {
  if (typeof type === "function") return createJSXElement(type, props, ...children);
  return createJSXElement(type, props, ...children);
}

export {
  SytuiAppError,
  formatSytuiError,
  isSytuiError,
  type SytuiAppErrorOptions,
  type SytuiError,
} from "./errors.ts";

export * from "./error-diagnostics.ts";

export type {
  SytuiActionHandlers,
  SytuiActionPolicy,
  SytuiInputClipboardCapability,
  SytuiInputClipboard,
  SytuiInputClipboardOperationOptions,
  SytuiInputClipboardReadReceipt,
  SytuiInputClipboardResult,
  SytuiInputClipboardWriteReceipt,
  SytuiInputBinding,
  SytuiInputClipboardWriter,
  SytuiTextInputController,
} from "./input-binding.ts";
export {
  attachInput,
  createInputAttachment,
  createInputRef,
  type SytuiInputAttachment,
  type SytuiInputAttachmentController,
  type SytuiInputAttachmentOptions,
} from "./input-attachment.ts";
export * from "./theme.ts";
export { ThemeProvider, useThemeScope } from "./theme-provider/index.ts";
export * from "./components/index.ts";
export type { ThemeProviderProps, ThemeVariables } from "./theme-provider/index.ts";

export { DEFAULT_RESOURCE_PROFILE };
export { DEFAULT_FOOTER_HEIGHT };
export type * from "./facade-types.ts";
export {
  createSourceScheduler,
  createSourceTransactionScheduler,
  type SourceTransaction,
  type SourceTransactionScheduler,
  type SytuiSourceSchedulerOptions,
} from "./source-scheduler.ts";

/**
 * Create the canonical renderer bridge for one terminal app instance.
 *
 * Each root is lowered to semantic metadata through `@sytui/jsx`; native
 * reconciliation owns layout, visual frame construction, and terminal bytes.
 */
export function createSytuiRenderRoot(options: SytuiRenderOptions = {}): SytuiRenderRoot {
  return createSytuiRenderRootWithProvider(options, () => options.styleEnvironment);
}

/** Project one public element through the production native cell-frame path. */
export function projectSytuiCellFrame(
  element: PublicTypes.UIElement,
  options: PublicTypes.SytuiCellFrameProjectionOptions,
): Promise<PublicTypes.SytuiCellFrame> {
  return adaptPublicPromise(
    projectCellFrame(element, options, { createRenderRoot: createSytuiRenderRoot }),
  );
}

/** Project one bounded rendered-row window through the production CellFrame path. */
export function projectSytuiCellFrameWindow(
  input: PublicTypes.SytuiCellFrameWindowInput,
  options: PublicTypes.SytuiCellFrameProjectionOptions,
): Promise<PublicTypes.SytuiCellFrameWindow> {
  return adaptPublicPromise(
    (async () => {
      const window = boundedCellFrameWindowInput(input);
      if (
        options.viewport.columns !== window.viewport.columns ||
        options.viewport.rows !== window.viewport.rows
      ) {
        throw new RangeError("projection viewport must match the Markdown window viewport");
      }
      const frame = await projectCellFrame(window.element, options, {
        createRenderRoot: createSytuiRenderRoot,
      });
      return Object.freeze({
        frame,
        viewport: window.viewport,
        totalRows: window.totalRows,
        start: window.start,
        end: window.end,
        hasEarlier: window.hasEarlier,
        hasLater: window.hasLater,
        continuation: window.continuation,
      });
    })(),
  );
}

function boundedCellFrameWindowInput(input: unknown): PublicTypes.SytuiCellFrameWindowInput {
  if (!isRecord(input)) {
    throw new TypeError("cell-frame window must be an object");
  }
  const element = input.element;
  const totalRows = input.totalRows;
  const viewport = input.viewport;
  const start = input.start;
  const end = input.end;
  if (
    !isPublicUIElement(element) ||
    !isBoundedWindowNumber(totalRows) ||
    !isBoundedWindowNumber(start) ||
    !isBoundedWindowNumber(end) ||
    !isViewportEvidence(viewport) ||
    start > end ||
    end > totalRows
  ) {
    throw new TypeError("cell-frame window must contain an ordered bounded row range");
  }
  const hasEarlier = start > 0;
  const hasLater = end < totalRows;
  return Object.freeze({
    element,
    viewport,
    totalRows,
    start,
    end,
    hasEarlier,
    hasLater,
    continuation: Object.freeze({ before: hasEarlier, after: hasLater }),
  });
}

function isBoundedWindowNumber(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPublicUIElement(value: unknown): value is PublicTypes.UIElement {
  if (!isRecord(value)) return false;
  const kind = value.kind;
  const key = value.key;
  const props = value.props;
  const children = value.children;
  return (
    isPublicUIElementKind(kind) &&
    (typeof key === "string" || key === null) &&
    props !== null &&
    typeof props === "object" &&
    !Array.isArray(props) &&
    Array.isArray(children)
  );
}

function isPublicUIElementKind(value: unknown): value is PublicTypes.SytuiUIElementKind {
  return (
    value === "custom-surface" ||
    value === "fragment" ||
    value === "input" ||
    value === "overlay" ||
    value === "portal" ||
    value === "scroll-area" ||
    value === "text" ||
    value === "view"
  );
}

function isViewportEvidence(
  value: unknown,
): value is Readonly<{ readonly columns: number; readonly rows: number }> {
  if (!isRecord(value)) return false;
  const columns = value.columns;
  const rows = value.rows;
  return isBoundedWindowNumber(columns) && isBoundedWindowNumber(rows) && columns > 0 && rows > 0;
}
export { run, getResolvedConfig, type RunOptions, type SytuiHandle } from "./react-app.ts";
export { defineConfig } from "./config/index.ts";
export type * from "./config/types.ts";
