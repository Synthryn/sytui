use crate::{
    CapabilityEvidenceRecord, GraphicsCapabilityProfile, GraphicsDimensions, GraphicsEncoding,
    GraphicsResourceKey, GraphicsResourceLedger, SessionError, TerminalIo, TerminalPlatform,
    TerminalSession, TransferCapabilities, TransferCapability, TransferMedia, WritePolicy,
    WriteReceipt,
};

use super::model::{
    Iterm2CellFallback, Iterm2MediaError, Iterm2MediaFrame, Iterm2MediaImage, Iterm2MediaRender,
};
use super::validation::{validate_image_dimensions, validate_name, validate_png};

pub(super) fn resource_image<'a>(
    ledger: &'a GraphicsResourceLedger,
    key: GraphicsResourceKey,
    name: &'a str,
    width: u32,
    height: u32,
) -> Result<Iterm2MediaImage<'a>, Iterm2MediaError> {
    let metadata = ledger.lookup(key).map_err(|error| Iterm2MediaError::ResourceStale { error })?;
    if !matches!(metadata.format(), GraphicsEncoding::Png | GraphicsEncoding::Iterm2Image) {
        return Err(Iterm2MediaError::ResourceFormatUnsupported { format: metadata.format() });
    }
    let bytes = ledger.bytes(key).map_err(|error| Iterm2MediaError::ResourceStale { error })?;
    validate_name(name)?;
    let intrinsic = metadata.dimensions();
    let dimensions =
        GraphicsDimensions::new(width, height).map_err(Iterm2MediaError::Dimensions)?;
    let png = validate_png(bytes)?;
    validate_image_dimensions(dimensions, png.intrinsic)?;
    if png.intrinsic != intrinsic {
        return Err(Iterm2MediaError::ResourceMetadataMismatch {
            declared: intrinsic,
            intrinsic: png.intrinsic,
        });
    }
    Ok(Iterm2MediaImage { name, dimensions, payload: bytes })
}

impl Iterm2MediaFrame {
    /// Write the complete terminated request as one session frame.
    ///
    /// # Errors
    ///
    /// Returns an error when the terminal session rejects or cannot complete
    /// the bounded frame write.
    pub fn write_to<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<WriteReceipt, Iterm2MediaError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let active = session.probe_generation().session();
        if self.feature_generation != active || self.route_generation != active {
            return Err(Iterm2MediaError::SessionGenerationMismatch {
                feature: self.feature_generation,
                route: self.route_generation,
                active,
            });
        }
        let result = session
            .write_frame_with_policy(&self.bytes, WritePolicy::new(self.len(), self.len().max(1)));
        match result {
            Err(
                error @ (SessionError::Io(_)
                | SessionError::WriteCancelled
                | SessionError::WriteLimitExceeded { .. }
                | SessionError::OutputFenced),
            ) => {
                session.fence_output();
                Err(Iterm2MediaError::Session(error))
            }
            result => result.map_err(Iterm2MediaError::Session),
        }
    }
}

/// Stateless iTerm2 media adapter with explicit capability witnesses.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Iterm2MediaBackend {
    profile: Option<GraphicsCapabilityProfile>,
    transfer: Option<TransferCapability>,
}

impl Iterm2MediaBackend {
    /// Construct a backend from independent encoding and direct-route proof.
    #[must_use]
    pub const fn new(profile: GraphicsCapabilityProfile, transfer: TransferCapability) -> Self {
        Self { profile: Some(profile), transfer: Some(transfer) }
    }

    /// Construct a backend from the direct medium in a transfer capability set.
    #[must_use]
    pub const fn from_capabilities(
        profile: GraphicsCapabilityProfile,
        capabilities: TransferCapabilities,
    ) -> Self {
        Self::new(profile, capabilities.get(TransferMedia::Direct))
    }

    /// Return the independent encoding profile.
    #[must_use]
    pub const fn profile(&self) -> Option<GraphicsCapabilityProfile> {
        self.profile
    }

    /// Return the independent route-qualified transfer witness.
    #[must_use]
    pub const fn transfer(&self) -> Option<TransferCapability> {
        self.transfer
    }

    /// Return whether current positive evidence admits iTerm2 media.
    #[must_use]
    pub fn is_enabled(&self) -> bool {
        let (Some(profile), Some(transfer)) = (self.profile, self.transfer) else { return false };
        transfer.media == TransferMedia::Direct
            && transfer.is_enabled()
            && profile.session_generation() == transfer.route_evidence.session_generation
            && profile.supports_encoding(GraphicsEncoding::Iterm2Image)
    }

    /// Encode one current ledger-owned resource as a complete inline request.
    ///
    /// # Errors
    ///
    /// Returns an error when the key is stale, PNG validation fails, independent
    /// capability evidence is missing, or bounded output admission fails.
    pub fn encode_resource(
        &self,
        ledger: &GraphicsResourceLedger,
        key: GraphicsResourceKey,
        width: u32,
        height: u32,
        name: &str,
    ) -> Result<Iterm2MediaFrame, Iterm2MediaError> {
        let (Some(profile), Some(transfer)) = (self.profile.as_ref(), self.transfer) else {
            return Err(Iterm2MediaError::CapabilityUnavailable {
                evidence: CapabilityEvidenceRecord::unknown(0),
            });
        };
        let image = resource_image(ledger, key, name, width, height)?;
        Iterm2MediaFrame::new(&image, profile, transfer)
    }

