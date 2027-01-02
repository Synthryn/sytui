//! Thin Node-API adapter for the private Rust-owned native session core.
#![deny(missing_docs)]

use napi::Env;
use napi::bindgen_prelude::{Buffer, Function, Object};
use napi_derive::napi;

use sytui_native_session as core;

pub use core::NativeGeometryVisibleChildAnchor;
#[cfg(target_os = "linux")]
pub use core::NativeSealedExecutable;
pub use core::{
    BindingError, BindingErrorKind, BindingResult, CommitAck, NativeAnsiSpan, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilityEvidence, NativeCapabilitySnapshot,
    NativeCommitContext, NativeCommitContextDelta, NativeCoveredSpan, NativeCustomSurfaceCell,
    NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits, NativeCustomSurfacePoint,
    NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput, NativeCustomSurfaceRenderRequest,
    NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput, NativeCustomSurfaceSpan,
    NativeCustomSurfaceStyle, NativeEvent, NativeEventObservation, NativeFrameCell,
    NativeFrameCursor, NativeFrameSnapshot, NativeFrameSpan, NativeFrameWarning,
    NativeGeometryAxes, NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryPixelBox,
    NativeGeometryPlacement, NativeGeometryRect, NativeGeometryScroll, NativeGeometrySides,
    NativeGeometrySize, NativeGeometryTarget, NativeGeometryWitness, NativeHitTestReceipt,
    NativeInputAdmission, NativeInputDeadline, NativeInputDrain, NativeInputEvent,
    NativeInputFeedAck, NativeInputObservation, NativeInputParserBatch, NativeInputParserOptions,
    NativeInputTarget, NativeInteractionGeometry, NativeMotionAnimation, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue, NativeOutputChunk, NativeOutputProfile,
    NativeOverlay, NativeOverlayPlacement, NativeResizeAck, NativeSceneNodeSnapshot,
    NativeSceneSnapshot, NativeScrollCommand, NativeScrollFeel, NativeScrollInput,
    NativeSemanticLiveUpdate, NativeSemanticNodeSnapshot, NativeSemanticSnapshot,
    NativeSemanticStateSnapshot, NativeSemanticTextProjection, NativeSemanticTextRange,
    NativeSessionOptions, NativeStyleColor, NativeStyleContainer, NativeStyleDataState,
    NativeStyleDiagnostic, NativeStyleExtensionRange, NativeStyleInitialValue,
    NativeStyleLengthValue, NativeStyleProperty, NativeStylePropertyReference,
    NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot, NativeStyleSemanticColor,
    NativeStyleStateEvidence, NativeStyleUtility, NativeStyleValueType, NativeStyleVariant,
    NativeStyleVariantSource, NativeTargetBinding, NativeTerminalModes, NativeTerminalObservation,
    NativeTextSelection, NativeTextSelectionPoint,
};
pub use core::{NativeComputedStyleProperty, NativeComputedStyleValue};
#[cfg(feature = "markup")]
pub use core::{
    NativeDiffRequest, NativeHighlightLine, NativeHighlightOutput, NativeHighlightRequest,
    NativeHighlightToken, NativeMarkdownNode, NativeMarkdownRequest,
};
pub use core::{NativeFrameInspectionQuery, NativeFrameInspectionRead};
pub use core::{NativeInputCaretCandidate, NativeInputCaretQuery};
pub use core::{NativeStyleInspectionQuery, NativeStyleInspectionRead};
pub use core::{
    NativeWrapRowCountRequest, NativeWrapWindowOutput, NativeWrapWindowRequest, NativeWrapWindowRow,
};

use core::NativeSession as CoreNativeSession;

/// Wraps one text with the Rust-canonical line layout and returns only the
/// requested physical-row window plus the complete row count.
///
/// The query is pure data: it reads no session, frame, input or selection
/// authority, and retains nothing after it returns.
///
/// # Errors
///
/// Returns a binding error when the request is malformed or over budget.
#[napi(catch_unwind)]
pub fn wrap_window(request: NativeWrapWindowRequest) -> napi::Result<NativeWrapWindowOutput> {
    core::native_wrap_window(request).map_err(Into::into)
}

/// Keeps descriptor 2 away from the terminal the app owns; `restore` is written if the process dies.
///
/// # Errors
///
/// Returns the operating-system error when the holder cannot be started.
#[napi(catch_unwind)]
pub fn hold_stderr(restore: String, draws: bool) -> napi::Result<bool> {
    #[cfg(unix)]
    {
        core::held_stderr::hold_stderr(restore, draws)
            .map_err(|error| napi::Error::from_reason(error.to_string()))
    }
    #[cfg(not(unix))]
    {
        let _ = (restore, draws);
        Ok(false)
    }
}

