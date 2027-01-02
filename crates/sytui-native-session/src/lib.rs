//! Private Rust-owned native session core shared by host bindings.
//!
//! The Node-API crate owns JavaScript registration and argument conversion;
//! this crate owns the retained engine, terminal lifecycle, and session state.
#![deny(missing_docs)]

#[cfg(feature = "napi")]
pub mod class_check;
#[cfg(feature = "napi")]
pub mod custom_surface;
pub mod error;
#[cfg(unix)]
pub mod held_stderr;
#[cfg(feature = "markup")]
pub mod markup;
#[cfg(feature = "napi")]
pub mod motion;
#[cfg(feature = "napi")]
pub mod picture;
#[cfg(all(feature = "napi", target_os = "linux"))]
pub mod sealed_executable;
pub mod session;
#[cfg(feature = "napi")]
pub mod style_registry;
pub mod terminal;
#[cfg(feature = "napi")]
pub mod wrap_window;

pub mod config;
#[path = "lib/events.rs"]
mod events;
mod lock;
pub mod logging;
pub mod messages;

#[cfg(feature = "napi")]
pub use class_check::native_validate_programs;
#[cfg(feature = "napi")]
pub use custom_surface::{
    NativeCustomSurfaceCell, NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits,
    NativeCustomSurfacePoint, NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput,
    NativeCustomSurfaceRenderRequest, NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput,
    NativeCustomSurfaceSpan, NativeCustomSurfaceStyle,
};
pub use error::{BindingError, BindingErrorKind, BindingResult};
#[cfg(feature = "markup")]
pub use markup::{
    NativeDiffRequest, NativeHighlightLine, NativeHighlightOutput, NativeHighlightRequest,
    NativeHighlightToken, NativeMarkdownNode, NativeMarkdownRequest, native_diff_text,
    native_highlight_code, native_markdown_parse,
};
#[cfg(feature = "napi")]
pub use motion::{
    NativeMotionAnimation, NativeMotionAuthoring, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue,
};
#[cfg(feature = "napi")]
pub use picture::native_image_error;
#[cfg(all(feature = "napi", target_os = "linux"))]
pub use sealed_executable::{NativeSealedExecutable, create_sealed_executable};
pub use session::{
    CommitContext, HandOver, InputDeadlineMetadata, InputDrain, InputFeedAck,
    NativeHostRouteWitness, NativeMouseModeLeaseCommand, NativeOutputChunkData,
    NativePresentationCompletion, NativeSession, NativeTerminalControlCompletion,
    NativeVectorGraphicsEvidence, SplitFooterOp,
};
pub use session::{NativeInputParser, NativeInputParserBatch, NativeInputParserOptions};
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
pub use sytui_engine::{CacheCounters, PixelCacheStats};
pub use terminal::NativeMouseModeRestoreStatus;
#[cfg(all(test, feature = "napi"))]
pub(crate) use terminal::{OutputDelayHook, RestorationHook};
/// Put back the line mode, or the Windows console modes and output code page, that a session still
/// holds.
///
/// # Errors
///
/// Returns an error naming what the terminal refused.
#[cfg(feature = "napi")]
pub fn restore_console() -> BindingResult<()> {
    sytui_terminal::restore_console()
        .map_err(|error| BindingError::internal(format!("console restore failed: {error}")))
}

/// Turn raw mode on again if a session holds it and a shell turned it off; tells whether.
///
/// # Errors
///
/// Returns an error naming what the terminal refused.
#[cfg(feature = "napi")]
pub fn reclaim_console() -> BindingResult<bool> {
    sytui_terminal::reclaim_console()
        .map_err(|error| BindingError::internal(format!("console reclaim failed: {error}")))
}
/// Turn raw mode on or off for input no session draws for; `false` leaves that to the caller.
///
/// # Errors
///
/// Returns an error naming what the terminal refused.
#[cfg(feature = "napi")]
pub fn set_console_raw(raw: bool) -> BindingResult<bool> {
    #[cfg(unix)]
    return sytui_terminal::set_console_raw(raw)
        .map_err(|error| BindingError::internal(format!("console raw mode failed: {error}")));
    #[cfg(not(unix))]
    {
        let _ = raw;
        Ok(false)
    }
}
#[cfg(feature = "napi")]
pub use sytui_terminal::take_unread_input;
#[cfg(feature = "napi")]
pub use wrap_window::{
    NativeWrapRowCountRequest, NativeWrapWindowOutput, NativeWrapWindowRequest,
    NativeWrapWindowRow, native_wrap_row_count, native_wrap_window,
};

#[cfg(test)]
pub(crate) mod test_log;
#[cfg(test)]
pub(crate) mod test_wait;
pub mod types;
pub use types::*;

#[cfg(all(test, feature = "napi"))]
#[path = "lib/tests/mod.rs"]
mod tests;

/// The engine benches' workloads, shared by the Kitty replay and the document benchmark.
#[cfg(test)]
#[path = "../../sytui-engine/benches/support/workloads.rs"]
#[expect(dead_code, reason = "The native replays use only some of the shared workloads.")]
mod bench_workloads;

#[cfg(all(test, feature = "napi"))]
pub(crate) use tests::support::TestValueExt;
