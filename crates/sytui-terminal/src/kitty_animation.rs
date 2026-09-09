//! Capability-gated lowering of scheduled animation frames to Kitty.
//!
//! This adapter deliberately knows nothing about timelines or interpolation.
//! The scheduler supplies an [`AnimationFrameRequest`], while the caller
//! supplies the already-rasterized surface and optional changed rectangle.
//! When the complete typed Kitty proof is not current, the adapter returns the
//! original cell bytes without emitting an animation command.

use std::{collections::BTreeSet, fmt};

use crate::{
    AnimationFrame, AnimationFrameCapabilityReason, AnimationFrameRequest, CompositionCapabilities,
    GraphicsEncoding, GraphicsResourceError, GraphicsResourceInput, GraphicsResourceKey,
    GraphicsResourceKind, GraphicsResourceLedger, GraphicsResourceLimits, KittyAction,
    KittyAnimationCapabilityContext, KittyCommand, KittyCommandError, KittyCursorMovement,
    KittyDeleteTarget, KittyField, KittyFormat, KittyFrameEnvelope, KittyFrameResource,
    KittyFramingError, KittyImageId, KittyTransferFrame, KittyTransferPayload,
    MAX_COMPOSITION_ANIMATION_FRAMES, MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, TerminalImageResidency,
    TerminalImageResidencyError, TerminalImageResidencyLedger, TerminalImageResidencyLimits,
    TransferLimits,
};

/// Maximum bytes accepted for one animation surface or delta.
pub const MAX_KITTY_ANIMATION_FRAME_BYTES: usize = MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
/// Maximum encoded output accepted for one lowered animation frame.
pub const MAX_KITTY_ANIMATION_OUTPUT_BYTES: usize = crate::MAX_KITTY_ENVELOPE_BYTES;

/// A non-empty, non-negative pixel rectangle used by frame deltas and crops.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct KittyAnimationRect {
    /// Left edge in pixels.
    pub x: u32,
    /// Top edge in pixels.
    pub y: u32,
    /// Rectangle width in pixels.
    pub width: u32,
    /// Rectangle height in pixels.
    pub height: u32,
}

impl KittyAnimationRect {
    /// Construct a rectangle. Zero extents are rejected by lowering because
    /// Kitty treats the corresponding fields as omitted rather than empty.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn validate(self, image_width: u32, image_height: u32) -> Result<(), KittyAnimationError> {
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

    fn byte_len(self) -> Result<usize, KittyAnimationError> {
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
    /// Source frame, represented as a zero-based scheduler frame.
    pub source_frame: AnimationFrame,
    /// Destination frame, represented as a zero-based scheduler frame.
    pub destination_frame: AnimationFrame,
    /// Source rectangle in the source frame.
    pub source: KittyAnimationRect,
    /// Destination rectangle in the destination frame.
    pub destination: KittyAnimationRect,
    /// Whether to replace destination pixels instead of alpha blending.
    pub replace: bool,
}

impl KittyAnimationComposition {
    /// Construct a rectangular composition operation.
    #[must_use]
    pub const fn new(
        source_frame: AnimationFrame,
        destination_frame: AnimationFrame,
        source: KittyAnimationRect,
        destination: KittyAnimationRect,
    ) -> Self {
        Self { source_frame, destination_frame, source, destination, replace: true }
    }

    /// Select alpha blending instead of simple pixel replacement.
    #[must_use]
    pub const fn with_alpha_blend(mut self) -> Self {
        self.replace = false;
        self
    }
}

/// Rasterized pixels for one scheduler request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationFrameInput {
    /// Full row-major RGBA surface bytes. A delta is extracted from this data.
    pub rgba: Vec<u8>,
    /// Optional changed rectangle. Only this rectangle is transmitted.
    pub delta: Option<KittyAnimationRect>,
    /// Existing frame used as the background canvas. When absent, the prior
    /// frame is used for non-root frames.
    pub base_frame: Option<AnimationFrame>,
    /// Replace pixels in the selected base canvas rather than alpha blending.
    pub replace: bool,
    /// Optional gap for the transmitted frame in milliseconds.
    pub gap_millis: Option<i32>,
    /// Optional rectangular frame composition after the frame is loaded.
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

    /// Set a changed rectangle for localized transmission.
    #[must_use]
    pub const fn with_delta(mut self, delta: KittyAnimationRect) -> Self {
        self.delta = Some(delta);
        self
    }

