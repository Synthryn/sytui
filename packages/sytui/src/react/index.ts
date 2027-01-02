import { assertReactCompatibility } from "./compatibility.ts";

assertReactCompatibility();

export {
  useAction,
  useApp,
  useCapabilities,
  useClipboard,
  useOptionalClipboard,
  useFocusRequest,
  useInlineBridge,
  useRenderContext,
} from "./root-context.ts";
export type {
  AppServices,
  InlineScrollback,
  ScrollbackEntry,
  ScrollbackMark,
  ScrollbackSource,
  ScrollbackTarget,
  ReactRootCommittedObserver,
  TerminalReplyRecord,
} from "./root-context.ts";
export type * from "./app-controls.ts";
export { createDirectRoot } from "./direct/reconciler.ts";

export type { DirectRoot, NativeStyleProblem } from "./direct/reconciler.ts";
export type { ComponentTiming } from "./direct/fiber-timings.ts";
export type { DirectStyleEvidence, StyleEvidenceMap } from "./direct/style-evidence.ts";
export { pointerInside, pointOf } from "./direct/pointer-place.ts";
export type { PointerHit, PointerPlace, PointerPoint } from "./direct/pointer-place.ts";
export {
  bindInstanceFocus,
  focusHostOf,
  instanceOfHandle,
  isPointerOver,
  isReachable,
  latestFocusHost,
  pointerPlace,
  publicInstanceOf,
  unbindInstanceFocus,
} from "./direct/public-instance.ts";
export type {
  DirectFocusHost,
  DirectKeyObservation,
  DirectPointerObservation,
  DirectHandle,
  DirectLayoutEvent,
  DirectRect,
  DirectScrollEvent,
  DirectWheelEvent,
  DirectScrollInfo,
  DirectScrollInsets,
  DirectScrollIntoViewOptions,
  DirectScrollPosition,
  ScrollRequestListener,
  ScrollRequestSource,
  ShownElement,
} from "./direct/public-instance.ts";
export { createClassPolicy, IMAGE_FAILED_CODE } from "./direct/classes.ts";
export type { ProgramCompiler } from "./direct/classes.ts";
export type {
  ClassPolicy,
  DirectCommit,
  DirectInputCaret,
  DirectInstance,
  InteractionDelta,
  InteractionGraph,
} from "./direct/contract.ts";
