//! Thin Node-API adapter for the private Rust-owned native session core.
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod cleanup_journal;
mod retirement;

use napi::Env;
use napi::bindgen_prelude::{Buffer, ExternalRef, Function, Object};
use napi_derive::napi;

use sytui_native_session as core;

pub use core::NativeGeometryVisibleChildAnchor;
#[cfg(target_os = "linux")]
pub use core::NativeSealedExecutable;
pub use core::{
    BindingError, BindingErrorKind, BindingResult, CommitAck, NativeAnsiSpan, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilityEvidence, NativeCapabilitySnapshot,
    NativeCommitContext, NativeCustomPaintCellFallback, NativeCustomPaintColor,
    NativeCustomPaintFallback, NativeCustomPaintNode, NativeCustomPaintNodeRequest,
    NativeCustomPaintNodeValue, NativeCustomPaintPathCommand, NativeCustomPaintPayload,
    NativeCustomPaintPoint, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintSemantics, NativeCustomPaintUsage,
    NativeCustomSurfaceCell, NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits,
    NativeCustomSurfacePoint, NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput,
    NativeCustomSurfaceRenderRequest, NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput,
    NativeCustomSurfaceSpan, NativeCustomSurfaceStyle, NativeEvent, NativeEventObservation,
    NativeFrameCell, NativeFrameCursor, NativeFrameSnapshot, NativeFrameSpan,
    NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryPlacement, NativeGeometryRect,
    NativeGeometryScroll, NativeGeometrySize, NativeGeometryTarget, NativeGeometryWitness,
    NativeHitTestReceipt, NativeInputAdmission, NativeInputDeadline, NativeInputDrain,
    NativeInputEvent, NativeInputFeedAck, NativeInputObservation, NativeInputTarget,
    NativeInteractionGeometry, NativeMotionAnimation, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue, NativeOutputChunk, NativeOutputProfile,
    NativeOverlay, NativePixelSurfaceAdmissionOutput, NativePixelSurfaceCapability,
    NativePixelSurfaceRaster, NativePixelSurfaceReceipt, NativePixelSurfaceRect,
    NativePixelSurfaceRequest, NativePixelSurfaceResource, NativePixelSurfaceSemantic,
    NativePixelSurfaceSwapAcknowledgement, NativeResizeAck, NativeSceneNodeSnapshot,
    NativeSceneSnapshot, NativeSemanticLiveUpdate, NativeSemanticNodeSnapshot,
    NativeSemanticSnapshot, NativeSemanticStateSnapshot, NativeSemanticTextProjection,
    NativeSemanticTextRange, NativeSessionOptions, NativeStyleBundleMetadata, NativeStyleColor,
    NativeStyleDataState, NativeStyleExtensionRange, NativeStyleInitialValue,
    NativeStyleLengthValue, NativeStyleProperty, NativeStylePropertyReference,
    NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot, NativeStyleSemanticColor,
    NativeStyleStateEvidence, NativeStyleUtility, NativeStyleValueType, NativeStyleVariant,
    NativeStyleVariantSource, NativeTargetBinding, NativeTerminalModes, NativeTerminalObservation,
    NativeTextSelection, NativeTextSelectionPoint,
};
pub use core::{NativeInputCaretCandidate, NativeInputCaretQuery};

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub use cleanup_journal::{NativeCleanupJournalResult, NativeCleanupJournalTransaction};
pub use retirement::{
    NativeEntryRemovalRequest, NativeRetirementRequest, NativeRetirementResult, remove_entry,
    retire_entry,
};

use core::{CommitContext, NativePixelSurfaceAdmission, NativeSession as CoreNativeSession};

#[napi]
pub struct NativeCustomPaintRegistry {
    inner: core::NativeCustomPaintRegistry,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
impl NativeCustomPaintRegistry {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { inner: core::NativeCustomPaintRegistry::new() }
    }

    #[napi]
    pub fn register(
        &self,
        registration: Object<'_>,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        self.inner.register(registration)
    }

    #[napi]
    pub fn instantiate(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        self.inner.instantiate(request)
    }

    #[napi]
    pub fn node(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        self.inner.node(request)
    }
}

#[napi]
pub struct NativeMotionAuthoring {
    inner: core::NativeMotionAuthoring,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
impl NativeMotionAuthoring {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { inner: core::NativeMotionAuthoring::new() }
    }

    #[napi]
    pub fn compile(&self, declarations: Object<'_>) -> napi::Result<NativeMotionTimeline> {
        self.inner.compile(declarations)
    }
}

#[napi]
pub struct NativeStyleRegistry {
    inner: core::NativeStyleRegistry,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
impl NativeStyleRegistry {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { inner: core::NativeStyleRegistry::new() }
    }

    #[napi]
    pub fn register(&self, registration: Object<'_>) -> napi::Result<NativeStyleRegistrySnapshot> {
        self.inner.register(registration)
    }
}

impl Default for NativeCustomPaintRegistry {
    fn default() -> Self {
        Self::new()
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

#[cfg(target_os = "linux")]
#[napi]
pub fn create_sealed_executable(bytes: Buffer) -> napi::Result<NativeSealedExecutable> {
    core::sealed_executable::create_sealed_executable(bytes)
}

mod session;
pub use session::{
    NativeHostRouteWitness, NativeMouseModeRestoreStatus, NativeSession, NativeTerminalControlTask,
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

fn native_pixel_surface_admission(
    env: Env,
    value: NativePixelSurfaceAdmission,
) -> napi::Result<NativePixelSurfaceAdmissionOutput> {
    Ok(NativePixelSurfaceAdmissionOutput {
        receipt: ExternalRef::new(&env, value.receipt)?,
        output: value.output,
    })
}

/// Creates an opaque native session handle without exposing native state.
///
/// # Errors
///
/// Rejects a zero standalone Escape timeout or an unavailable session lock.
#[napi]
pub fn create(options: Option<NativeSessionOptions>) -> napi::Result<NativeSession> {
    let inner = if options.as_ref().is_some_and(|options| options.headless == Some(true)) {
        CoreNativeSession::new_headless_handle()
    } else {
        CoreNativeSession::new_handle()
    };
    if let Some(timeout_ms) = options.and_then(|options| options.standalone_escape_timeout_ms) {
        inner.set_standalone_escape_timeout_handle(timeout_ms)?;
    }
    Ok(NativeSession { inner })
}

/// Validates one embedded style bundle through the canonical Rust decoder and
/// the current runtime catalog before a host admits it.
///
/// # Errors
///
/// Returns a binding error when the bytes exceed the bundle bound, fail
/// structural decoding, or do not match the current style catalog.
#[napi]
pub fn validate_style_bundle(bytes: Buffer) -> napi::Result<NativeStyleBundleMetadata> {
    let bytes: Vec<u8> = bytes.into();
    core::validate_style_bundle_bytes(&bytes).map_err(Into::into)
}
