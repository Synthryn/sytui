//! Capability-gated Kitty animation lowering with unpublished candidates.
//!
//! The scheduler owns animation time. This module owns only the terminal
//! representation: frame residency, bounded payload admission, protocol
//! serialization, and two-phase publication after a successful terminal write.

use std::{collections::BTreeMap, fmt};

use crate::{
    AnimationFrame, AnimationFrameCapabilityReason, AnimationFrameRequest, AnimationLoop,
    CompositionCapabilities, GraphicsContentHash, GraphicsResourceError, GraphicsResourceKey,
    GraphicsResourceLedger, GraphicsResourceLimits, KittyAnimationCapabilityContext,
    KittyCommandError, KittyFrameEnvelope, KittyFrameResource, KittyFramingError, KittyImageId,
    MAX_COMPOSITION_ANIMATION_FRAMES, MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, TerminalImageResidency,
    TerminalImageResidencyError, TerminalImageResidencyLedger, TerminalImageResidencyLimits,
    TransferLimits,
};

use crate::kitty_animation_lifecycle as lifecycle;
use crate::kitty_animation_protocol as protocol;

/// Maximum raw RGBA bytes admitted by one animation frame.
pub const MAX_KITTY_ANIMATION_FRAME_BYTES: usize = MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
/// Maximum serialized bytes admitted by one cell-plus-animation envelope.
pub const MAX_KITTY_ANIMATION_OUTPUT_BYTES: usize = crate::MAX_KITTY_ENVELOPE_BYTES;

/// A non-empty, non-negative pixel rectangle used by frame deltas and crops.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct KittyAnimationRect {
    /// Left edge in pixels.
    pub x: u32,
    /// Top edge in pixels.
    pub y: u32,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

impl KittyAnimationRect {
    /// Construct a rectangle. Bounds are checked when it is lowered.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    pub(crate) fn validate(
        self,
        image_width: u32,
        image_height: u32,
    ) -> Result<(), KittyAnimationError> {
        if self.width == 0 || self.height == 0 {
            return Err(KittyAnimationError::InvalidRectangle);
        }
        let right =
            self.x.checked_add(self.width).ok_or(KittyAnimationError::ArithmeticOverflow)?;
        let bottom =
            self.y.checked_add(self.height).ok_or(KittyAnimationError::ArithmeticOverflow)?;
        if right > image_width || bottom > image_height {
            return Err(KittyAnimationError::InvalidRectangle);
        }
        Ok(())
    }

    pub(crate) fn byte_len(self) -> Result<usize, KittyAnimationError> {
        usize::try_from(self.width)
            .ok()
            .and_then(|width| usize::try_from(self.height).ok().map(|height| (width, height)))
            .and_then(|(width, height)| width.checked_mul(height))
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or(KittyAnimationError::ArithmeticOverflow)
    }
}

/// A rectangular composition from one existing animation frame to another.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct KittyAnimationComposition {
    /// Source scheduler frame index.
    pub source_frame: AnimationFrame,
    /// Destination scheduler frame index.
    pub destination_frame: AnimationFrame,
    /// Source rectangle.
    pub source: KittyAnimationRect,
    /// Destination rectangle.
    pub destination: KittyAnimationRect,
    /// Replace destination pixels instead of alpha blending.
    pub replace: bool,
}

impl KittyAnimationComposition {
    /// Construct a checked-at-lowering composition request.
    #[must_use]
    pub const fn new(
        source_frame: AnimationFrame,
        destination_frame: AnimationFrame,
        source: KittyAnimationRect,
        destination: KittyAnimationRect,
    ) -> Self {
        Self { source_frame, destination_frame, source, destination, replace: true }
    }

    /// Use Kitty's alpha-blend composition mode.
    #[must_use]
    pub const fn with_alpha_blend(mut self) -> Self {
        self.replace = false;
        self
    }
}

/// Rasterized pixels for one scheduler request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationFrameInput {
    /// Full row-major RGBA surface bytes.
    pub rgba: Vec<u8>,
    /// Optional changed rectangle extracted from `rgba`.
    pub delta: Option<KittyAnimationRect>,
    /// Scheduler frame used as the new frame's background canvas.
    pub base_frame: Option<AnimationFrame>,
    /// Replace pixels instead of alpha blending.
    pub replace: bool,
    /// Optional gap in milliseconds.
    pub gap_millis: Option<i32>,
    /// Optional rectangular composition after frame loading.
    pub composition: Option<KittyAnimationComposition>,
}

