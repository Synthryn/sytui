import type { NativeSessionHandle } from "./native-public-types.ts";

export type {
  NativeBinding,
  NativeSealedExecutable,
  NativeSessionOptions,
} from "./native-session-types.ts";
export type {
  NativeAnsiSpan,
  NativeAppliedCommit,
  NativeAuthoritySnapshot,
  NativeCapabilityEvidence,
  NativeCapabilityRecognition,
  NativeCapabilitySnapshot,
  NativeCapabilitySource,
  NativeCapabilityState,
  NativeColorDepth,
  NativeCommitAcknowledgement,
  NativeCommitSubmission,
  NativeInputAdmission,
  NativeInputDrain,
  NativeInputFeedAcknowledgement,
  NativeInputDeadlineMetadata,
  NativeInputRecord,
  NativeInputTarget,
  NativeInputCaretAffinity,
  NativeInputCaretCandidate,
  NativeInputCaretQuery,
  NativeHitTestReceipt,
  NativeFrameWarning,
  NativeCompletionReceipt,
  NativeMouseModeRestoreStatus,
  NativeLoaderOptions,
  NativeOutputChunk,
  NativeOutputProfile,
  NativeOutputProfileKind,
  NativeOverlay,
  NativeResizeAcknowledgement,
  NativeSemanticEvent,
  NativeSessionDiagnostics,
  NativeSessionHandle,
  NativeRenderBackend,
  NativeTerminalObservation,
  NativeTargetBinding,
  NativeTerminalModes,
  NativeTextSelection,
  NativeTextSelectionPoint,
} from "./native-public-types.ts";
export type NativeSessionOptionalInputCapabilities = Pick<
  NativeSessionHandle,
  "pendingInputDeadline" | "advanceInput" | "eof" | "signal" | "composition"
>;
export {
  isLoadedNativeSession,
  nativeSessionHandle,
  nativeSessionOptionalInputCapabilities,
  registerLoadedNativeSession,
} from "./native-session-runtime-private.ts";
export type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
  NativeGeometryRect,
  NativeGeometryScroll,
  NativeGeometrySize,
  NativeGeometryTarget,
  NativeGeometryVisibleChildAnchor,
  NativeGeometryWitness,
  NativeInteractionGeometry,
} from "./native-geometry.ts";
export type { NativeCommitContext } from "./native-context.ts";
export type {
  NativeFrameCell,
  NativeFrameCursor,
  NativeFrameSnapshot,
  NativeFrameSpan,
} from "./native-frame.ts";
export type {
  NativeArtifactCell,
  NativeArtifactDescriptor,
  NativeArtifactManifest,
  NativeBuildConfiguration,
  NativeLibc,
  NativePlatformSelection,
  NativeRuntime,
} from "./native-artifact.ts";
export type { NativeArtifactIdentity } from "./native-artifact-identity.ts";
export { NATIVE_BUILD_CONFIGURATION } from "./native-artifact.ts";
export { asNativeBinding } from "./native-binding.ts";
export {
  createNativeSession,
  loadNativeBinding,
  nativeArtifactUrl,
  resolveNativeArtifactPath,
} from "./native-loader.ts";
export { NativeLoaderError } from "./native-loader-error.ts";
export type { NativeLoaderErrorCode } from "./native-loader-error.ts";