    /// Set the base frame used for a new frame.
    #[must_use]
    pub const fn with_base_frame(mut self, frame: AnimationFrame) -> Self {
        self.base_frame = Some(frame);
        self
    }

    /// Set the frame gap.
    #[must_use]
    pub const fn with_gap_millis(mut self, gap_millis: i32) -> Self {
        self.gap_millis = Some(gap_millis);
        self
    }

    /// Attach a rectangular composition operation.
    #[must_use]
    pub const fn with_composition(mut self, composition: KittyAnimationComposition) -> Self {
        self.composition = Some(composition);
        self
    }
}

/// Why an animation request used the complete cell fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationFallback {
    /// The typed capability context was absent, stale, or unsupported.
    Capability(AnimationFrameCapabilityReason),
}

/// One successful or fallback lowering result.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationFrameResult {
    envelope: KittyFrameEnvelope,
    image_id: Option<KittyImageId>,
    frame_id: Option<u32>,
    used_delta: bool,
    fallback: Option<KittyAnimationFallback>,
}

impl KittyAnimationFrameResult {
    fn animated(
        envelope: KittyFrameEnvelope,
        image_id: KittyImageId,
        frame_id: u32,
        used_delta: bool,
    ) -> Self {
        Self {
            envelope,
            image_id: Some(image_id),
            frame_id: Some(frame_id),
            used_delta,
            fallback: None,
        }
    }

    fn cell_fallback(cell_bytes: &[u8], reason: AnimationFrameCapabilityReason) -> Self {
        Self {
            envelope: KittyFrameEnvelope::new(cell_bytes.to_vec()),
            image_id: None,
            frame_id: None,
            used_delta: false,
            fallback: Some(KittyAnimationFallback::Capability(reason)),
        }
    }

    /// Return the complete cell-plus-animation envelope.
    #[must_use]
    pub const fn envelope(&self) -> &KittyFrameEnvelope {
        &self.envelope
    }

    /// Return the terminal image id when animation lowering was selected.
    #[must_use]
    pub const fn image_id(&self) -> Option<KittyImageId> {
        self.image_id
    }

    /// Return the 1-based Kitty frame id when animation lowering was selected.
    #[must_use]
    pub const fn frame_id(&self) -> Option<u32> {
        self.frame_id
    }

    /// Return whether only a changed rectangle was transmitted.
    #[must_use]
    pub const fn used_delta(&self) -> bool {
        self.used_delta
    }

    /// Return the capability fallback reason, if cells were selected.
    #[must_use]
    pub const fn fallback(&self) -> Option<KittyAnimationFallback> {
        self.fallback
    }

    /// Return whether this result contains Kitty animation operations.
    #[must_use]
    pub const fn is_animated(&self) -> bool {
        self.fallback.is_none()
    }
}

/// Terminal-side errors that invalidate a retained animation image.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationTerminalError {
    /// Kitty could not find the image or frame identity.
    EnOent,
    /// Kitty could not allocate storage for the frame.
    EnSpc,
    /// Kitty rejected a command argument.
    EInval,
}

impl KittyAnimationTerminalError {
    /// Parse the bounded error token from a Kitty reply message.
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

/// Stable classification of animation-lowering failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationErrorKind {
    /// A lowerer was closed.
    Closed,
    /// A supplied input or identity was malformed.
    InvalidInput,
    /// A rectangle or checked arithmetic operation was invalid.
    Geometry,
    /// A bounded resource, frame, id, or output limit was exceeded.
    LimitExceeded,
    /// A request or resource belongs to an old animation generation.
    StaleGeneration,
    /// A terminal error invalidated the retained image.
    Terminal,
    /// The production resource ledger rejected the surface.
    Resource,
    /// The production residency ledger rejected the terminal image.
    Residency,
    /// Kitty transfer framing rejected the payload.
    Framing,
    /// The typed Kitty command rejected an operation.
    Command,
}