impl KittyAnimationFrameInput {
    /// Construct a full-frame replacement input.
    #[must_use]
    pub fn full(rgba: impl Into<Vec<u8>>) -> Self {
        Self {
            rgba: rgba.into(),
            delta: None,
            base_frame: None,
            replace: true,
            gap_millis: None,
            composition: None,
        }
    }

    /// Set a changed rectangle.
    #[must_use]
    pub const fn with_delta(mut self, delta: KittyAnimationRect) -> Self {
        self.delta = Some(delta);
        self
    }

    /// Set the background scheduler frame.
    #[must_use]
    pub const fn with_base_frame(mut self, frame: AnimationFrame) -> Self {
        self.base_frame = Some(frame);
        self
    }

    /// Set a frame gap.
    #[must_use]
    pub const fn with_gap_millis(mut self, gap_millis: i32) -> Self {
        self.gap_millis = Some(gap_millis);
        self
    }

    /// Attach a rectangular composition.
    #[must_use]
    pub const fn with_composition(mut self, composition: KittyAnimationComposition) -> Self {
        self.composition = Some(composition);
        self
    }
}

/// Why a request was lowered to cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationFallback {
    /// The typed Kitty capability proof was absent, stale, or unsupported.
    Capability(AnimationFrameCapabilityReason),
}

/// Serialized result for one prepared request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationFrameResult {
    envelope: KittyFrameEnvelope,
    image_id: Option<KittyImageId>,
    terminal_frame: Option<u32>,
    used_delta: bool,
    fallback: Option<KittyAnimationFallback>,
}

impl KittyAnimationFrameResult {
    pub(crate) fn animated(
        envelope: KittyFrameEnvelope,
        image_id: KittyImageId,
        terminal_frame: u32,
        used_delta: bool,
    ) -> Self {
        Self {
            envelope,
            image_id: Some(image_id),
            terminal_frame: Some(terminal_frame),
            used_delta,
            fallback: None,
        }
    }

    pub(crate) fn fallback_result(
        envelope: KittyFrameEnvelope,
        reason: AnimationFrameCapabilityReason,
    ) -> Self {
        Self {
            envelope,
            image_id: None,
            terminal_frame: None,
            used_delta: false,
            fallback: Some(KittyAnimationFallback::Capability(reason)),
        }
    }

    /// Return the complete cell-plus-animation envelope.
    #[must_use]
    pub const fn envelope(&self) -> &KittyFrameEnvelope {
        &self.envelope
    }

    /// Return the retained Kitty image id, if animation was selected.
    #[must_use]
    pub const fn image_id(&self) -> Option<KittyImageId> {
        self.image_id
    }

    /// Return the 1-based terminal frame id, if animation was selected.
    #[must_use]
    pub const fn frame_id(&self) -> Option<u32> {
        self.terminal_frame
    }

    /// Return whether a changed rectangle was transmitted.
    #[must_use]
    pub const fn used_delta(&self) -> bool {
        self.used_delta
    }

    /// Return the fallback reason, if cells were selected.
    #[must_use]
    pub const fn fallback(&self) -> Option<KittyAnimationFallback> {
        self.fallback
    }

    /// Return whether animation commands are present.
    #[must_use]
    pub const fn is_animated(&self) -> bool {
        self.fallback.is_none()
    }
}

/// Terminal replies that invalidate a retained animation image.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationTerminalError {
    /// Image or frame was not found.
    EnOent,
    /// Terminal animation storage is full.
    EnSpc,
    /// Kitty rejected a command argument.
    EInval,
}

impl KittyAnimationTerminalError {
    /// Parse a bounded Kitty error token.
    #[must_use]
    pub fn parse(message: &str) -> Option<Self> {
        if message.starts_with("ENOENT") {
            Some(Self::EnOent)
        } else if message.starts_with("ENOSPC") {
            Some(Self::EnSpc)
        } else if message.starts_with("EINVAL") {
            Some(Self::EInval)
        } else {
            None
        }
    }
}

/// Stable animation lowering failure class.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationErrorKind {
    /// Lowerer is closed.
    Closed,
    /// Input or identity is malformed.
    InvalidInput,
    /// Rectangle or checked arithmetic failed.
    Geometry,
    /// A configured or protocol bound was exceeded.
    LimitExceeded,
    /// Request/resource/session generation is stale.
    StaleGeneration,
    /// A prepared candidate is no longer publishable.
    StaleCandidate,
    /// Kitty reported a terminal-side failure.
    Terminal,
    /// Resource ledger rejected the input.
    Resource,
    /// Residency ledger rejected the terminal image.
    Residency,
    /// Transfer framing failed.
    Framing,
    /// Command encoding failed.
    Command,
}