/// Returns descriptor 2 to the terminal and hands back the held bytes. With `unrestored` true
/// the terminal has yet to take restore bytes, which are written once it does; with none it is lent.
///
/// # Errors
///
/// Returns the operating-system error when the descriptor cannot be restored.
#[napi(catch_unwind)]
pub fn release_stderr(unrestored: Option<bool>) -> napi::Result<Option<String>> {
    #[cfg(unix)]
    {
        core::held_stderr::release_stderr(unrestored)
            .map_err(|error| napi::Error::from_reason(error.to_string()))
    }
    #[cfg(not(unix))]
    {
        let _ = unrestored;
        Ok(None)
    }
}

/// Has `remove` take the progress off the terminal's tab if the process dies; empty for none shown.
#[napi(catch_unwind)]
pub fn note_progress(remove: String) {
    #[cfg(unix)]
    core::held_stderr::note_progress(remove);
    #[cfg(not(unix))]
    drop(remove);
}

/// The controls that undo what the session has changed on the terminal and not put back.
#[napi(catch_unwind)]
#[must_use]
pub fn session_changes() -> String {
    #[cfg(unix)]
    {
        core::held_stderr::session_changes()
    }
    #[cfg(not(unix))]
    {
        String::new()
    }
}

/// Counts the physical rows of one wrapped text without materializing rows.
///
/// # Errors
///
/// Returns a binding error when the request is malformed or over budget.
#[napi(catch_unwind)]
pub fn wrap_row_count(request: NativeWrapRowCountRequest) -> napi::Result<u32> {
    core::native_wrap_row_count(request).map_err(Into::into)
}

/// Puts back the line mode, or the Windows console modes and output code page, that a session still
/// holds.
///
/// # Errors
///
/// Returns a binding error naming what the terminal refused.
#[napi(catch_unwind)]
pub fn restore_console() -> napi::Result<()> {
    core::restore_console().map_err(Into::into)
}

/// Turns raw mode on again if a session holds it and a shell turned it off; tells whether.
///
/// # Errors
///
/// Returns a binding error naming what the terminal refused.
#[napi(catch_unwind)]
pub fn reclaim_console() -> napi::Result<bool> {
    core::reclaim_console().map_err(Into::into)
}

/// Turns raw mode on or off for input no session draws for, without waiting for queued output;
/// `false` when that stays with the caller.
///
/// # Errors
///
/// Returns a binding error naming what the terminal refused.
#[napi(catch_unwind)]
pub fn set_console_raw(raw: bool) -> napi::Result<bool> {
    core::set_console_raw(raw).map_err(Into::into)
}

/// Returns once the input that came while the terminal was last given back: it was read with the
/// answers that were awaited.
#[napi(catch_unwind)]
#[must_use]
pub fn take_unread_input() -> Buffer {
    core::take_unread_input().into()
}

/// Parses Markdown into its top-level block tree with UTF-16 source offsets.
///
/// # Errors
///
/// Returns a binding error when the source is over budget.
#[cfg(feature = "markup")]
#[napi(catch_unwind)]
pub fn markdown_parse(request: NativeMarkdownRequest) -> napi::Result<Vec<NativeMarkdownNode>> {
    core::native_markdown_parse(request).map_err(Into::into)
}

/// Diffs two texts into one unified hunk that holds every line.
///
/// # Errors
///
/// Returns a binding error when either text is over budget.
#[cfg(feature = "markup")]
#[napi(catch_unwind)]
pub fn diff_text(request: NativeDiffRequest) -> napi::Result<String> {
    core::native_diff_text(request).map_err(Into::into)
}

/// Runs the declaration checks of program packets without a session, conditions ignored.
///
/// # Errors
///
/// Returns a binding error when a packet is malformed.
#[napi(catch_unwind)]
pub fn validate_programs(packets: Vec<Buffer>) -> napi::Result<Vec<NativeStyleDiagnostic>> {
    let found = core::native_validate_programs(packets.iter().map(|packet| &**packet));
    drop(packets);
    found.map_err(Into::into)
}

/// Decodes one image the way a frame does and returns why it cannot be drawn, or null.
#[napi(catch_unwind)]
#[must_use]
pub fn image_error(data: Buffer) -> Option<String> {
    let error = core::native_image_error(&data);
    drop(data);
    error
}

/// Highlights one window of code lines into token classes.
///
/// # Errors
///
/// Returns a binding error when the request is malformed or over budget.
#[cfg(feature = "markup")]
#[napi(catch_unwind)]
pub fn highlight_code(request: NativeHighlightRequest) -> napi::Result<NativeHighlightOutput> {
    core::native_highlight_code(request).map_err(Into::into)
}

/// Refusal and disposal messages the host classifies by text, owned by the Rust core.
#[napi(object)]
#[derive(Debug)]
pub struct NativeMessages {
    /// Drainable admission refusal; hosts retry it.
    pub queue_full: String,
    /// Permanent admission refusal; hosts never retry it.
    pub resident_limit: String,
    /// Retryable disposal error; a later `dispose()` completes the shutdown.
    pub incomplete_disposal: String,
}

