//! Private Rust-owned native session core shared by host bindings.
//!
//! The Node-API crate owns JavaScript registration and argument conversion;
//! this crate owns the retained engine, terminal lifecycle, and session state.

#[cfg(feature = "napi")]
pub mod custom_paint;
#[cfg(feature = "napi")]
pub mod custom_surface;
pub mod error;
#[cfg(feature = "napi")]
pub mod motion;
pub mod pixel_surface;
#[cfg(all(feature = "napi", target_os = "linux"))]
pub mod sealed_executable;
pub mod session;
#[cfg(feature = "napi")]
pub mod style_registry;
pub mod terminal;

#[path = "lib/events.rs"]
mod events;
#[path = "lib/style_bundle.rs"]
mod style_bundle;

#[cfg(feature = "napi")]
pub use custom_paint::{
    NativeCustomPaintCellFallback, NativeCustomPaintColor, NativeCustomPaintFallback,
    NativeCustomPaintMutation, NativeCustomPaintNode, NativeCustomPaintNodeRequest,
    NativeCustomPaintNodeValue, NativeCustomPaintPathCommand, NativeCustomPaintPayload,
    NativeCustomPaintPoint, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintRegistry, NativeCustomPaintSemantics,
    NativeCustomPaintUsage,
};
#[cfg(feature = "napi")]
pub use custom_surface::{
    NativeCustomSurfaceCell, NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits,
    NativeCustomSurfacePoint, NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput,
    NativeCustomSurfaceRenderRequest, NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput,
    NativeCustomSurfaceSpan, NativeCustomSurfaceStyle,
};
pub use error::{BindingError, BindingErrorKind, BindingResult};
#[cfg(feature = "napi")]
pub use motion::{
    NativeMotionAnimation, NativeMotionAuthoring, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue,
};
pub use pixel_surface::{
    NativePixelSurfaceAdmission, NativePixelSurfaceAdmissionOutput, NativePixelSurfaceCapability,
    NativePixelSurfaceRaster, NativePixelSurfaceReceipt, NativePixelSurfaceRect,
    NativePixelSurfaceRequest, NativePixelSurfaceResource, NativePixelSurfaceSemantic,
    NativePixelSurfaceSwapAcknowledgement,
};
#[cfg(all(feature = "napi", target_os = "linux"))]
pub use sealed_executable::{NativeSealedExecutable, create_sealed_executable};
pub use session::{
    CommitContext, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeHostRouteWitness,
    NativeMouseModeLeaseCommand, NativeOutputChunkData, NativePresentationCompletion,
    NativeSession, NativeTerminalControlCompletion, NativeVectorGraphicsEvidence,
};
#[cfg(feature = "standalone")]
pub use session::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};
#[cfg(all(test, feature = "napi"))]
pub(crate) use session::{
    OutputFailureHook, RenderDelayHook, WakeDispatchHook, WorkerOperationKind, WorkerPanicHook,
    WorkerPanicPoint,
};
#[cfg(feature = "napi")]
pub use style_registry::{
    NativeStyleColor, NativeStyleExtensionRange, NativeStyleGradient, NativeStyleGradientStop,
    NativeStyleInitialValue, NativeStyleLengthValue, NativeStylePoint, NativeStyleProperty,
    NativeStylePropertyReference, NativeStyleRegistry, NativeStyleRegistryProvenance,
    NativeStyleRegistrySnapshot, NativeStyleSemanticColor, NativeStyleShadow, NativeStyleUtility,
    NativeStyleValueType, NativeStyleVariant, NativeStyleVariantSource,
};
pub use terminal::NativeMouseModeRestoreStatus;
#[cfg(all(test, feature = "napi"))]
pub(crate) use terminal::{OutputDelayHook, RestorationHook};

pub mod types;
pub use style_bundle::validate_style_bundle_bytes;
pub use types::*;

#[cfg(all(test, feature = "napi"))]
#[path = "lib/tests/mod.rs"]
mod tests;

#[cfg(all(test, feature = "napi"))]
pub(crate) use tests::support::TestValueExt;