/// Errors returned by typed Kitty animation lowering.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationError {
    /// Lowerer is closed.
    Closed,
    /// Input is malformed.
    InvalidInput,
    /// Rectangle is empty or out of bounds.
    InvalidRectangle,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// A frame, resource, output, or encoded bound was exceeded.
    LimitExceeded,
    /// Scheduler handle is stale.
    StaleHandle,
    /// Request/resource/session generation is stale.
    StaleGeneration,
    /// A prepared candidate is no longer publishable.
    StaleCandidate,
    /// Resource bytes changed without a new generation.
    StaleResource,
    /// Kitty image/frame was missing.
    TerminalMissing,
    /// Kitty animation storage was full.
    TerminalStorageFull,
    /// Kitty rejected an argument.
    TerminalInvalidArgument,
    /// No retained image matches the reply.
    UnknownImage,
    /// Resource ledger failure.
    Resource(KittyAnimationResourceErrorKind),
    /// Residency ledger failure.
    Residency(KittyAnimationResidencyErrorKind),
    /// Transfer framing failure.
    Framing,
    /// Command encoding failure.
    Command,
}

/// Compact resource error classification.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationResourceErrorKind {
    /// Invalid metadata or bytes.
    Invalid,
    /// Resource count or memory bound.
    Limit,
    /// Missing or stale resource.
    Missing,
}

/// Compact terminal residency error classification.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationResidencyErrorKind {
    /// Image id or residency bound.
    Limit,
    /// Missing or stale residency.
    Missing,
}

impl KittyAnimationError {
    /// Return the stable failure class.
    #[must_use]
    pub const fn kind(self) -> KittyAnimationErrorKind {
        match self {
            Self::Closed => KittyAnimationErrorKind::Closed,
            Self::InvalidInput | Self::UnknownImage => KittyAnimationErrorKind::InvalidInput,
            Self::InvalidRectangle | Self::ArithmeticOverflow => KittyAnimationErrorKind::Geometry,
            Self::LimitExceeded
            | Self::Resource(KittyAnimationResourceErrorKind::Limit)
            | Self::Residency(KittyAnimationResidencyErrorKind::Limit) => {
                KittyAnimationErrorKind::LimitExceeded
            }
            Self::StaleHandle
            | Self::StaleGeneration
            | Self::StaleResource
            | Self::Resource(KittyAnimationResourceErrorKind::Missing) => {
                KittyAnimationErrorKind::StaleGeneration
            }
            Self::StaleCandidate => KittyAnimationErrorKind::StaleCandidate,
            Self::TerminalMissing | Self::TerminalStorageFull | Self::TerminalInvalidArgument => {
                KittyAnimationErrorKind::Terminal
            }
            Self::Resource(KittyAnimationResourceErrorKind::Invalid) => {
                KittyAnimationErrorKind::Resource
            }
            Self::Residency(KittyAnimationResidencyErrorKind::Missing) => {
                KittyAnimationErrorKind::Residency
            }
            Self::Framing => KittyAnimationErrorKind::Framing,
            Self::Command => KittyAnimationErrorKind::Command,
        }
    }
}

impl fmt::Display for KittyAnimationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Closed => "Kitty animation lowerer is closed",
            Self::InvalidInput => "Kitty animation input is invalid",
            Self::InvalidRectangle => "Kitty animation rectangle is invalid",
            Self::ArithmeticOverflow => "Kitty animation arithmetic overflowed",
            Self::LimitExceeded => "Kitty animation bound was exceeded",
            Self::StaleHandle => "Kitty animation request handle is stale",
            Self::StaleGeneration => "Kitty animation generation is stale",
            Self::StaleCandidate => "Kitty animation candidate is stale",
            Self::StaleResource => "Kitty animation resource generation was reused",
            Self::TerminalMissing => "Kitty terminal image or frame is missing",
            Self::TerminalStorageFull => "Kitty terminal animation storage is full",
            Self::TerminalInvalidArgument => "Kitty terminal rejected animation arguments",
            Self::UnknownImage => "Kitty animation image is not retained",
            Self::Resource(_) => "Kitty animation resource ledger rejected the surface",
            Self::Residency(_) => "Kitty animation residency ledger rejected the image",
            Self::Framing => "Kitty animation payload framing failed",
            Self::Command => "Kitty animation command encoding failed",
        })
    }
}