/// Returns the messages the host matches against native errors.
#[napi(catch_unwind)]
#[must_use]
pub fn native_messages() -> NativeMessages {
    NativeMessages {
        queue_full: core::messages::QUEUE_FULL_REFUSAL.to_owned(),
        resident_limit: core::messages::RESIDENT_LIMIT_REFUSAL.to_owned(),
        incomplete_disposal: core::messages::INCOMPLETE_DISPOSAL.to_owned(),
    }
}

/// Compiles motion declarations into timelines.
#[napi]
#[derive(Debug)]
pub struct NativeMotionAuthoring {
    inner: core::NativeMotionAuthoring,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
impl NativeMotionAuthoring {
    /// A compiler with no state.
    #[napi(constructor, catch_unwind)]
    #[must_use]
    pub fn new() -> Self {
        Self { inner: core::NativeMotionAuthoring::new() }
    }

    /// Compile one declaration record into a timeline.
    #[napi(catch_unwind)]
    pub fn compile(&self, declarations: Object<'_>) -> napi::Result<NativeMotionTimeline> {
        self.inner.compile(declarations)
    }
}

/// Registers style properties and returns the registry snapshot.
#[napi]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeStyleRegistry {
    inner: core::NativeStyleRegistry,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
impl NativeStyleRegistry {
    /// An empty registry.
    #[napi(constructor, catch_unwind)]
    #[must_use]
    pub fn new() -> Self {
        Self { inner: core::NativeStyleRegistry::new() }
    }

    /// Validate and register one registration record.
    #[napi(catch_unwind)]
    pub fn register(&self, registration: Object<'_>) -> napi::Result<NativeStyleRegistrySnapshot> {
        self.inner.register(registration)
    }
}

impl Default for NativeMotionAuthoring {
    fn default() -> Self {
        Self::new()
    }
}

impl Default for NativeStyleRegistry {
    fn default() -> Self {
        Self::new()
    }
}

/// Copy an executable image into a sealed Linux memfd and return its descriptor.
///
/// # Errors
///
/// Returns a binding error when the image cannot be copied, hashed or sealed.
#[cfg(target_os = "linux")]
#[napi(catch_unwind)]
pub fn create_sealed_executable(bytes: Buffer) -> napi::Result<NativeSealedExecutable> {
    core::sealed_executable::create_sealed_executable(bytes)
}

mod child_pty;
mod input_parser;
mod session;
pub use child_pty::{
    NativeChildPty, NativeChildPtyOptions, NativeChildPtyStatus, NativeChildRun, NativeChildScreen,
    NativeChildStyle,
};
pub use input_parser::NativeInputParser;
pub use session::{
    NativeHostRouteWitness, NativeMouseModeRestoreStatus, NativeSession,
    NativeVectorGraphicsEvidence,
};

fn native_output_chunk(chunk: core::NativeOutputChunkData) -> NativeOutputChunk {
    NativeOutputChunk {
        bytes: Buffer::from(chunk.bytes),
        transaction: chunk.transaction,
        frame: chunk.frame,
        root_epoch: chunk.root_epoch,
        offset: chunk.offset,
        total: chunk.total,
    }
}

fn native_input_deadline(metadata: core::InputDeadlineMetadata) -> NativeInputDeadline {
    NativeInputDeadline {
        pending: metadata.pending,
        generation: metadata.generation.to_string(),
        origin: metadata.origin.to_string(),
        timeout_ms: metadata.timeout_ms,
    }
}

/// Creates an opaque native session handle without exposing native state.
///
/// # Errors
///
/// Rejects a zero standalone Escape timeout or an unavailable session lock.
#[napi(catch_unwind)]
pub fn create(options: Option<NativeSessionOptions>) -> napi::Result<NativeSession> {
    let (headless, timeout_ms, settings) = match options {
        Some(options) => (
            options.headless == Some(true),
            options.standalone_escape_timeout_ms,
            core::config::SessionSettings {
                renderer: core::config::Renderer::from_setting(options.renderer.as_deref()),
                log: options.log,
                split_footer: options.split_footer_rows.map(|rows| {
                    core::config::SplitFooterSettings {
                        rows: u16::try_from(rows).unwrap_or(u16::MAX),
                        anchor_cursor: options.split_footer_anchor_cursor == Some(true),
                        clear_on_exit: options.split_footer_clear_on_exit == Some(true),
                        rebuilds: options.split_footer_rebuild == Some(true),
                    }
                }),
                pixels: core::config::PixelSettings {
                    terminal_text: options.terminal_text == Some(true),
                    pixel_layout: options.pixel_layout == Some(true),
                },
                preview_picture_layout: options.preview_picture_layout == Some(true),
            },
        ),
        None => (false, None, core::config::SessionSettings::default()),
    };
    let inner = if headless {
        CoreNativeSession::new_headless_handle_with_settings(&settings)
    } else {
        CoreNativeSession::new_handle_with_settings(&settings)
    };
    inner.ensure_started_handle()?;
    if let Some(timeout_ms) = timeout_ms {
        inner.set_standalone_escape_timeout_handle(timeout_ms)?;
    }
    Ok(NativeSession::wrap(inner))
}
