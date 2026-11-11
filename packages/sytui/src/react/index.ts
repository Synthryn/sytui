import { assertReactCompatibility } from "./compatibility.ts";
import * as React from "react";

assertReactCompatibility();

export {
  useAction,
  useApp,
  useCapabilities,
  useClipboard,
  useFocusRequest,
  useRenderContext,
} from "./root-context.ts";
export type {
  AppControls,
  AppServices,
  ReactCommittedFrame,
  ReactRootCommittedObserver,
} from "./root-context.ts";
export type * from "./app-controls.ts";
export type { ReactPrimitiveHandle, ReactPrimitiveType } from "./host-types.ts";
export { createDirectRoot } from "./direct/reconciler.ts";

export type { DirectRoot, DirectRootOptions, NativeStyleProblem } from "./direct/reconciler.ts";
export type { ComponentTiming } from "./direct/fiber-timings.ts";
export type { DirectStyleEvidence } from "./direct/style-evidence.ts";
export {
  bindInstanceFocus,
  focusHostOf,
  instanceOfHandle,
  latestFocusHost,
  publicInstanceOf,
} from "./direct/public-instance.ts";
export type {
  DirectFocusHost,
  DirectKeyObservation,
  DirectPointerObservation,
  DirectFocusTarget,
  DirectHandle,
  DirectLayoutEvent,
  DirectRect,
  DirectScrollInfo,
} from "./direct/public-instance.ts";
export { UnsupportedClassError, createClassPolicy } from "./direct/classes.ts";
export type {
  ProgramCompileResult,
  ProgramCompiler,
  ProgramIdentity,
  ClassPolicyOptions,
} from "./direct/classes.ts";
export type {
  ClassContext,
  ClassFlush,
  ClassPolicy,
  DirectCommit,
  DirectCommitSource,
  DirectInstance,
  DirectKind,
  InteractionDelta,
  InteractionGraph,
  NodeAllocator,
  TransactionAllocator,
} from "./direct/contract.ts";
export type { JSX } from "../jsx-runtime.ts";
export type { ReactIntrinsicProps } from "../jsx-runtime.ts";
export type { UIActionContext, UIActionHandler } from "../jsx/index.ts";
export const useSyncExternalStore: typeof React.useSyncExternalStore = React.useSyncExternalStore;