impl std::error::Error for KittyAnimationError {}

/// One application resource retained behind one terminal image id.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AnimationImageState {
    pub(crate) application_id: u64,
    pub(crate) application_generation: u64,
    pub(crate) key: GraphicsResourceKey,
    pub(crate) residency: TerminalImageResidency,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

/// Mapping from a scheduler frame index to a terminal frame residency.
#[derive(Clone, Copy, Debug)]
pub(crate) struct AnimationFrameResidency {
    pub(crate) terminal_frame: u32,
    pub(crate) digest: GraphicsContentHash,
}

#[derive(Clone, Copy)]
struct FrameResidencyRequest {
    scheduler_frame: u32,
    digest: GraphicsContentHash,
    is_root: bool,
    image_id: KittyImageId,
}

/// Bounded Kitty animation lowerer with unpublished candidates.
#[derive(Clone, Debug)]
pub struct KittyAnimationLowerer {
    pub(crate) session_generation: u64,
    pub(crate) resources: GraphicsResourceLedger,
    pub(crate) images: TerminalImageResidencyLedger,
    pub(crate) image: Option<AnimationImageState>,
    pub(crate) handle: Option<crate::AnimationHandle>,
    pub(crate) frames: BTreeMap<u32, AnimationFrameResidency>,
    pub(crate) next_terminal_frame: u32,
    pub(crate) closed: bool,
    pub(crate) revision: u64,
    pub(crate) maximum_output: usize,
    pub(crate) transfer_limits: TransferLimits,
}

impl KittyAnimationLowerer {
    /// Construct a lowerer for one terminal session generation.
    #[must_use]
    pub fn new(session_generation: u64) -> Self {
        Self {
            session_generation,
            resources: GraphicsResourceLedger::new(),
            images: TerminalImageResidencyLedger::for_session(session_generation),
            image: None,
            handle: None,
            frames: BTreeMap::new(),
            next_terminal_frame: 1,
            closed: false,
            revision: 0,
            maximum_output: MAX_KITTY_ANIMATION_OUTPUT_BYTES,
            transfer_limits: TransferLimits::default_for(crate::TransferMedia::Chunked),
        }
    }

    /// Construct a lowerer with explicit production ledger and output limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a supplied bound is outside the existing protocol
    /// contract.
    pub fn with_limits(
        session_generation: u64,
        resource_limits: GraphicsResourceLimits,
        residency_limits: TerminalImageResidencyLimits,
        maximum_output: usize,
        transfer_limits: TransferLimits,
    ) -> Result<Self, KittyAnimationError> {
        if maximum_output == 0 || maximum_output > MAX_KITTY_ANIMATION_OUTPUT_BYTES {
            return Err(KittyAnimationError::LimitExceeded);
        }
        if !transfer_limits.is_valid() {
            return Err(KittyAnimationError::LimitExceeded);
        }
        let resources = GraphicsResourceLedger::with_limits(resource_limits)
            .map_err(|_| KittyAnimationError::LimitExceeded)?;
        let images = TerminalImageResidencyLedger::with_limits_for_session(
            residency_limits,
            session_generation,
        )
        .map_err(|_| KittyAnimationError::LimitExceeded)?;
        Ok(Self {
            session_generation,
            resources,
            images,
            image: None,
            handle: None,
            frames: BTreeMap::new(),
            next_terminal_frame: 1,
            closed: false,
            revision: 0,
            maximum_output,
            transfer_limits,
        })
    }

    /// Return the current session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the number of retained application resources.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return the number of retained terminal image residencies.
    #[must_use]
    pub fn residency_count(&self) -> usize {
        self.images.len()
    }

    /// Return the number of scheduler-to-terminal frame mappings.
    #[must_use]
    pub fn frame_count(&self) -> usize {
        self.frames.len()
    }

    /// Return the currently assigned terminal image id.
    #[must_use]
    pub const fn image_id(&self) -> Option<KittyImageId> {
        match self.image {
            Some(image) => Some(image.residency.image_id()),
            None => None,
        }
    }

