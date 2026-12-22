export { TextInputController, type TextInputSnapshot } from "./text-input.ts";
export { graphemeSegments, graphemeMetrics } from "./text-input-graphemes.ts";
export { lineRanges } from "./text-input-navigation.ts";
export { TextSelectionController, type TextSelectionFrame } from "./text-selection.ts";
export type {
  ClipboardErrorCode,
  ClipboardOperationOptions,
  ClipboardReadReceipt,
  ClipboardRoute,
  ClipboardResult,
  ClipboardWriteReceipt,
} from "./clipboard-snapshot.ts";
export type { ControllerDispatch, ControllerInput } from "./shared.ts";
