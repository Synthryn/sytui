export { CellFallback } from "./cell-fallback.ts";
export { validatePropertyValue } from "./mutation-value-slice.ts";
export * from "./types.ts";
export { MountedApp, NodeHandle, mount, tryMount } from "./mount.ts";
export type {
  AppSource,
  MountError,
  MountListener,
  MountMeasurement,
  MountOptions,
  MountRequest,
  MountResult,
  MountedSnapshot,
} from "./types.ts";
export { actionIdForKey } from "./action-key.ts";
export { retainElementActionResolver } from "./element-actions.ts";
export { semanticStyleState } from "./semantic.ts";

export {
  CustomSurface,
  CustomPaint,
  Fragment,
  Input,
  Overlay,
  Portal,
  ScrollArea,
  Text,
  View,
  createCustomPaintElement,
  createElement,
  createElementFallback,
  createViewportElement,
  jsx,
  jsxDEV,
  jsxs,
  resolveViewportElement,
  resolveViewportTree,
  mountCustomPaint,
} from "./elements.ts";
export {
  createCustomPaintReference,
  clearCustomPaintReferences,
  customPaintReferenceForValue,
  customPaintReference,
  customPaintReferenceFor,
  customPaintValueFor,
  customPaintValueForReference,
  releaseCustomPaintReference,
  snapshotCustomPaintNode,
} from "./custom-paint.ts";
export { MAX_CUSTOM_PAINT_REFERENCES } from "./custom-paint.ts";
export type { CustomPaintReference, CustomPaintProps } from "./custom-paint-types.ts";
export type { ViewportElementFactory } from "./elements.ts";
export { mountCustomSurface } from "./custom-surface-mount.ts";
export type { CustomSurfaceHitBinding, CustomSurfaceMountOptions } from "./custom-surface-mount.ts";
export { mountCellSurface } from "./cell-surface.ts";
export {
  copyElementLifecycleMetadata,
  disposeElementLifecycle,
  elementLifecycleMetadataFor,
  retainElementLifecycle,
  retainElementUnmount,
} from "./element-lifecycle.ts";
export type { UIElementLifecycleMetadata } from "./element-lifecycle.ts";
export { StyleRetention, StyleRetentionError } from "./style-retention.ts";
export type { StyleRetentionOptions } from "./style-retention.ts";
export type {
  CellSurface,
  CellSurfaceBounds,
  CellSurfaceCursor,
  CellSurfaceFrame,
  CellSurfaceOptions,
  CustomSurfaceCell,
  CustomSurfaceContent,
  CustomSurfaceDisposalReceipt,
  CustomSurfaceLimits,
  CustomSurfaceNativeEvidence,
  CustomSurfaceNativeSpan,
  CustomSurfaceOptions,
  CustomSurfacePoint,
  CustomSurfaceRect,
  CustomSurfaceRenderContext,
  CustomSurfaceRenderDescriptor,
  CustomSurfaceRenderOptions,
  CustomSurfaceRenderResult,
  CustomSurfaceRenderedCell,
  CustomSurfaceRenderedRun,
  CustomSurfaceResolvedStyle,
  CustomSurfaceRun,
  CustomSurfaceSemanticContent,
  CustomSurfaceSnapshot,
  CustomSurfaceSnapshotMap,
  CustomSurfaceStyle,
} from "@sytui/core";
export { lowerSemanticTree, lowerSemanticTreeWithMetadata } from "./semantic.ts";
export { collectSceneNodeIds } from "./semantic-identifiers.ts";
export { projectNativeTree } from "./semantic-native.ts";
export {
  buildNativeOverlayPlan,
  normalizeNativeOverlayGeometry,
  resolveNativeElement,
} from "./native-overlay.ts";
export type {
  NativeOverlayAdmission,
  NativeOverlayDescriptor,
  NativeOverlayGeometry,
  NativeOverlayGeometryHitRegion,
  NativeOverlayGeometryPlacement,
  NativeOverlayGeometryRect,
  NativeOverlayGeometryScroll,
  NativeOverlayGeometrySize,
  NativeOverlayGeometryTarget,
  NativeOverlayGeometryWitness,
  NativeOverlayNaturalCommit,
  NativeOverlayPlan,
  NativeOverlayRequest,
} from "./native-overlay.ts";
export type { InputSelection, InputSelectionViewport } from "./input-selection.ts";
export type { SemanticProjection, SemanticProjectionOptions } from "./semantic.ts";
export { semanticArtifactsForScene } from "./semantic-artifacts.ts";
export type { SemanticArtifacts } from "./semantic-artifacts.ts";
export {
  copyInputControllerMetadata,
  inputControllerMetadataFor,
  retainInputController,
  retainInputControllerMetadata,
} from "./input-controller.ts";
export type { UIInputControllerMetadata } from "./input-controller.ts";
export {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SliceMutationError,
  SLICE_MAX_BATCH_BYTES,
  SLICE_MAX_BYTES,
  SLICE_MAX_CUSTOM_PAINT_DIMENSION,
  SLICE_MAX_CUSTOM_PAINT_ID_BYTES,
  SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS,
  SLICE_MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
  SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
  SLICE_MAX_RECORDS,
  SLICE_MAX_STYLE_PARAMETER_SLOTS,
  SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES,
  SLICE_MAX_TEXT_BYTES,
  SLICE_MUTATION_HEADER_BYTES,
  SLICE_MUTATION_MAGIC,
  SLICE_MUTATION_TAGS,
  SLICE_PROTOCOL_REVISION,
  SLICE_STYLE_PARAMETER_VALUE_TAGS,
} from "./mutation-slice.ts";
export type {
  SliceHandle,
  SliceCustomPaintCellFallback,
  SliceCustomPaintColor,
  SliceCustomPaintFallback,
  SliceCustomPaintNodeValue,
  SliceCustomPaintPathCommand,
  SliceCustomPaintPayload,
  SliceCustomPaintPoint,
  SliceCustomPaintRect,
  SliceCustomPaintSemanticRole,
  SliceCustomPaintSemantics,
  SliceMutation,
  SliceMutationBatch,
  SliceMutationErrorCode,
  SlicePropertyValue,
  SliceRevision,
  SliceStyleParameterId,
  SliceStyleParameterLength,
  SliceStyleParameterValue,
} from "./mutation-slice.ts";
export {
  createStyleParameterHandle,
  setStyleParameters,
  styleParameterMutation,
} from "./style-variables.ts";
export type {
  StyleParameterBatchResult,
  StyleParameterDescriptor,
  StyleParameterHandle,
  StyleParameterKind,
  StyleParameterMutation,
  StyleParameterSchema,
  StyleParameterValue,
  StyleParameterValueForSchema,
} from "./style-variables.ts";
export { HostIdentityError, HostIdentityReconciler } from "./host-identity.ts";
export type {
  MutationTransactionAllocator,
  NativeMotionCancelIntent,
  NativeMotionIntent,
  NativeMotionStartIntent,
} from "./native-motion-intent.ts";
export type {
  HostIdentityErrorCode,
  HostIdentityErrorEvent,
  HostIdentityLifecycle,
  HostIdentityLifecycleEvent,
  HostIdentityLifecyclePhase,
  HostIdentityOptions,
  HostIdentityResult,
  HostIdentityStats,
  LifecycleMotionSettlement,
  ResolvedLifecycleMotion,
  ResolvedLifecycleMotionPhase,
} from "./host-identity.ts";
export { createComponentReconciler, IncrementalComponentReconciler } from "./reconciler.ts";
export type {
  ComponentErrorBoundary,
  ComponentErrorContext,
  ComponentReconciler,
  ComponentReconcilerOptions,
  ComponentReconciliationResult,
} from "./reconciler.ts";
export { createActionRegistry, MAX_ACTION_LEASES, UIActionRegistry } from "./actions.ts";
export { cx, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS } from "./class-names.ts";
export type { ClassNameValue } from "./class-names.ts";
export type {
  UIActionContext,
  UIActionDispatch,
  UIActionError,
  UIActionErrorCode,
  UIActionHandler,
  UIActionInput,
  UIActionLinkMetadata,
  UIActionRegistryOptions,
  UIActionRegistrationLease,
  UIActionResult,
  UIPointerActionMetadata,
} from "./actions.ts";
export {
  actionLinkForNode,
  actionPointerForInvocation,
  isSafeLinkDisplay,
  MAX_ACTION_LINK_DISPLAY_LENGTH,
} from "./actions.ts";
export { createThemeProvider, defineTheme, glyph, token } from "@sytui/core";
export type {
  ThemeGlyphName,
  ThemeGlyphNameOf,
  ThemeProvider,
  ThemeProviderCompileInput,
  ThemeProviderEnvironment,
  ThemeToken,
  ThemeTokenName,
} from "@sytui/core";