/// Errors returned by typed Kitty animation lowering.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationError {
    /// The lowerer has been closed.
    Closed,
    /// A required input is malformed.
    InvalidInput,
    /// A non-empty rectangle or checked arithmetic operation is invalid.
    InvalidRectangle,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// The frame namespace or output bound was exceeded.
    LimitExceeded,
    /// A request uses a stale scheduler handle.
    StaleHandle,
    /// A request or capability context uses an old session generation.
    StaleGeneration,
    /// The resource generation was reused for different bytes.
    StaleResource,
    /// A Kitty terminal reply invalidated the retained image.
    TerminalMissing,
    /// Kitty reported insufficient animation storage.
    TerminalStorageFull,
    /// Kitty rejected a command argument.
    TerminalInvalidArgument,
    /// An image id was not retained by this lowerer.
    UnknownImage,
    /// The resource ledger rejected the surface.
    Resource(KittyAnimationResourceErrorKind),
    /// The residency ledger rejected the terminal image.
    Residency(KittyAnimationResidencyErrorKind),
    /// Transfer framing rejected the payload.
    Framing,
    /// Command encoding rejected the operation.
    Command,
}

/// Compact resource error classification used by [`KittyAnimationError`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationResourceErrorKind {
    /// A resource bound or payload was invalid.
    Invalid,
    /// Resource memory or count was exhausted.
    Limit,
    /// A resource identity was missing or stale.
    Missing,
}

/// Compact residency error classification used by [`KittyAnimationError`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyAnimationResidencyErrorKind {
    /// A terminal id or residency bound was exhausted.
    Limit,
    /// A residency token was missing or stale.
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

/// Bounded Kitty animation lowerer with production resource and residency
/// ledgers.
#[derive(Clone, Debug)]
pub struct KittyAnimationLowerer {
    session_generation: u64,
    resources: GraphicsResourceLedger,
    images: TerminalImageResidencyLedger,
    image: Option<AnimationImageState>,
    handle: Option<crate::AnimationHandle>,
    frames: BTreeSet<u32>,
    closed: bool,
    maximum_output: usize,
    transfer_limits: TransferLimits,
}