    /// Publish a prepared candidate after its envelope was delivered.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleCandidate`] when a candidate was
    /// prepared from an older state or a different session.
    pub fn commit(&mut self, candidate: Self) -> Result<(), KittyAnimationError> {
        let expected = self.revision.checked_add(1).ok_or(KittyAnimationError::StaleCandidate)?;
        if candidate.revision != expected || candidate.session_generation < self.session_generation
        {
            return Err(KittyAnimationError::StaleCandidate);
        }
        *self = candidate;
        Ok(())
    }

    /// Prepare one frame without mutating this lowerer.
    ///
    /// The returned candidate must be committed only after the caller has
    /// successfully delivered its envelope. Dropping it preserves the prior
    /// terminal/resource state for retry or failure cleanup.
    ///
    /// # Errors
    ///
    /// Returns a bounded input, resource, framing, or terminal-state error.
    pub fn lower(
        &self,
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyAnimationFrameResult), KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        let Some(context) = context else {
            return self.prepare_fallback(
                cell_bytes,
                AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable,
            );
        };
        if let Err(reason) = capabilities.animation_frame_decision(context) {
            return self.prepare_fallback(cell_bytes, reason);
        }
        if context.generation().session() != self.session_generation {
            return self
                .prepare_fallback(cell_bytes, AnimationFrameCapabilityReason::GenerationMismatch);
        }
        let transfer_limits = context.animation_transfer_limits().unwrap_or(self.transfer_limits);
        protocol::preflight(self, request, image, frame, cell_bytes, transfer_limits)?;
        self.prepare_supported(request, image, frame, cell_bytes, transfer_limits)
    }

    /// Prepare one frame and ask Kitty to run the retained animation.
    ///
    /// The caller must use this only after its policy has established that the
    /// complete frame cache is resident.  The scheduler remains responsible
    /// for deciding whether it should stop issuing frame requests after this
    /// command is committed.
    ///
    /// # Errors
    ///
    /// Returns the same bounded input, capability, resource, framing, or
    /// terminal-state errors as [`Self::lower`].
    #[expect(
        clippy::too_many_arguments,
        reason = "the private terminal path binds the complete cache proof to the lowering request"
    )]
    pub(crate) fn lower_with_terminal_playback(
        &self,
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
        cache: &crate::AnimationPlaybackCacheEvidence,
    ) -> Result<(Self, KittyAnimationFrameResult), KittyAnimationError> {
        if cache.loop_mode() != AnimationLoop::Repeat
            || context.is_none_or(|context| context.generation() != cache.generation())
        {
            return Err(KittyAnimationError::StaleCandidate);
        }
        let (candidate, result) =
            self.lower(capabilities, context, request, image, frame, cell_bytes)?;
        if !candidate.cache_matches(request, image, cache) {
            return Err(KittyAnimationError::StaleCandidate);
        }
        let result = candidate.append_terminal_playback(result)?;
        Ok((candidate, result))
    }

    fn prepare_supported(
        &self,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
        transfer_limits: TransferLimits,
    ) -> Result<(Self, KittyAnimationFrameResult), KittyAnimationError> {
        if let Some(handle) = self.handle {
            if handle != request.handle {
                return Err(KittyAnimationError::StaleHandle);
            }
        }
        let mut candidate = self.clone();
        candidate.revision = self.next_revision()?;
        candidate.transfer_limits = transfer_limits;
        if candidate.handle.is_none() {
            candidate.handle = Some(request.handle);
        }
        let mut envelope = KittyFrameEnvelope::new(cell_bytes.to_vec());
        let image_state = lifecycle::ensure_image(&mut candidate, image, &mut envelope)?;
        if let std::collections::btree_map::Entry::Vacant(entry) = candidate.frames.entry(0) {
            entry.insert(AnimationFrameResidency {
                terminal_frame: 1,
                digest: protocol::frame_digest(&image.rgba),
            });
            candidate.next_terminal_frame = candidate.next_terminal_frame.max(2);
        }
        let scheduler_frame = request.frame.index();
        let digest = protocol::frame_digest(&frame.rgba);
        let is_root = scheduler_frame == 0;
        if is_root && frame.rgba != image.rgba {
            return Err(KittyAnimationError::InvalidInput);
        }
        if is_root && frame.delta.is_some() {
            return Err(KittyAnimationError::InvalidInput);
        }
        let residency = candidate.prepare_residency(
            &mut envelope,
            image,
            frame,
            FrameResidencyRequest {
                scheduler_frame,
                digest,
                is_root,
                image_id: image_state.residency.image_id(),
            },
        )?;
        if let Some(composition) = frame.composition {
            protocol::append_composition(
                &mut envelope,
                &candidate,
                composition,
                image_state.residency.image_id(),
                image.width,
                image.height,
            )?;
        }
        protocol::append_animation_selection(
            &mut envelope,
            image_state.residency.image_id(),
            residency.terminal_frame,
            request.final_frame,
            frame.gap_millis,
        )?;
        if envelope.len() > candidate.maximum_output {
            return Err(KittyAnimationError::LimitExceeded);
        }
        Ok((
            candidate,
            KittyAnimationFrameResult::animated(
                envelope,
                image_state.residency.image_id(),
                residency.terminal_frame,
                frame.delta.is_some(),
            ),
        ))
    }

    fn cache_matches(
        &self,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        cache: &crate::AnimationPlaybackCacheEvidence,
    ) -> bool {
        if cache.handle() != request.handle
            || cache.generation().session() != self.session_generation
            || cache.image_id() != image.id
            || cache.image_generation() != image.generation
            || cache.image_dimensions() != Some((image.width, image.height))
            || cache.image_hash() != Some(GraphicsContentHash::from_bytes(&image.rgba))
            || cache.expected_frame_count() == 0
            || cache.loop_mode() != AnimationLoop::Repeat
        {
            return false;
        }
        let Some(current) = self.image else { return false };
        if current.application_id != image.id
            || current.application_generation != image.generation
            || current.residency.is_lost()
            || self.images.lookup(current.residency.key()).is_err()
        {
            return false;
        }
        let Ok(expected) = usize::try_from(cache.expected_frame_count()) else { return false };
        expected <= usize::try_from(MAX_COMPOSITION_ANIMATION_FRAMES).unwrap_or(usize::MAX)
            && self.frames.len() == expected
            && (0..cache.expected_frame_count()).all(|frame| self.frames.contains_key(&frame))
    }

    fn append_terminal_playback(
        &self,
        mut result: KittyAnimationFrameResult,
    ) -> Result<KittyAnimationFrameResult, KittyAnimationError> {
        let Some(image_id) = result.image_id else {
            return Err(KittyAnimationError::StaleCandidate);
        };
        let Some(image) = self.image else { return Err(KittyAnimationError::StaleCandidate) };
        if image.residency.is_lost()
            || self.images.lookup(image.residency.key()).is_err()
            || image.residency.image_id() != image_id
        {
            return Err(KittyAnimationError::StaleCandidate);
        }
        protocol::append_animation_start(&mut result.envelope, image_id)?;
        if result.envelope.len() > self.maximum_output {
            return Err(KittyAnimationError::LimitExceeded);
        }
        Ok(result)
    }

    fn prepare_residency(
        &mut self,
        envelope: &mut KittyFrameEnvelope,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        request: FrameResidencyRequest,
    ) -> Result<AnimationFrameResidency, KittyAnimationError> {
        if let Some(existing) = self.frames.get(&request.scheduler_frame).copied() {
            if existing.digest != request.digest {
                let payload = protocol::frame_payload(image, frame)?;
                protocol::append_frame_transfer(
                    envelope,
                    protocol::FrameTransferSpec {
                        image_id: request.image_id,
                        terminal_frame: existing.terminal_frame,
                        edit: true,
                        base_terminal_frame: None,
                    },
                    payload,
                    frame,
                    self.transfer_limits,
                )?;
                self.frames.insert(
                    request.scheduler_frame,
                    AnimationFrameResidency { digest: request.digest, ..existing },
                );
            }
            return Ok(existing);
        }
        if request.is_root {
            let root = AnimationFrameResidency { terminal_frame: 1, digest: request.digest };
            self.frames.insert(0, root);
            self.next_terminal_frame = self.next_terminal_frame.max(2);
            return Ok(root);
        }
        let terminal_frame = self.allocate_terminal_frame()?;
        let base_terminal = protocol::resolve_base_frame(self, frame.base_frame)?;
        let payload = protocol::frame_payload(image, frame)?;
        protocol::append_frame_transfer(
            envelope,
            protocol::FrameTransferSpec {
                image_id: request.image_id,
                terminal_frame,
                edit: false,
                base_terminal_frame: base_terminal,
            },
            payload,
            frame,
            self.transfer_limits,
        )?;
        let residency = AnimationFrameResidency { terminal_frame, digest: request.digest };
        self.frames.insert(request.scheduler_frame, residency);
        Ok(residency)
    }

    fn prepare_fallback(
        &self,
        cell_bytes: &[u8],
        reason: AnimationFrameCapabilityReason,
    ) -> Result<(Self, KittyAnimationFrameResult), KittyAnimationError> {
        let mut candidate = self.clone();
        candidate.revision = self.next_revision()?;
        let envelope = lifecycle::retire_for_fallback(&mut candidate, cell_bytes)?;
        Ok((candidate, KittyAnimationFrameResult::fallback_result(envelope, reason)))
    }

    /// Prepare a finish, cancel, or unmount retirement.
    ///
    /// # Errors
    ///
    /// Returns a bounded command or candidate-publication error.
    pub fn prepare_finish(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(cell_bytes, false)
    }

    /// Prepare cancellation retirement without publishing state yet.
    ///
    /// # Errors
    ///
    /// Returns a bounded command or candidate-publication error.
    pub fn prepare_cancel(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(cell_bytes, false)
    }

    /// Prepare unmount retirement without publishing state yet.
    ///
    /// # Errors
    ///
    /// Returns a bounded command or candidate-publication error.
    pub fn prepare_unmount(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(cell_bytes, false)
    }

    /// Prepare close retirement. The returned candidate is closed only after
    /// the caller commits it following successful delivery.
    ///
    /// # Errors
    ///
    /// Returns a bounded command or candidate-publication error.
    pub fn prepare_close(
        &self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        self.prepare_retirement(cell_bytes, true)
    }

    /// Prepare generation-qualified reset and cleanup.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleGeneration`] for a non-newer
    /// session and a bounded command error when cleanup cannot be serialized.
    pub fn prepare_reset(
        &self,
        session_generation: u64,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        if session_generation <= self.session_generation {
            return Err(KittyAnimationError::StaleGeneration);
        }
        let (mut candidate, envelope) = self.prepare_retirement(cell_bytes, false)?;
        candidate
            .images
            .reset_for(session_generation)
            .map_err(|_| KittyAnimationError::StaleGeneration)?;
        candidate.resources.clear();
        candidate.session_generation = session_generation;
        Ok((candidate, envelope))
    }

    /// Prepare cleanup for a replacement route that cannot address the old
    /// terminal image namespace.
    ///
    /// Unlike [`Self::prepare_reset`], this emits cells only.  A route change
    /// may point at a different terminal process, so sending deletes for image
    /// ids allocated by the old route would be both ineffective and unsafe.
    /// The candidate still advances the transactional revision so callers can
    /// publish it only after the complete cell frame is delivered.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::Closed`] when the lowerer is closed,
    /// [`KittyAnimationError::StaleGeneration`] for an older session, or a
    /// bounded candidate error.
    pub fn prepare_route_transition(
        &self,
        session_generation: u64,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        if session_generation < self.session_generation {
            return Err(KittyAnimationError::StaleGeneration);
        }
        let mut candidate = self.clone();
        candidate.revision = self.next_revision()?;
        candidate.session_generation = session_generation;
        lifecycle::clear_state(&mut candidate);
        candidate.images = crate::TerminalImageResidencyLedger::for_session(session_generation);
        Ok((candidate, KittyFrameEnvelope::new(cell_bytes.to_vec())))
    }

    /// Prepare cleanup after a write failed part-way through a candidate.
    ///
    /// The source lowerer remains unchanged. The returned replacement retires
    /// both source and candidate image identities so a partially delivered
    /// continuation cannot remain orphaned in Kitty.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::StaleCandidate`] for a different
    /// session or a bounded command error when cleanup cannot be serialized.
    pub fn prepare_cleanup_after_failure(
        &self,
        candidate: &Self,
        cell_bytes: &[u8],
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        if candidate.session_generation != self.session_generation {
            return Err(KittyAnimationError::StaleCandidate);
        }
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        let mut image_ids = std::collections::BTreeSet::new();
        if let Some(image) = self.image {
            image_ids.insert(image.residency.image_id());
        }
        if let Some(image) = candidate.image {
            image_ids.insert(image.residency.image_id());
        }
        for image_id in image_ids {
            protocol::append_delete_frames(&mut envelope, image_id)?;
            protocol::append_delete_image(&mut envelope, image_id)?;
        }
        envelope.push_cells_after_graphics(cell_bytes);
        let mut replacement = self.clone();
        replacement.revision = self.next_revision()?;
        lifecycle::retire(&mut replacement, &[])?;
        Ok((replacement, envelope))
    }

    fn prepare_retirement(
        &self,
        cell_bytes: &[u8],
        closed: bool,
    ) -> Result<(Self, KittyFrameEnvelope), KittyAnimationError> {
        let mut candidate = self.clone();
        candidate.revision = self.next_revision()?;
        candidate.closed = closed;
        let envelope = lifecycle::retire(&mut candidate, cell_bytes)?;
        Ok((candidate, envelope))
    }

    fn next_revision(&self) -> Result<u64, KittyAnimationError> {
        self.revision.checked_add(1).ok_or(KittyAnimationError::StaleCandidate)
    }

    fn allocate_terminal_frame(&mut self) -> Result<u32, KittyAnimationError> {
        if self.frames.len()
            >= usize::try_from(MAX_COMPOSITION_ANIMATION_FRAMES).unwrap_or(usize::MAX)
        {
            return Err(KittyAnimationError::LimitExceeded);
        }
        let frame = self.next_terminal_frame;
        if frame == 0 || frame > MAX_COMPOSITION_ANIMATION_FRAMES {
            return Err(KittyAnimationError::LimitExceeded);
        }
        self.next_terminal_frame =
            frame.checked_add(1).ok_or(KittyAnimationError::LimitExceeded)?;
        Ok(frame)
    }

    /// Report a terminal-side image failure after a delivered command.
    ///
    /// # Errors
    ///
    /// Returns a deterministic terminal, closed, or unknown-image error.
    pub fn report_terminal_error(
        &mut self,
        image_id: KittyImageId,
        error: KittyAnimationTerminalError,
    ) -> Result<(), KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        let Some(image) = self.image else { return Err(KittyAnimationError::UnknownImage) };
        if image.residency.image_id() != image_id {
            return Err(KittyAnimationError::UnknownImage);
        }
        match error {
            KittyAnimationTerminalError::EnOent => {
                let residency = self
                    .images
                    .mark_lost(image.residency)
                    .map_err(|_| KittyAnimationError::UnknownImage)?;
                self.image = Some(AnimationImageState { residency, ..image });
                self.frames.clear();
                Err(KittyAnimationError::TerminalMissing)
            }
            KittyAnimationTerminalError::EnSpc => {
                let residency = self
                    .images
                    .mark_lost(image.residency)
                    .map_err(|_| KittyAnimationError::UnknownImage)?;
                self.image = Some(AnimationImageState { residency, ..image });
                self.frames.clear();
                Err(KittyAnimationError::TerminalStorageFull)
            }
            KittyAnimationTerminalError::EInval => {
                Err(KittyAnimationError::TerminalInvalidArgument)
            }
        }
    }
}

