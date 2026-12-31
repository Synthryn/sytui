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
export { cn } from "./jsx/class-names.ts";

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
export * from "./theme.ts";
export { accessibility } from "./core/accessibility.ts";
export { ThemeProvider, useThemeScope } from "./theme-provider/index.ts";
export * from "./components/index.ts";
export type { SpacingDensity, ThemeProviderProps, ThemeVariables } from "./theme-provider/index.ts";

export { DEFAULT_FOOTER_HEIGHT, DEFAULT_RESOURCE_PROFILE } from "./facade-types.ts";
export type * from "./facade-types.ts";
export {
  createSourceScheduler,
  createSourceTransactionScheduler,
  type SourceTransaction,
  type SourceTransactionScheduler,
  type SytuiSourceSchedulerOptions,
} from "./source-scheduler.ts";

export { run, type RunOptions, type SytuiHandle } from "./react-app.ts";
export { detectEnvironment } from "./terminal-services/environment.ts";
export { parsePastedPaths } from "./terminal-services/pasted-paths.ts";
export { terminalSafe } from "./terminal-services/terminal-safe.ts";
export {
  useAction,
  useApp,
  useCapabilities,
  useClipboard,
  useEnvironment,
  useFocusRequest,
  useNotify,
  usePixelLayout,
  useRenderContext,
  useProgramStatusSupport,
  useTerminalColors,
  useTerminalProgress,
  useTerminalTitle,
} from "./react/root-context.ts";
export type { AppControls, AppServices, ScrollbackMark } from "./react/root-context.ts";
/** The key of a collection's item and the set a `selectedKeys` prop holds. */
export type { Key, Selection } from "react-stately";
export type {
  DirectInputCutEvent,
  DirectKeyEvent,
  DirectModifierKeys,
  DirectPasteEvent,
  DirectPointerEvent,
  DirectStateEvent,
} from "./direct-event-types.ts";
export type { InputModifier } from "./host/input-types.ts";
export type {
  DirectFocusOptions,
  DirectHandle,
  DirectLayoutEvent,
  DirectRect,
  DirectScrollEvent,
  DirectWheelEvent,
  DirectScrollInsets,
  DirectScrollIntoViewOptions,
  DirectScrollPosition,
  DirectScrollToOptions,
} from "./react/direct/public-instance.ts";
export type { AppTailwindOptions } from "./tailwind/compiler.ts";
export { compileTailwindSnapshot, tailwindSnapshotKey } from "./tailwind/snapshot-compile.ts";
export { parseTailwindSnapshot, type TailwindSnapshot } from "./tailwind/snapshot.ts";
export { defineConfig } from "./config/index.ts";
export type * from "./config/types.ts";