#[derive(Clone, Copy, Debug)]
struct AnimationImageState {
    application_id: u64,
    application_generation: u64,
    key: GraphicsResourceKey,
    residency: TerminalImageResidency,
    width: u32,
    height: u32,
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
            frames: BTreeSet::new(),
            closed: false,
            maximum_output: MAX_KITTY_ANIMATION_OUTPUT_BYTES,
            transfer_limits: TransferLimits::default_for(crate::TransferMedia::Chunked),
        }
    }

    /// Construct a lowerer with explicit production ledger and output limits.
    ///
    /// # Errors
    ///
    /// Returns an error when either ledger limit or the transfer limit is
    /// outside the existing bounded protocol contract.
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
            frames: BTreeSet::new(),
            closed: false,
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

    /// Return the number of animation frames acknowledged by this lowerer.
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

    /// Close the lowerer. Future lowering is rejected without touching state.
    pub fn close(&mut self) {
        self.closed = true;
    }

    /// Reset the terminal endpoint to a strictly newer session generation.
    ///
    /// # Errors
    ///
    /// Returns a stale-generation error for same or older generations and a
    /// closed error after shutdown.
    pub fn reset(&mut self, session_generation: u64) -> Result<(), KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        if session_generation <= self.session_generation {
            return Err(KittyAnimationError::StaleGeneration);
        }
        self.images
            .reset_for(session_generation)
            .map_err(|_| KittyAnimationError::StaleGeneration)?;
        self.resources.clear();
        self.session_generation = session_generation;
        self.image = None;
        self.handle = None;
        self.frames.clear();
        Ok(())
    }

    /// Report a terminal error for the retained image and make the next frame
    /// retry from a fresh residency.
    ///
    /// # Errors
    ///
    /// Returns [`KittyAnimationError::UnknownImage`] for an unretained or
    /// mismatched image id, [`KittyAnimationError::Closed`] after shutdown,
    /// or the corresponding terminal error after marking the image lost.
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

    /// Lower one scheduler request. Unsupported or stale capability evidence
    /// produces a cell-only result instead of an animation error.
    ///
    /// # Errors
    ///
    /// Returns a bounded input, resource, framing, or terminal-state error
    /// after positive Kitty capability evidence has selected animation.
    pub fn lower(
        &mut self,
        capabilities: &CompositionCapabilities,
        context: Option<&KittyAnimationCapabilityContext>,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
    ) -> Result<KittyAnimationFrameResult, KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        let Some(context) = context else {
            return Ok(KittyAnimationFrameResult::cell_fallback(
                cell_bytes,
                AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable,
            ));
        };
        if let Err(reason) = capabilities.animation_frame_decision(context) {
            return Ok(KittyAnimationFrameResult::cell_fallback(cell_bytes, reason));
        }
        if context.generation().session() != self.session_generation {
            return Ok(KittyAnimationFrameResult::cell_fallback(
                cell_bytes,
                AnimationFrameCapabilityReason::GenerationMismatch,
            ));
        }
        let transfer_limits = context.animation_transfer_limits().unwrap_or(self.transfer_limits);
        self.lower_supported(request, image, frame, cell_bytes, transfer_limits)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The bounded animation lowering path keeps admission, transfer, composition, and commit atomic."
    )]
    fn lower_supported(
        &mut self,
        request: &AnimationFrameRequest,
        image: &KittyFrameResource,
        frame: &KittyAnimationFrameInput,
        cell_bytes: &[u8],
        transfer_limits: TransferLimits,
    ) -> Result<KittyAnimationFrameResult, KittyAnimationError> {
        if self.closed {
            return Err(KittyAnimationError::Closed);
        }
        if let Some(handle) = self.handle {
            if handle != request.handle {
                return Err(KittyAnimationError::StaleHandle);
            }
        }
        let frame_id = request
            .frame
            .index()
            .checked_add(1)
            .filter(|frame_id| *frame_id <= MAX_COMPOSITION_ANIMATION_FRAMES)
            .ok_or(KittyAnimationError::LimitExceeded)?;
        validate_image_input(image)?;
        if frame.rgba.len() > MAX_KITTY_ANIMATION_FRAME_BYTES {
            return Err(KittyAnimationError::LimitExceeded);
        }
        let mut candidate = self.clone();
        if candidate.handle.is_none() {
            candidate.handle = Some(request.handle);
        }
        candidate.transfer_limits = transfer_limits;
        let mut envelope = KittyFrameEnvelope::new(cell_bytes.to_vec());
        let image_state = candidate.ensure_image(image, &mut envelope)?;
        let is_root = frame_id == 1;
        if is_root {
            if frame.delta.is_some() || frame.composition.is_some() {
                return Err(KittyAnimationError::InvalidInput);
            }
            if frame.rgba != image.rgba {
                return Err(KittyAnimationError::InvalidInput);
            }
        } else {
            let (payload, delta) = frame_payload(image, frame)?;
            let base_frame =
                frame.base_frame.or_else(|| Some(AnimationFrame::new(frame_id.saturating_sub(2))));
            if let Some(base_frame) = base_frame {
                let base_id = frame_id_for(base_frame)?;
                if base_id != frame_id && !candidate.frames.contains(&base_id) {
                    return Err(KittyAnimationError::InvalidInput);
                }
            }
            let mut fields = vec![KittyField::ImageId(image_state.residency.image_id())];
            if let Some(delta) = delta {
                fields.extend([
                    KittyField::SourceX(u64::from(delta.x)),
                    KittyField::SourceY(u64::from(delta.y)),
                ]);
            }
            if let Some(base_frame) = base_frame {
                let base_id = frame_id_for(base_frame)?;
                fields.push(KittyField::Columns(u64::from(base_id)));
            }
            if frame.replace {
                fields.push(KittyField::OffsetX(1));
            }
            if let Some(gap) = frame.gap_millis {
                fields.push(KittyField::ZIndex(i64::from(gap)));
            }
            let transfer = KittyTransferFrame::new_with_action(
                &payload,
                candidate.transfer_limits,
                KittyAction::TransmitFrame,
                fields,
            )
            .map_err(KittyAnimationError::from)?;
            envelope = envelope.with_transfer(&transfer);
        }
        if let Some(composition) = frame.composition {
            let source_id = frame_id_for(composition.source_frame)?;
            let destination_id = frame_id_for(composition.destination_frame)?;
            if (source_id != frame_id && !candidate.frames.contains(&source_id))
                || (destination_id != frame_id && !candidate.frames.contains(&destination_id))
            {
                return Err(KittyAnimationError::InvalidInput);
            }
            append_composition(
                &mut envelope,
                composition,
                image_state.residency.image_id(),
                image.width,
                image.height,
            )?;
        }
        let mut animate_fields = vec![
            KittyField::ImageId(image_state.residency.image_id()),
            KittyField::Columns(u64::from(frame_id)),
        ];
        if request.final_frame {
            animate_fields.push(KittyField::Width(1));
        }
        let animate = KittyCommand::new(KittyAction::Animate).with_fields(animate_fields)?;
        envelope.push_command(&animate).map_err(KittyAnimationError::from)?;
        if envelope.len() > candidate.maximum_output {
            return Err(KittyAnimationError::LimitExceeded);
        }
        candidate.frames.insert(frame_id);
        *self = candidate;
        Ok(KittyAnimationFrameResult::animated(
            envelope,
            image_state.residency.image_id(),
            frame_id,
            frame.delta.is_some(),
        ))
    }

    fn ensure_image(
        &mut self,
        image: &KittyFrameResource,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<AnimationImageState, KittyAnimationError> {
        if let Some(current) = self.image {
            if current.application_id != image.id {
                return Err(KittyAnimationError::InvalidInput);
            }
            if image.generation < current.application_generation {
                return Err(KittyAnimationError::StaleGeneration);
            }
            if image.generation == current.application_generation {
                if current.width != image.width
                    || current.height != image.height
                    || self
                        .resources
                        .bytes(current.key)
                        .map_err(|_| KittyAnimationError::StaleResource)?
                        != image.rgba.as_slice()
                {
                    return Err(KittyAnimationError::StaleResource);
                }
                if current.residency.is_lost() {
                    let residency = self
                        .images
                        .upload(current.key, KittyFormat::Rgba)
                        .map_err(KittyAnimationError::from)?;
                    let state = AnimationImageState { residency, ..current };
                    let transfer = root_transfer(image, residency, self.transfer_limits)?;
                    append_transfer(envelope, &transfer);
                    self.image = Some(state);
                    self.frames.clear();
                    return Ok(state);
                }
                return Ok(current);
            }
            let old_residency = current.residency;
            append_delete_image(envelope, old_residency.image_id())?;
            self.images.mark_lost(old_residency).map_err(KittyAnimationError::from)?;
            let id = crate::GraphicsResourceId::new(image.id)
                .map_err(|_| KittyAnimationError::InvalidInput)?;
            let input = GraphicsResourceInput::new(
                id,
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                image.width,
                image.height,
                &image.rgba,
            );
            let key = self.resources.replace(input).map_err(KittyAnimationError::from)?;
            let residency =
                self.images.upload(key, KittyFormat::Rgba).map_err(KittyAnimationError::from)?;
            let state = AnimationImageState {
                application_id: image.id,
                application_generation: image.generation,
                key,
                residency,
                width: image.width,
                height: image.height,
            };
            let transfer = root_transfer(image, residency, self.transfer_limits)?;
            append_transfer(envelope, &transfer);
            self.image = Some(state);
            self.frames.clear();
            return Ok(state);
        }
        let id = crate::GraphicsResourceId::new(image.id)
            .map_err(|_| KittyAnimationError::InvalidInput)?;
        let input = GraphicsResourceInput::new(
            id,
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            image.width,
            image.height,
            &image.rgba,
        );
        let key = self.resources.insert(input).map_err(KittyAnimationError::from)?;
        let residency =
            self.images.upload(key, KittyFormat::Rgba).map_err(KittyAnimationError::from)?;
        let state = AnimationImageState {
            application_id: image.id,
            application_generation: image.generation,
            key,
            residency,
            width: image.width,
            height: image.height,
        };
        let transfer = root_transfer(image, residency, self.transfer_limits)?;
        append_transfer(envelope, &transfer);
        self.image = Some(state);
        Ok(state)
    }
}