/// Compatibility spelling for retained terminal animation state.
pub type KittyAnimationBridge = KittyAnimationLowerer;
/// Compatibility spelling for one prepared animation input.
pub type KittyAnimationFramePlan = KittyAnimationFrameInput;

impl From<GraphicsResourceError> for KittyAnimationError {
    fn from(error: GraphicsResourceError) -> Self {
        use crate::GraphicsResourceError as Error;
        match error {
            Error::ResourceLimitExceeded { .. }
            | Error::MemoryLimitExceeded { .. }
            | Error::PayloadByteLimitExceeded { .. }
            | Error::DimensionLimitExceeded { .. }
            | Error::PixelLimitExceeded { .. } => {
                Self::Resource(KittyAnimationResourceErrorKind::Limit)
            }
            Error::Missing { .. } | Error::StaleGeneration { .. } => {
                Self::Resource(KittyAnimationResourceErrorKind::Missing)
            }
            _ => Self::Resource(KittyAnimationResourceErrorKind::Invalid),
        }
    }
}

impl From<TerminalImageResidencyError> for KittyAnimationError {
    fn from(error: TerminalImageResidencyError) -> Self {
        use crate::TerminalImageResidencyError as Error;
        match error {
            Error::IdExhausted | Error::ResidencyLimitExceeded { .. } => {
                Self::Residency(KittyAnimationResidencyErrorKind::Limit)
            }
            _ => Self::Residency(KittyAnimationResidencyErrorKind::Missing),
        }
    }
}

impl From<KittyFramingError> for KittyAnimationError {
    fn from(_: KittyFramingError) -> Self {
        Self::Framing
    }
}

impl From<KittyCommandError> for KittyAnimationError {
    fn from(_: KittyCommandError) -> Self {
        Self::Command
    }
}

#[cfg(test)]
#[path = "kitty_animation_tests.rs"]
mod tests;