    /// Select inline media or a deterministic cell fallback for a ledger resource.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed image input that cannot safely fall back.
    pub fn render_resource(
        &self,
        ledger: &GraphicsResourceLedger,
        key: GraphicsResourceKey,
        width: u32,
        height: u32,
        name: &str,
        fallback: Iterm2CellFallback,
    ) -> Result<Iterm2MediaRender, Iterm2MediaError> {
        match self.encode_resource(ledger, key, width, height, name) {
            Ok(frame) => Ok(Iterm2MediaRender::Inline(frame)),
            Err(error) if is_fallback_safe(&error) => Ok(Iterm2MediaRender::Cell(fallback)),
            Err(error) => Err(error),
        }
    }

    /// Write one complete inline-image request for a ledger-owned resource.
    ///
    /// # Errors
    ///
    /// Returns an error when encoding or the terminal session rejects output.
    pub fn write_resource<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
        ledger: &GraphicsResourceLedger,
        key: GraphicsResourceKey,
        width: u32,
        height: u32,
        name: &str,
    ) -> Result<WriteReceipt, Iterm2MediaError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let (Some(profile), Some(transfer)) = (self.profile.as_ref(), self.transfer) else {
            return Err(Iterm2MediaError::CapabilityUnavailable {
                evidence: CapabilityEvidenceRecord::unknown(0),
            });
        };
        admit_session(session, profile, transfer)?;
        self.encode_resource(ledger, key, width, height, name)?.write_to(session)
    }

    /// Reset backend-local state. Inline images have no retained terminal
    /// identity, so reset intentionally emits no protocol bytes.
    pub fn reset(&mut self) {
        self.profile = None;
        self.transfer = None;
    }

    /// Reconcile any lifecycle-owned partial output before another frame.
    ///
    /// # Errors
    ///
    /// Returns an error when lifecycle cleanup cannot be completed.
    pub fn cleanup<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<(), Iterm2MediaError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        session.clear_output_fence_after_cleanup().map_err(Iterm2MediaError::Session)
    }
}

/// Encode one current ledger-owned image using explicit capability witnesses.
///
/// # Errors
///
/// Returns an error when independent capability evidence or bounded image
/// output admission fails.
pub fn encode_iterm2_media(
    ledger: &GraphicsResourceLedger,
    key: GraphicsResourceKey,
    width: u32,
    height: u32,
    name: &str,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<Vec<u8>, Iterm2MediaError> {
    let image = resource_image(ledger, key, name, width, height)?;
    Iterm2MediaFrame::new(&image, profile, transfer).map(Iterm2MediaFrame::into_bytes)
}

/// Encode and write one current ledger-owned image using explicit witnesses.
///
/// # Errors
///
/// Returns an error when independent capability evidence, bounded image
/// output admission, or the terminal session rejects the operation.
#[expect(
    clippy::too_many_arguments,
    reason = "The free adapter binds session, ledger key, render dimensions, name, and both explicit witnesses."
)]
pub fn write_iterm2_media<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    ledger: &GraphicsResourceLedger,
    key: GraphicsResourceKey,
    width: u32,
    height: u32,
    name: &str,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<WriteReceipt, Iterm2MediaError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    admit_session(session, profile, transfer)?;
    let image = resource_image(ledger, key, name, width, height)?;
    Iterm2MediaFrame::new(&image, profile, transfer)?.write_to(session)
}

pub(super) fn admit(
    image: &Iterm2MediaImage,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<(), Iterm2MediaError> {
    if transfer.media != TransferMedia::Direct {
        return Err(Iterm2MediaError::TransferUnavailable { media: transfer.media });
    }
    if !transfer.route.is_supported() || !transfer.route_evidence.enables() {
        return Err(Iterm2MediaError::RouteUnavailable { route: transfer.route });
    }
    let route_generation = transfer.route_evidence.session_generation;
    if !transfer.is_enabled() {
        return Err(Iterm2MediaError::CapabilityUnavailable { evidence: transfer.evidence });
    }
    let profile_generation = profile.session_generation();
    if profile_generation != route_generation {
        return Err(Iterm2MediaError::GenerationMismatch {
            profile: profile_generation,
            route: route_generation,
        });
    }
    let evidence = profile.encoding(GraphicsEncoding::Iterm2Image);
    if !profile.supports_encoding(GraphicsEncoding::Iterm2Image) {
        return Err(Iterm2MediaError::CapabilityUnavailable { evidence });
    }
    if !transfer.accepts_payload(image.payload.len()) {
        return Err(Iterm2MediaError::PayloadTooLarge {
            bytes: image.payload.len(),
            maximum: transfer.limits.max_payload_bytes,
        });
    }
    Ok(())
}

fn admit_session<IO, PLATFORM>(
    session: &TerminalSession<IO, PLATFORM>,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<(), Iterm2MediaError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    let active = session.probe_generation().session();
    let feature = profile.session_generation();
    let route = transfer.route_evidence.session_generation;
    if feature != active || route != active {
        return Err(Iterm2MediaError::SessionGenerationMismatch { feature, route, active });
    }
    Ok(())
}

fn is_fallback_safe(error: &Iterm2MediaError) -> bool {
    matches!(
        error,
        Iterm2MediaError::CapabilityUnavailable { .. }
            | Iterm2MediaError::TransferUnavailable { .. }
            | Iterm2MediaError::RouteUnavailable { .. }
            | Iterm2MediaError::GenerationMismatch { .. }
            | Iterm2MediaError::SessionGenerationMismatch { .. }
            | Iterm2MediaError::PayloadTooLarge { .. }
            | Iterm2MediaError::OutputTooLarge { .. }
    )
}