/// Compatibility spelling for callers that model this as a retained bridge.
pub type KittyAnimationBridge = KittyAnimationLowerer;
/// Compatibility spelling for callers that model one frame as a plan.
pub type KittyAnimationFramePlan = KittyAnimationFrameInput;

fn validate_image_input(image: &KittyFrameResource) -> Result<(), KittyAnimationError> {
    if image.id == 0 || image.generation == 0 || image.width == 0 || image.height == 0 {
        return Err(KittyAnimationError::InvalidInput);
    }
    let expected = u64::from(image.width)
        .checked_mul(u64::from(image.height))
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    if expected != u64::try_from(image.rgba.len()).unwrap_or(u64::MAX)
        || expected > u64::try_from(MAX_KITTY_ANIMATION_FRAME_BYTES).unwrap_or(u64::MAX)
    {
        return Err(KittyAnimationError::InvalidInput);
    }
    Ok(())
}

fn frame_id_for(frame: AnimationFrame) -> Result<u32, KittyAnimationError> {
    let id = frame.index().checked_add(1).ok_or(KittyAnimationError::LimitExceeded)?;
    if id == 0 || id > MAX_COMPOSITION_ANIMATION_FRAMES {
        return Err(KittyAnimationError::LimitExceeded);
    }
    Ok(id)
}

fn frame_payload(
    image: &KittyFrameResource,
    frame: &KittyAnimationFrameInput,
) -> Result<(KittyTransferPayload, Option<KittyAnimationRect>), KittyAnimationError> {
    let expected = u64::from(image.width)
        .checked_mul(u64::from(image.height))
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    if frame.rgba.len() != usize::try_from(expected).unwrap_or(usize::MAX) {
        return Err(KittyAnimationError::InvalidInput);
    }
    let Some(delta) = frame.delta else {
        let payload = KittyTransferPayload::rgba(image.width, image.height, &frame.rgba)
            .map_err(|_| KittyAnimationError::Framing)?;
        return Ok((payload, None));
    };
    delta.validate(image.width, image.height)?;
    let row_bytes = usize::try_from(image.width)
        .ok()
        .and_then(|width| width.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let delta_row_bytes = usize::try_from(delta.width)
        .ok()
        .and_then(|width| width.checked_mul(4))
        .ok_or(KittyAnimationError::ArithmeticOverflow)?;
    let delta_bytes = delta.byte_len()?;
    let mut pixels = Vec::with_capacity(delta_bytes);
    for row in 0..delta.height {
        let source_row = u64::from(delta.y)
            .checked_add(u64::from(row))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        let source_start = usize::try_from(source_row)
            .ok()
            .and_then(|row| row.checked_mul(row_bytes))
            .and_then(|offset| offset.checked_add(usize::try_from(delta.x).ok()?.checked_mul(4)?))
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        let source_end = source_start
            .checked_add(delta_row_bytes)
            .ok_or(KittyAnimationError::ArithmeticOverflow)?;
        pixels.extend_from_slice(
            frame.rgba.get(source_start..source_end).ok_or(KittyAnimationError::InvalidInput)?,
        );
    }
    let payload = KittyTransferPayload::rgba(delta.width, delta.height, pixels)
        .map_err(|_| KittyAnimationError::Framing)?;
    Ok((payload, Some(delta)))
}

fn root_transfer(
    image: &KittyFrameResource,
    residency: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<KittyTransferFrame, KittyAnimationError> {
    let payload = KittyTransferPayload::rgba(image.width, image.height, &image.rgba)
        .map_err(|_| KittyAnimationError::Framing)?;
    KittyTransferFrame::new_with_action(
        &payload,
        limits,
        KittyAction::TransmitAndDisplay,
        [
            KittyField::ImageId(residency.image_id()),
            KittyField::CursorMovement(KittyCursorMovement::Stay),
        ],
    )
    .map_err(KittyAnimationError::from)
}

fn append_transfer(envelope: &mut KittyFrameEnvelope, transfer: &KittyTransferFrame) {
    let current = std::mem::replace(envelope, KittyFrameEnvelope::new(Vec::new()));
    *envelope = current.with_transfer(transfer);
}

fn append_delete_image(
    envelope: &mut KittyFrameEnvelope,
    image_id: KittyImageId,
) -> Result<(), KittyAnimationError> {
    let command = KittyCommand::new(KittyAction::Delete).with_fields([
        KittyField::Delete(KittyDeleteTarget::FreeImage),
        KittyField::ImageId(image_id),
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

fn append_composition(
    envelope: &mut KittyFrameEnvelope,
    composition: KittyAnimationComposition,
    image_id: KittyImageId,
    image_width: u32,
    image_height: u32,
) -> Result<(), KittyAnimationError> {
    composition.source.validate(image_width, image_height)?;
    composition.destination.validate(image_width, image_height)?;
    let source_frame = frame_id_for(composition.source_frame)?;
    let destination_frame = frame_id_for(composition.destination_frame)?;
    if source_frame == destination_frame
        && rectangles_overlap(composition.source, composition.destination)
    {
        return Err(KittyAnimationError::InvalidRectangle);
    }
    let command = KittyCommand::new(KittyAction::Compose).with_fields([
        KittyField::ImageId(image_id),
        KittyField::Rows(u64::from(destination_frame)),
        KittyField::Columns(u64::from(source_frame)),
        KittyField::SourceX(u64::from(composition.destination.x)),
        KittyField::SourceY(u64::from(composition.destination.y)),
        KittyField::SourceWidth(u64::from(composition.destination.width)),
        KittyField::SourceHeight(u64::from(composition.destination.height)),
        KittyField::OffsetX(u64::from(composition.source.x)),
        KittyField::OffsetY(u64::from(composition.source.y)),
        KittyField::CursorMovement(if composition.replace {
            KittyCursorMovement::Stay
        } else {
            KittyCursorMovement::Move
        }),
    ])?;
    envelope.push_command(&command).map_err(KittyAnimationError::from)
}

fn rectangles_overlap(first: KittyAnimationRect, second: KittyAnimationRect) -> bool {
    let first_right = first.x.saturating_add(first.width);
    let first_bottom = first.y.saturating_add(first.height);
    let second_right = second.x.saturating_add(second.width);
    let second_bottom = second.y.saturating_add(second.height);
    first.x < second_right
        && second.x < first_right
        && first.y < second_bottom
        && second.y < first_bottom
}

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
mod tests {
    use super::*;
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, GraphicsCapabilityProfile, KittyAnimationPhysicalCapture,
        KittyAnimationProfileIdentity, ProbeGeneration, TerminalRouteCapabilities,
        TransferCapabilities, TransferCapabilityObservation, TransferMedia,
        TransferReplyExpectation, TransferRoute, TransferRouteEvidence,
    };

    fn image() -> KittyFrameResource {
        KittyFrameResource { id: 9, generation: 1, width: 4, height: 4, rgba: vec![0; 64] }
    }

    fn request(frame: u32, final_frame: bool) -> Option<AnimationFrameRequest> {
        let handle = crate::AnimationHandle::new_for_test(1, 1, 7)?;
        Some(AnimationFrameRequest {
            handle,
            frame: AnimationFrame::new(frame),
            time: crate::AnimationTime::from_micros(1),
            final_frame,
        })
    }

    fn context() -> (CompositionCapabilities, KittyAnimationCapabilityContext) {
        let capture = KittyAnimationPhysicalCapture::from_transcript(include_bytes!(
            "../tests/fixtures/kitty-animation-physical.transcript"
        ))
        .unwrap_or_else(|_| panic!("capture"));
        let generation =
            ProbeGeneration::new(7, "kitty-reference").unwrap_or_else(|_| panic!("generation"));
        let profile = KittyAnimationProfileIdentity::new(capture.profile().as_str())
            .unwrap_or_else(|_| panic!("profile"));
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        let mut route = TerminalRouteCapabilities::unavailable_for(7);
        route.graphics.images = record;
        let transfer = TransferCapabilities::from_observations(
            TransferRouteEvidence::new(TransferRoute::Local, record),
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                record,
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        let context = KittyAnimationCapabilityContext::new(
            generation,
            profile,
            GraphicsCapabilityProfile::partial(7),
            route,
            transfer,
            Some(capture),
        )
        .unwrap_or_else(|_| panic!("context"));
        (CompositionCapabilities::media_only(7), context)
    }

    #[test]
    fn missing_capability_is_complete_cell_fallback() {
        let mut lowerer = KittyAnimationLowerer::new(7);
        let Some(request) = request(1, false) else { return };
        let result = lowerer
            .lower(
                &CompositionCapabilities::media_only(7),
                None,
                &request,
                &image(),
                &KittyAnimationFrameInput::full(vec![0; 64]),
                b"cells",
            )
            .unwrap_or_else(|_| panic!("fallback"));
        assert_eq!(result.envelope().as_bytes(), b"cells");
        assert!(!result.is_animated());
        assert_eq!(lowerer.resource_count(), 0);
    }

    #[test]
    fn small_delta_uses_frame_transfer_without_full_retransmit() {
        let (capabilities, context) = context();
        let mut lowerer = KittyAnimationLowerer::new(7);
        let base = image();
        let Some(root_request) = request(0, false) else { return };
        let _ = lowerer
            .lower(
                &capabilities,
                Some(&context),
                &root_request,
                &base,
                &KittyAnimationFrameInput::full(base.rgba.clone()),
                b"cells",
            )
            .unwrap_or_else(|_| panic!("root"));
        let mut changed = base.rgba.clone();
        changed[0..4].copy_from_slice(&[1, 2, 3, 4]);
        let Some(frame_request) = request(1, true) else { return };
        let result = lowerer
            .lower(
                &capabilities,
                Some(&context),
                &frame_request,
                &base,
                &KittyAnimationFrameInput::full(changed)
                    .with_delta(KittyAnimationRect::new(0, 0, 1, 1)),
                b"cells",
            )
            .unwrap_or_else(|_| panic!("delta"));
        assert!(result.used_delta());
        let bytes = result.envelope().as_bytes();
        assert!(bytes.windows(4).any(|window| window == b"a=f,"));
        assert!(bytes.windows(4).any(|window| window == b"a=a,"));
        assert!(bytes.len() < 160);
        assert_eq!(lowerer.frame_count(), 2);
    }

    #[test]
    fn compose_rejects_out_of_bounds_and_overlap() {
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        let composition = KittyAnimationComposition::new(
            AnimationFrame::new(1),
            AnimationFrame::new(1),
            KittyAnimationRect::new(0, 0, 2, 2),
            KittyAnimationRect::new(1, 1, 2, 2),
        );
        assert_eq!(
            append_composition(
                &mut envelope,
                composition,
                KittyImageId::new(1).unwrap_or_else(|_| panic!("id")),
                4,
                4
            ),
            Err(KittyAnimationError::InvalidRectangle)
        );
    }

    #[test]
    fn terminal_loss_reallocates_image_and_reset_drops_residency() {
        let (capabilities, context) = context();
        let mut lowerer = KittyAnimationLowerer::new(7);
        let base = image();
        let Some(root_request) = request(0, false) else { return };
        let result = lowerer
            .lower(
                &capabilities,
                Some(&context),
                &root_request,
                &base,
                &KittyAnimationFrameInput::full(base.rgba.clone()),
                b"cells",
            )
            .unwrap_or_else(|_| panic!("root"));
        let old_id = result.image_id().unwrap_or_else(|| panic!("image"));
        assert_eq!(
            lowerer.report_terminal_error(old_id, KittyAnimationTerminalError::EnOent),
            Err(KittyAnimationError::TerminalMissing)
        );
        let replacement = lowerer
            .lower(
                &capabilities,
                Some(&context),
                &root_request,
                &base,
                &KittyAnimationFrameInput::full(base.rgba.clone()),
                b"cells",
            )
            .unwrap_or_else(|_| panic!("replacement"));
        assert_ne!(replacement.image_id(), Some(old_id));
        assert_eq!(lowerer.resource_count(), 1);
        assert_eq!(lowerer.residency_count(), 1);
        lowerer.reset(8).unwrap_or_else(|_| panic!("reset"));
        assert_eq!(lowerer.resource_count(), 0);
        assert_eq!(lowerer.residency_count(), 0);
        lowerer.close();
        assert_eq!(
            lowerer.lower(
                &capabilities,
                Some(&context),
                &root_request,
                &base,
                &KittyAnimationFrameInput::full(base.rgba.clone()),
                b"cells",
            ),
            Err(KittyAnimationError::Closed)
        );
    }

    #[test]
    fn invalid_frame_and_surface_ids_are_deterministic() {
        let (capabilities, context) = context();
        let mut lowerer = KittyAnimationLowerer::new(7);
        let Some(oversized_request) = request(MAX_COMPOSITION_ANIMATION_FRAMES, false) else {
            return;
        };
        let result = lowerer.lower(
            &capabilities,
            Some(&context),
            &oversized_request,
            &image(),
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        );
        assert_eq!(result, Err(KittyAnimationError::LimitExceeded));
        let mut invalid = image();
        invalid.id = 0;
        let Some(request) = request(0, false) else { return };
        let result = lowerer.lower(
            &capabilities,
            Some(&context),
            &request,
            &invalid,
            &KittyAnimationFrameInput::full(vec![0; 64]),
            b"cells",
        );
        assert_eq!(result, Err(KittyAnimationError::InvalidInput));
    }

    #[test]
    fn animation_transfer_repeats_frame_action_on_continuation_chunks() {
        let payload = KittyTransferPayload::rgba(1, 2, [0, 1, 2, 3, 4, 5, 6, 7])
            .unwrap_or_else(|_| panic!("payload"));
        let limits = TransferLimits::new(4, 8);
        let transfer = KittyTransferFrame::new_with_action(
            &payload,
            limits,
            KittyAction::TransmitFrame,
            [KittyField::ImageId(KittyImageId::new(1).unwrap_or_else(|_| panic!("id")))],
        )
        .unwrap_or_else(|_| panic!("transfer"));
        assert!(transfer.chunk_count() > 1);
        assert!(transfer.chunks().skip(1).all(|chunk| chunk.starts_with(b"\x1b_Ga=f,m=")));
    }
}
