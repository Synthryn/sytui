//! Bounded static iTerm2 inline-image output.
//!
//! iTerm2's OSC 1337 image is a one-shot display operation.  This adapter
//! therefore owns only the serialized request; it deliberately has no image
//! ids, placements, residency, or compositor state to retain.

use core::fmt;

use crate::kitty_framing::encode_base64;
use crate::{
    CapabilityEvidenceRecord, GraphicsCapabilityProfile, GraphicsDimensions, GraphicsEncoding,
    GraphicsPayloadError, GraphicsResourceError, GraphicsResourceKey, GraphicsResourceLedger,
    SessionError, TerminalIo, TerminalPlatform, TerminalSession, TransferCapabilities,
    TransferCapability, TransferMedia, TransferRoute, WritePolicy, WriteReceipt,
};

/// The OSC 1337 inline-image introducer.
pub const ITERM2_OSC_PREFIX: &[u8] = b"\x1b]1337;File=";
/// BEL terminates a complete iTerm2 OSC 1337 request.
pub const ITERM2_OSC_TERMINATOR: &[u8] = b"\x07";
/// The maximum complete OSC 1337 request admitted by iTerm2.
pub const MAX_ITERM2_OUTPUT_BYTES: usize = 1_048_576;
/// A conservative raw payload bound that leaves room for base64 expansion and
/// the bounded OSC metadata envelope.
pub const MAX_ITERM2_PAYLOAD_BYTES: usize = 768 * 1024;
/// Maximum width or height represented by one image request.
pub const MAX_ITERM2_DIMENSION: u32 = crate::MAX_GRAPHICS_DIMENSION;
/// Maximum filename bytes retained in one request.
pub const MAX_ITERM2_NAME_BYTES: usize = 256;
/// Maximum metadata bytes in one complete OSC 1337 request.
pub const MAX_ITERM2_METADATA_BYTES: usize = 1_024;
/// Maximum bytes retained by a cell fallback label.
pub const MAX_ITERM2_PLACEHOLDER_BYTES: usize = 256;
/// Maximum decoded PNG scanline bytes admitted by the image boundary.
pub const MAX_ITERM2_DECODED_BYTES: usize = 64 * 1024 * 1024;
/// Maximum number of PNG chunks inspected in one image.
pub const MAX_ITERM2_PNG_CHUNKS: usize = 4_096;
/// Maximum aggregate ancillary PNG metadata bytes.
pub const MAX_ITERM2_PNG_METADATA_BYTES: usize = 64 * 1024;
/// The deterministic label used when inline media cannot be admitted.
pub const DEFAULT_ITERM2_PLACEHOLDER: &str = "[image unavailable]";

/// Stable classifications for iTerm2 media failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Iterm2MediaErrorKind {
    /// The request name contains OSC metadata delimiters or controls.
    InvalidName,
    /// The request name exceeds its bounded metadata budget.
    NameTooLong,
    /// The image dimensions violate the graphics bounds.
    InvalidDimensions,
    /// No image bytes were supplied.
    EmptyPayload,
    /// The image bytes exceed the iTerm2 payload bound.
    PayloadTooLarge,
    /// The encoded PNG is malformed or exceeds decoded safety limits.
    InvalidPng,
    /// The resource key or metadata no longer identifies current bytes.
    ResourceStale,
    /// The resource format is not an image format this backend can validate.
    ResourceInvalid,
    /// Route or encoding evidence did not prove this output path.
    CapabilityUnavailable,
    /// The route medium was not direct in-band output.
    TransferUnavailable,
    /// The complete serialized request exceeds the output bound.
    OutputTooLarge,
    /// A checked size calculation overflowed.
    ArithmeticOverflow,
    /// The output vector could not be reserved.
    AllocationFailed,
    /// The terminal session rejected output.
    Session,
}

/// Stable classifications for malformed or hostile PNG input.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Iterm2PngErrorKind {
    /// The PNG signature is absent.
    Signature,
    /// The first chunk is not a valid IHDR.
    Header,
    /// A chunk is truncated or appears after IEND.
    Chunk,
    /// A chunk CRC does not match its bytes.
    Checksum,
    /// Required IDAT/IEND chunks are absent.
    MissingData,
    /// PNG metadata exceeds its aggregate bound.
    MetadataTooLarge,
    /// PNG dimensions exceed the intrinsic image bound.
    Dimensions,
    /// The decoded scanlines exceed the decoded byte bound.
    DecodedTooLarge,
    /// The IDAT zlib stream is malformed or has the wrong decoded length.
    Data,
    /// PNG color type or bit depth is not supported by the validator.
    Format,
}

/// Error returned while validating, framing, or writing an iTerm2 image.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Iterm2MediaError {
    /// The image name contains a control or OSC metadata delimiter.
    InvalidName,
    /// The image name is too large for one bounded request.
    NameTooLong { bytes: usize, maximum: usize },
    /// The dimensions failed the shared graphics bounds.
    Dimensions(GraphicsPayloadError),
    /// The image has no bytes.
    EmptyPayload,
    /// The image payload exceeds the iTerm2 bound.
    PayloadTooLarge { bytes: usize, maximum: usize },
    /// The image bytes are not a bounded PNG.
    InvalidPng { kind: Iterm2PngErrorKind },
    /// The supplied graphics resource key is stale or has incompatible metadata.
    ResourceStale { error: GraphicsResourceError },
    /// The resource's declared dimensions do not match intrinsic PNG dimensions.
    ResourceMetadataMismatch { declared: GraphicsDimensions, intrinsic: GraphicsDimensions },
    /// The resource format is not PNG-compatible.
    ResourceFormatUnsupported { format: GraphicsEncoding },
    /// The profile does not positively prove iTerm2 image support.
    CapabilityUnavailable { evidence: CapabilityEvidenceRecord },
    /// The transfer does not positively prove direct in-band output.
    TransferUnavailable { media: TransferMedia },
    /// The transfer route has no positive current evidence.
    RouteUnavailable { route: TransferRoute },
    /// The profile and route evidence belong to different generations.
    GenerationMismatch { profile: u64, route: u64 },
    /// The supplied witnesses do not belong to the active terminal session.
    SessionGenerationMismatch { feature: u64, route: u64, active: u64 },
    /// The serialized request exceeds the complete output bound.
    OutputTooLarge { bytes: usize, maximum: usize },
    /// A checked size calculation overflowed.
    ArithmeticOverflow,
    /// The output vector could not be reserved.
    AllocationFailed { bytes: usize },
    /// The terminal session rejected the write.
    Session(SessionError),
}

impl Iterm2MediaError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> Iterm2MediaErrorKind {
        match self {
            Self::InvalidName => Iterm2MediaErrorKind::InvalidName,
            Self::NameTooLong { .. } => Iterm2MediaErrorKind::NameTooLong,
            Self::Dimensions(_) => Iterm2MediaErrorKind::InvalidDimensions,
            Self::EmptyPayload => Iterm2MediaErrorKind::EmptyPayload,
            Self::PayloadTooLarge { .. } => Iterm2MediaErrorKind::PayloadTooLarge,
            Self::InvalidPng { .. } => Iterm2MediaErrorKind::InvalidPng,
            Self::ResourceStale { .. } | Self::ResourceMetadataMismatch { .. } => {
                Iterm2MediaErrorKind::ResourceStale
            }
            Self::ResourceFormatUnsupported { .. } => Iterm2MediaErrorKind::ResourceInvalid,
            Self::CapabilityUnavailable { .. }
            | Self::GenerationMismatch { .. }
            | Self::SessionGenerationMismatch { .. }
            | Self::RouteUnavailable { .. } => Iterm2MediaErrorKind::CapabilityUnavailable,
            Self::TransferUnavailable { .. } => Iterm2MediaErrorKind::TransferUnavailable,
            Self::OutputTooLarge { .. } => Iterm2MediaErrorKind::OutputTooLarge,
            Self::ArithmeticOverflow => Iterm2MediaErrorKind::ArithmeticOverflow,
            Self::AllocationFailed { .. } => Iterm2MediaErrorKind::AllocationFailed,
            Self::Session(_) => Iterm2MediaErrorKind::Session,
        }
    }
}

impl fmt::Display for Iterm2MediaError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidName => formatter.write_str("iTerm2 image name is not OSC-safe"),
            Self::NameTooLong { bytes, maximum } => {
                write!(formatter, "iTerm2 image name is too large: {bytes} > {maximum}")
            }
            Self::Dimensions(error) => {
                write!(formatter, "iTerm2 image dimensions are invalid: {error}")
            }
            Self::EmptyPayload => formatter.write_str("iTerm2 image payload must not be empty"),
            Self::PayloadTooLarge { bytes, maximum } => {
                write!(formatter, "iTerm2 image payload is too large: {bytes} > {maximum}")
            }
            Self::InvalidPng { kind } => write!(formatter, "iTerm2 PNG is invalid: {kind:?}"),
            Self::ResourceStale { error } => {
                write!(formatter, "iTerm2 graphics resource is stale: {error}")
            }
            Self::ResourceMetadataMismatch { declared, intrinsic } => write!(
                formatter,
                "iTerm2 resource dimensions {}x{} do not match PNG {}x{}",
                declared.width, declared.height, intrinsic.width, intrinsic.height,
            ),
            Self::ResourceFormatUnsupported { format } => {
                write!(formatter, "iTerm2 resource format {format:?} is not PNG-compatible")
            }
            Self::CapabilityUnavailable { .. } => {
                formatter.write_str("iTerm2 image capability evidence is unavailable")
            }
            Self::TransferUnavailable { media } => {
                write!(formatter, "iTerm2 image transfer medium {media:?} is not direct")
            }
            Self::RouteUnavailable { route } => {
                write!(formatter, "iTerm2 image route {route:?} has no positive evidence")
            }
            Self::GenerationMismatch { profile, route } => write!(
                formatter,
                "iTerm2 image evidence generation {profile} does not match route generation {route}"
            ),
            Self::SessionGenerationMismatch { feature, route, active } => write!(
                formatter,
                "iTerm2 feature generation {feature} and route generation {route} do not match active session {active}"
            ),
            Self::OutputTooLarge { bytes, maximum } => {
                write!(formatter, "iTerm2 image output is too large: {bytes} > {maximum}")
            }
            Self::ArithmeticOverflow => formatter.write_str("iTerm2 image output size overflowed"),
            Self::AllocationFailed { bytes } => {
                write!(formatter, "iTerm2 image output allocation failed: {bytes} bytes")
            }
            Self::Session(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for Iterm2MediaError {}

impl From<SessionError> for Iterm2MediaError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

/// A validated image payload and render dimensions for OSC 1337.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Iterm2MediaImage {
    name: String,
    dimensions: GraphicsDimensions,
    payload: Vec<u8>,
    png: Iterm2PngMetadata,
}

/// Validated intrinsic and decoded bounds from one PNG payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Iterm2PngMetadata {
    intrinsic: GraphicsDimensions,
    decoded_bytes: usize,
    metadata_bytes: usize,
    chunks: usize,
}

impl Iterm2PngMetadata {
    /// Return the dimensions declared by the PNG IHDR.
    #[must_use]
    pub const fn intrinsic_dimensions(self) -> GraphicsDimensions {
        self.intrinsic
    }

    /// Return bounded decoded scanline bytes implied by IHDR.
    #[must_use]
    pub const fn decoded_bytes(self) -> usize {
        self.decoded_bytes
    }

    /// Return aggregate ancillary metadata bytes.
    #[must_use]
    pub const fn metadata_bytes(self) -> usize {
        self.metadata_bytes
    }

    /// Return the number of PNG chunks inspected.
    #[must_use]
    pub const fn chunks(self) -> usize {
        self.chunks
    }
}

/// Compatibility spelling for an iTerm2 inline-image input.
pub type Iterm2InlineImage = Iterm2MediaImage;
/// Compatibility spelling for an iTerm2 image input.
pub type Iterm2Image = Iterm2MediaImage;

impl Iterm2MediaImage {
    /// Validate one image payload without decoding or retaining terminal state.
    ///
    /// # Errors
    ///
    /// Returns an error when the name, dimensions, or payload exceeds the
    /// bounded image contract.
    pub fn new(
        name: impl Into<String>,
        width: u32,
        height: u32,
        payload: Vec<u8>,
    ) -> Result<Self, Iterm2MediaError> {
        let name = name.into();
        validate_name(&name)?;
        let dimensions =
            GraphicsDimensions::new(width, height).map_err(Iterm2MediaError::Dimensions)?;
        let png = validate_png(&payload)?;
        validate_image_dimensions(dimensions, png.intrinsic)?;
        Ok(Self { name, dimensions, payload, png })
    }

    /// Construct an image from borrowed bytes, validating before copying.
    ///
    /// # Errors
    ///
    /// Returns an error before allocation when the name, dimensions, payload,
    /// or PNG metadata is outside the bounded contract.
    pub fn from_bytes(
        name: impl Into<String>,
        width: u32,
        height: u32,
        payload: &[u8],
    ) -> Result<Self, Iterm2MediaError> {
        let name = name.into();
        validate_name(&name)?;
        let dimensions =
            GraphicsDimensions::new(width, height).map_err(Iterm2MediaError::Dimensions)?;
        let png = validate_png(payload)?;
        validate_image_dimensions(dimensions, png.intrinsic)?;
        let mut owned = Vec::new();
        owned
            .try_reserve_exact(payload.len())
            .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: payload.len() })?;
        owned.extend_from_slice(payload);
        Ok(Self { name, dimensions, payload: owned, png })
    }

    /// Construct an image from an exact current graphics-resource key.
    ///
    /// The ledger validates generation, format, dimensions, and payload
    /// before this adapter copies any bytes.
    ///
    /// # Errors
    ///
    /// Returns an error when the key is stale, not PNG-compatible, or its
    /// intrinsic PNG metadata disagrees with the ledger declaration.
    pub fn from_resource(
        ledger: &GraphicsResourceLedger,
        key: GraphicsResourceKey,
        name: impl Into<String>,
    ) -> Result<Self, Iterm2MediaError> {
        let metadata =
            ledger.lookup(key).map_err(|error| Iterm2MediaError::ResourceStale { error })?;
        if !matches!(metadata.format(), GraphicsEncoding::Png | GraphicsEncoding::Iterm2Image) {
            return Err(Iterm2MediaError::ResourceFormatUnsupported { format: metadata.format() });
        }
        let bytes = ledger.bytes(key).map_err(|error| Iterm2MediaError::ResourceStale { error })?;
        let image = Self::from_bytes(
            name,
            metadata.dimensions().width,
            metadata.dimensions().height,
            bytes,
        )?;
        if image.png.intrinsic != metadata.dimensions() {
            return Err(Iterm2MediaError::ResourceMetadataMismatch {
                declared: metadata.dimensions(),
                intrinsic: image.png.intrinsic,
            });
        }
        Ok(image)
    }

    /// Construct an unnamed image using iTerm2's default filename behavior.
    ///
    /// # Errors
    ///
    /// Returns an error when the dimensions or payload is outside the bounded
    /// image contract.
    pub fn unnamed(width: u32, height: u32, payload: Vec<u8>) -> Result<Self, Iterm2MediaError> {
        Self::new(String::new(), width, height, payload)
    }

    /// Construct a PNG image using the same opaque payload contract.
    ///
    /// # Errors
    ///
    /// Returns an error when the name, dimensions, or payload exceeds the
    /// bounded image contract.
    pub fn png(
        name: impl Into<String>,
        width: u32,
        height: u32,
        payload: Vec<u8>,
    ) -> Result<Self, Iterm2MediaError> {
        Self::new(name, width, height, payload)
    }

    /// Return the optional wire filename.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return checked image dimensions.
    #[must_use]
    pub const fn dimensions(&self) -> GraphicsDimensions {
        self.dimensions
    }

    /// Return the image width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.dimensions.width
    }

    /// Return the image height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.dimensions.height
    }

    /// Borrow the exact opaque image payload.
    #[must_use]
    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    /// Return the payload byte count.
    #[must_use]
    pub fn payload_bytes(&self) -> usize {
        self.payload.len()
    }

    /// Return the validated PNG metadata.
    #[must_use]
    pub const fn png_metadata(&self) -> Iterm2PngMetadata {
        self.png
    }
}

/// A complete, terminated OSC 1337 image request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Iterm2MediaFrame {
    bytes: Vec<u8>,
    feature_generation: u64,
    route_generation: u64,
}

/// Compatibility spelling for a complete iTerm2 inline-image frame.
pub type Iterm2InlineFrame = Iterm2MediaFrame;

impl Iterm2MediaFrame {
    /// Encode an image after checking independent encoding and route evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when positive encoding/route evidence is missing or
    /// the complete request exceeds the output budget.
    pub fn new(
        image: &Iterm2MediaImage,
        profile: &GraphicsCapabilityProfile,
        transfer: TransferCapability,
    ) -> Result<Self, Iterm2MediaError> {
        admit(image, profile, transfer)?;

        let mut metadata = Vec::new();
        metadata
            .try_reserve_exact(MAX_ITERM2_METADATA_BYTES)
            .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: MAX_ITERM2_METADATA_BYTES })?;
        metadata.extend_from_slice(ITERM2_OSC_PREFIX);
        if !image.name.is_empty() {
            metadata.extend_from_slice(b"name=");
            let name_len = base64_len(image.name.len())?;
            let mut encoded_name = Vec::new();
            encoded_name
                .try_reserve_exact(name_len)
                .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: name_len })?;
            encode_base64(image.name.as_bytes(), &mut encoded_name);
            metadata.extend_from_slice(&encoded_name);
            metadata.push(b';');
        }
        metadata.extend_from_slice(b"width=");
        append_decimal(&mut metadata, image.width());
        metadata.extend_from_slice(b"px");
        metadata.extend_from_slice(b";height=");
        append_decimal(&mut metadata, image.height());
        metadata.extend_from_slice(b"px");
        metadata.extend_from_slice(b";preserveAspectRatio=0;inline=1:");

        if metadata.len() > MAX_ITERM2_METADATA_BYTES {
            return Err(Iterm2MediaError::OutputTooLarge {
                bytes: metadata.len(),
                maximum: MAX_ITERM2_METADATA_BYTES,
            });
        }

        let encoded_len = base64_len(image.payload.len())?;
        let total = metadata
            .len()
            .checked_add(encoded_len)
            .and_then(|length| length.checked_add(ITERM2_OSC_TERMINATOR.len()))
            .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        if total > MAX_ITERM2_OUTPUT_BYTES {
            return Err(Iterm2MediaError::OutputTooLarge {
                bytes: total,
                maximum: MAX_ITERM2_OUTPUT_BYTES,
            });
        }
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(total)
            .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: total })?;
        bytes.extend_from_slice(&metadata);
        encode_base64(&image.payload, &mut bytes);
        bytes.extend_from_slice(ITERM2_OSC_TERMINATOR);
        debug_assert_eq!(bytes.len(), total);
        Ok(Self {
            bytes,
            feature_generation: profile.session_generation(),
            route_generation: transfer.route_evidence.session_generation,
        })
    }

    /// Return the complete OSC 1337 request.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the complete OSC 1337 request.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return the serialized request length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether this frame is empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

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

/// A deterministic cell-safe representation when inline media is unavailable.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Iterm2CellFallback {
    label: String,
    columns: u16,
    rows: u16,
}

impl Iterm2CellFallback {
    /// Construct a bounded placeholder for a cell rectangle.
    ///
    /// # Errors
    ///
    /// Returns an error when the cell rectangle or label is malformed or
    /// oversized.
    pub fn new(
        label: impl Into<String>,
        columns: u16,
        rows: u16,
    ) -> Result<Self, Iterm2MediaError> {
        if columns == 0 || rows == 0 {
            return Err(Iterm2MediaError::Dimensions(GraphicsPayloadError::ZeroDimension {
                axis: if columns == 0 {
                    crate::DimensionAxis::Width
                } else {
                    crate::DimensionAxis::Height
                },
            }));
        }
        let label_input = label.into();
        let label = bounded_label(&label_input)?;
        Ok(Self { label, columns, rows })
    }

    /// Return the placeholder text to lower into cells.
    #[must_use]
    pub fn label(&self) -> &str {
        &self.label
    }

    /// Return the reserved cell columns.
    #[must_use]
    pub const fn columns(&self) -> u16 {
        self.columns
    }

    /// Return the reserved cell rows.
    #[must_use]
    pub const fn rows(&self) -> u16 {
        self.rows
    }
}

impl Default for Iterm2CellFallback {
    fn default() -> Self {
        Self { label: String::from(DEFAULT_ITERM2_PLACEHOLDER), columns: 1, rows: 1 }
    }
}

/// Output selected by an iTerm2 backend without claiming compositor state.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Iterm2MediaRender {
    /// One complete OSC 1337 request.
    Inline(Iterm2MediaFrame),
    /// A deterministic cell placeholder.
    Cell(Iterm2CellFallback),
}

impl Iterm2MediaRender {
    /// Return whether the inline-image path was selected.
    #[must_use]
    pub const fn is_inline(&self) -> bool {
        matches!(self, Self::Inline(_))
    }

    /// Return whether the cell fallback path was selected.
    #[must_use]
    pub const fn is_cell_fallback(&self) -> bool {
        matches!(self, Self::Cell(_))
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

    /// Encode one complete inline-image request.
    ///
    /// # Errors
    ///
    /// Returns an error when independent capability evidence or bounded image
    /// output admission fails.
    pub fn encode(&self, image: &Iterm2MediaImage) -> Result<Iterm2MediaFrame, Iterm2MediaError> {
        let (Some(profile), Some(transfer)) = (self.profile.as_ref(), self.transfer) else {
            return Err(Iterm2MediaError::CapabilityUnavailable {
                evidence: CapabilityEvidenceRecord::unknown(0),
            });
        };
        Iterm2MediaFrame::new(image, profile, transfer)
    }

    /// Select inline media or a deterministic cell fallback.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed image input that cannot safely fall back.
    pub fn render(
        &self,
        image: &Iterm2MediaImage,
        fallback: Iterm2CellFallback,
    ) -> Result<Iterm2MediaRender, Iterm2MediaError> {
        match self.encode(image) {
            Ok(frame) => Ok(Iterm2MediaRender::Inline(frame)),
            Err(error) if is_fallback_safe(&error) => Ok(Iterm2MediaRender::Cell(fallback)),
            Err(error) => Err(error),
        }
    }

    /// Write one complete inline-image request.
    ///
    /// # Errors
    ///
    /// Returns an error when encoding or the terminal session rejects output.
    pub fn write_to<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
        image: &Iterm2MediaImage,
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
        self.encode(image)?.write_to(session)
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

/// Encode one image using explicit independent capability witnesses.
///
/// # Errors
///
/// Returns an error when independent capability evidence or bounded image
/// output admission fails.
pub fn encode_iterm2_media(
    image: &Iterm2MediaImage,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<Vec<u8>, Iterm2MediaError> {
    Iterm2MediaFrame::new(image, profile, transfer).map(Iterm2MediaFrame::into_bytes)
}

/// Encode and write one complete image using explicit capability witnesses.
///
/// # Errors
///
/// Returns an error when independent capability evidence, bounded image
/// output admission, or the terminal session rejects the operation.
pub fn write_iterm2_media<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    image: &Iterm2MediaImage,
    profile: &GraphicsCapabilityProfile,
    transfer: TransferCapability,
) -> Result<WriteReceipt, Iterm2MediaError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    admit_session(session, profile, transfer)?;
    Iterm2MediaFrame::new(image, profile, transfer)?.write_to(session)
}

fn admit(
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

fn validate_name(name: &str) -> Result<(), Iterm2MediaError> {
    if name.len() > MAX_ITERM2_NAME_BYTES {
        return Err(Iterm2MediaError::NameTooLong {
            bytes: name.len(),
            maximum: MAX_ITERM2_NAME_BYTES,
        });
    }
    if name.bytes().any(|byte| byte < 0x20 || byte == 0x7f || matches!(byte, b';' | b':' | b'\x1b'))
    {
        return Err(Iterm2MediaError::InvalidName);
    }
    Ok(())
}

fn bounded_label(label: &str) -> Result<String, Iterm2MediaError> {
    let label = if label.is_empty() { DEFAULT_ITERM2_PLACEHOLDER } else { label };
    if label.len() > MAX_ITERM2_PLACEHOLDER_BYTES {
        return Err(Iterm2MediaError::NameTooLong {
            bytes: label.len(),
            maximum: MAX_ITERM2_PLACEHOLDER_BYTES,
        });
    }
    if label.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err(Iterm2MediaError::InvalidName);
    }
    Ok(label.to_owned())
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

fn base64_len(bytes: usize) -> Result<usize, Iterm2MediaError> {
    bytes
        .checked_add(2)
        .and_then(|length| (length / 3).checked_mul(4))
        .ok_or(Iterm2MediaError::ArithmeticOverflow)
}

fn append_decimal(output: &mut Vec<u8>, mut value: u32) {
    let mut digits = [0; 10];
    let mut index = digits.len();
    loop {
        index -= 1;
        digits[index] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    output.extend_from_slice(&digits[index..]);
}

fn validate_image_dimensions(
    dimensions: GraphicsDimensions,
    intrinsic: GraphicsDimensions,
) -> Result<(), Iterm2MediaError> {
    GraphicsDimensions::new(dimensions.width, dimensions.height)
        .map_err(Iterm2MediaError::Dimensions)?;
    GraphicsDimensions::new(intrinsic.width, intrinsic.height)
        .map_err(|_| Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Dimensions })?;
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "The bounded PNG parser keeps chunk ordering, checksum, and resource accounting in one pass."
)]
fn validate_png(payload: &[u8]) -> Result<Iterm2PngMetadata, Iterm2MediaError> {
    const SIGNATURE: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if payload.is_empty() {
        return Err(Iterm2MediaError::EmptyPayload);
    }
    if payload.len() > MAX_ITERM2_PAYLOAD_BYTES {
        return Err(Iterm2MediaError::PayloadTooLarge {
            bytes: payload.len(),
            maximum: MAX_ITERM2_PAYLOAD_BYTES,
        });
    }
    if payload.len() < SIGNATURE.len() || &payload[..SIGNATURE.len()] != SIGNATURE {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Signature });
    }

    let mut offset = SIGNATURE.len();
    let mut chunks = 0_usize;
    let mut saw_ihdr = false;
    let mut saw_idat = false;
    let mut saw_iend = false;
    let mut metadata_bytes = 0_usize;
    let mut idat_bytes = 0_usize;
    let mut requires_palette = false;
    let mut saw_palette = false;
    let mut idat = Vec::new();
    let mut intrinsic = None;
    let mut decoded_bytes = 0_usize;
    while offset < payload.len() {
        if chunks >= MAX_ITERM2_PNG_CHUNKS {
            return Err(Iterm2MediaError::InvalidPng {
                kind: Iterm2PngErrorKind::MetadataTooLarge,
            });
        }
        let length = read_u32(payload, offset)
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk })?
            as usize;
        let data_start = offset.checked_add(8).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        let data_end =
            data_start.checked_add(length).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        let crc_end = data_end.checked_add(4).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
        if crc_end > payload.len() {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
        }
        let chunk_type = &payload[offset + 4..data_start];
        let data = &payload[data_start..data_end];
        let expected_crc = read_u32(payload, data_end)
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk })?;
        if crc32(chunk_type, data) != expected_crc {
            return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Checksum });
        }
        chunks += 1;
        offset = crc_end;

        if !saw_ihdr {
            if chunk_type != b"IHDR" || length != 13 {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header });
            }
            let width = read_u32(data, 0)
                .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?;
            let height = read_u32(data, 4)
                .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?;
            let dimensions = GraphicsDimensions::new(width, height).map_err(|_| {
                Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Dimensions }
            })?;
            let bit_depth = data[8];
            let color_type = data[9];
            let compression = data[10];
            let filter = data[11];
            let interlace = data[12];
            let channels = match (color_type, bit_depth) {
                (0, 1 | 2 | 4 | 8 | 16) | (3, 1 | 2 | 4 | 8) => 1_u64,
                (2 | 6, 8 | 16) => u64::from(if color_type == 2 { 3_u8 } else { 4_u8 }),
                (4, 8 | 16) => 2,
                _ => {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
            };
            requires_palette = color_type == 3;
            if compression != 0 || filter != 0 || interlace != 0 {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
            }
            let bits = u64::from(bit_depth);
            let row_bits = u64::from(width)
                .checked_mul(channels)
                .and_then(|value| value.checked_mul(bits))
                .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
            let row_bytes =
                row_bits.checked_add(7).ok_or(Iterm2MediaError::ArithmeticOverflow)? / 8;
            let scanline_bytes = row_bytes
                .checked_add(1)
                .and_then(|value| value.checked_mul(u64::from(height)))
                .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
            if scanline_bytes > MAX_ITERM2_DECODED_BYTES as u64 {
                return Err(Iterm2MediaError::InvalidPng {
                    kind: Iterm2PngErrorKind::DecodedTooLarge,
                });
            }
            decoded_bytes = usize::try_from(scanline_bytes).map_err(|_| {
                Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge }
            })?;
            intrinsic = Some(dimensions);
            saw_ihdr = true;
            continue;
        }

        match chunk_type {
            b"IHDR" => {
                return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header });
            }
            b"IDAT" => {
                if requires_palette && !saw_palette {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                idat.try_reserve_exact(length)
                    .map_err(|_| Iterm2MediaError::AllocationFailed { bytes: length })?;
                idat.extend_from_slice(data);
                idat_bytes =
                    idat_bytes.checked_add(length).ok_or(Iterm2MediaError::ArithmeticOverflow)?;
                saw_idat = saw_idat || length > 0;
            }
            b"IEND" => {
                if length != 0 {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
                }
                saw_iend = true;
                if offset != payload.len() {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Chunk });
                }
            }
            b"PLTE" => {
                if saw_palette || data.is_empty() || data.len() % 3 != 0 {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                saw_palette = true;
            }
            _ => {
                if chunk_type.first().is_some_and(u8::is_ascii_uppercase) {
                    return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Format });
                }
                metadata_bytes = metadata_bytes
                    .checked_add(length)
                    .ok_or(Iterm2MediaError::ArithmeticOverflow)?;
                if metadata_bytes > MAX_ITERM2_PNG_METADATA_BYTES {
                    return Err(Iterm2MediaError::InvalidPng {
                        kind: Iterm2PngErrorKind::MetadataTooLarge,
                    });
                }
            }
        }
        if saw_iend {
            break;
        }
    }
    if !saw_ihdr || !saw_idat || idat_bytes == 0 || !saw_iend {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::MissingData });
    }
    let decoded = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&idat, decoded_bytes)
        .map_err(|_| Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Data })?;
    if decoded.len() != decoded_bytes {
        return Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Data });
    }
    Ok(Iterm2PngMetadata {
        intrinsic: intrinsic
            .ok_or(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Header })?,
        decoded_bytes,
        metadata_bytes,
        chunks,
    })
}

fn read_u32(bytes: &[u8], offset: usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let value = bytes.get(offset..end)?;
    Some(u32::from_be_bytes([value[0], value[1], value[2], value[3]]))
}

fn crc32(chunk_type: &[u8], data: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in chunk_type.iter().chain(data) {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, GraphicsResourceId,
        GraphicsResourceInput, GraphicsResourceKind, TransferCapabilityObservation, TransferLimits,
        TransferReplyExpectation,
    };

    fn evidence(generation: u64) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
            generation,
            1,
        )
    }

    fn backend(generation: u64) -> Iterm2MediaBackend {
        let evidence = evidence(generation);
        let mut profile = GraphicsCapabilityProfile::unknown(generation);
        profile
            .merge_encoding(GraphicsEncoding::Iterm2Image, evidence)
            .unwrap_or_else(|_| panic!("iTerm2 evidence"));
        let route = crate::TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let transfer = TransferCapabilities::from_observations(
            route,
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                evidence,
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        Iterm2MediaBackend::from_capabilities(profile, transfer)
    }

    fn tiny_png() -> &'static [u8] {
        &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x04, 0x00, 0x00,
            0x00, 0xb5, 0x1c, 0x0c, 0x02, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78,
            0xda, 0x63, 0x64, 0xf8, 0x0f, 0x00, 0x01, 0x05, 0x01, 0x01, 0x27, 0x18, 0xe3, 0x66,
            0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ]
    }

    fn png_chunk(kind: [u8; 4], data: &[u8]) -> Vec<u8> {
        let mut chunk = Vec::with_capacity(data.len().saturating_add(12));
        let length = u32::try_from(data.len()).unwrap_or(u32::MAX);
        chunk.extend_from_slice(&length.to_be_bytes());
        chunk.extend_from_slice(&kind);
        chunk.extend_from_slice(data);
        chunk.extend_from_slice(&crc32(&kind, data).to_be_bytes());
        chunk
    }

    fn synthetic_png(width: u32, height: u32, metadata_bytes: usize) -> Vec<u8> {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut header = [0_u8; 13];
        header[..4].copy_from_slice(&width.to_be_bytes());
        header[4..8].copy_from_slice(&height.to_be_bytes());
        header[8] = 8;
        header[9] = 6;
        png.extend_from_slice(&png_chunk(*b"IHDR", &header));
        if metadata_bytes > 0 {
            png.extend_from_slice(&png_chunk(*b"tEXt", &vec![b'x'; metadata_bytes]));
        }
        png.extend_from_slice(&png_chunk(*b"IDAT", b"\x78\x9c"));
        png.extend_from_slice(&png_chunk(*b"IEND", &[]));
        png
    }

    #[test]
    fn exact_profile_vector_is_complete_and_bel_terminated() {
        let image = Iterm2MediaImage::new("fixture.png", 12, 4, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let frame = backend(7).encode(&image).unwrap_or_else(|_| panic!("valid frame"));
        assert_eq!(
            frame.as_bytes(),
            b"\x1b]1337;File=name=Zml4dHVyZS5wbmc=;width=12px;height=4px;preserveAspectRatio=0;inline=1:iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=\x07"
        );
    }

    #[test]
    fn evidence_is_independent_from_kitty_or_png_support() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let mut profile = GraphicsCapabilityProfile::unknown(7);
        let evidence = evidence(7);
        profile
            .merge_encoding(GraphicsEncoding::Iterm2Image, evidence)
            .unwrap_or_else(|_| panic!("iTerm2 evidence"));
        let backend = backend(7);
        let transfer = backend.transfer().unwrap_or_else(|| panic!("transfer witness"));
        let frame = Iterm2MediaFrame::new(&image, &profile, transfer)
            .unwrap_or_else(|_| panic!("independent iTerm2 frame"));
        assert!(frame.as_bytes().starts_with(ITERM2_OSC_PREFIX));
        assert!(!profile.supports_encoding(GraphicsEncoding::Png));
        assert!(!profile.supports_encoding(GraphicsEncoding::Sixel));
    }

    #[test]
    fn route_identity_without_positive_evidence_falls_back() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let profile = backend(7).profile().unwrap_or_else(|| panic!("profile witness"));
        let route = crate::TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::TerminalName,
                CapabilityConfidence::Confirmed,
                7,
                1,
            ),
        );
        let transfer = TransferCapabilities::from_observations(
            route,
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                evidence(7),
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        )
        .get(TransferMedia::Direct);
        let fallback = Iterm2CellFallback::default();
        let render = Iterm2MediaBackend::new(profile, transfer)
            .render(&image, fallback.clone())
            .unwrap_or_else(|_| panic!("fallback render"));
        assert_eq!(render, Iterm2MediaRender::Cell(fallback));
    }

    #[test]
    fn missing_evidence_selects_deterministic_cell_fallback() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let fallback = Iterm2CellFallback::new("[image unavailable]", 2, 3)
            .unwrap_or_else(|_| panic!("valid fallback"));
        let transfer = backend(7).transfer().unwrap_or_else(|| panic!("transfer witness"));
        let rendered = Iterm2MediaBackend::new(GraphicsCapabilityProfile::unknown(7), transfer)
            .render(&image, fallback.clone())
            .unwrap_or_else(|_| panic!("fallback render"));
        assert_eq!(rendered, Iterm2MediaRender::Cell(fallback));
    }

    #[test]
    fn bounds_and_metadata_controls_fail_closed() {
        assert!(matches!(
            Iterm2MediaImage::new("bad;name", 1, 1, tiny_png().to_vec()),
            Err(Iterm2MediaError::InvalidName)
        ));
        assert!(matches!(
            Iterm2MediaImage::new("name", MAX_ITERM2_DIMENSION + 1, 1, tiny_png().to_vec()),
            Err(Iterm2MediaError::Dimensions(_))
        ));
        assert!(matches!(
            Iterm2MediaImage::new("name", 1, 1, Vec::new()),
            Err(Iterm2MediaError::EmptyPayload)
        ));
        assert!(matches!(
            Iterm2MediaImage::new("name", 1, 1, vec![0; MAX_ITERM2_PAYLOAD_BYTES + 1]),
            Err(Iterm2MediaError::PayloadTooLarge { .. })
        ));
    }

    #[test]
    fn hostile_png_metadata_and_decoded_bounds_fail_closed() {
        assert!(matches!(
            Iterm2MediaImage::unnamed(1, 1, synthetic_png(4_096, 4_096, 0)),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge })
        ));
        assert!(matches!(
            Iterm2MediaImage::unnamed(1, 1, synthetic_png(1, 1, MAX_ITERM2_PNG_METADATA_BYTES + 1)),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::MetadataTooLarge })
        ));
        let mut corrupt = tiny_png().to_vec();
        corrupt[29] ^= 1;
        assert!(matches!(
            Iterm2MediaImage::unnamed(1, 1, corrupt),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Checksum })
        ));
    }

    #[test]
    fn graphics_resource_copy_is_prevalidated_and_stale_keys_fail() {
        let mut ledger = GraphicsResourceLedger::new();
        let id = GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id"));
        let key = ledger
            .insert(GraphicsResourceInput::new(
                id,
                GraphicsResourceKind::Media,
                GraphicsEncoding::Png,
                1,
                1,
                tiny_png(),
            ))
            .unwrap_or_else(|_| panic!("resource insert"));
        let image = Iterm2MediaImage::from_resource(&ledger, key, "resource.png")
            .unwrap_or_else(|_| panic!("resource image"));
        assert_eq!(
            image.png_metadata().intrinsic_dimensions(),
            GraphicsDimensions { width: 1, height: 1 }
        );
        let _ = ledger.replace(GraphicsResourceInput::new(
            id,
            GraphicsResourceKind::Media,
            GraphicsEncoding::Png,
            1,
            1,
            &tiny_png()[..tiny_png().len() - 1],
        ));
        assert!(matches!(
            Iterm2MediaImage::from_resource(&ledger, key, "stale.png"),
            Err(Iterm2MediaError::ResourceStale { .. })
        ));
    }

    #[test]
    fn partial_write_is_lifecycle_cleaned_before_later_output() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let frame = backend(7).encode(&image).unwrap_or_else(|_| panic!("valid frame"));
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(10, crate::TerminalIoError::Failed);
        let mut session = TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("headless session"));
        session
            .reconnect_probes(
                crate::ProbeGeneration::new(7, "iterm2").unwrap_or_else(|_| panic!("generation")),
                0,
            )
            .unwrap_or_else(|_| panic!("reconnect"));
        assert!(frame.write_to(&mut session).is_err());
        assert!(session.io().output().ends_with(b"\x1b\\"));
        assert!(session.output_is_fenced());
        backend(7).cleanup(&mut session).unwrap_or_else(|_| panic!("cleanup clears fence"));
        session.write_frame(b"later").unwrap_or_else(|_| panic!("cleanup permits output"));
        assert!(session.io().output().ends_with(b"later"));
    }

    #[test]
    fn reset_does_not_claim_or_emit_retained_compositor_state() {
        let mut backend = backend(7);
        backend.reset();
        assert!(!backend.is_enabled());
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        assert!(matches!(
            backend.encode(&image),
            Err(Iterm2MediaError::CapabilityUnavailable { .. })
        ));
        let io = FakeTerminalIo::default();
        let mut session = TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("headless session"));
        backend.cleanup(&mut session).unwrap_or_else(|_| panic!("cleanup"));
        assert!(session.io().output().is_empty());
    }

    #[test]
    fn mismatched_feature_and_route_witnesses_fail_closed() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let feature = backend(7).profile().unwrap_or_else(|| panic!("profile witness"));
        let route = backend(8).transfer().unwrap_or_else(|| panic!("route witness"));
        assert!(matches!(
            Iterm2MediaFrame::new(&image, &feature, route),
            Err(Iterm2MediaError::GenerationMismatch { profile: 7, route: 8 })
        ));
    }

    #[test]
    fn stale_session_witness_rejects_direct_frame_write() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let frame = backend(7).encode(&image).unwrap_or_else(|_| panic!("valid frame"));
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .unwrap_or_else(|_| panic!("headless session"));
        assert!(matches!(
            frame.write_to(&mut session),
            Err(Iterm2MediaError::SessionGenerationMismatch { .. })
        ));
    }

    #[test]
    fn failed_terminator_cleanup_is_fenced_and_retryable() {
        let image = Iterm2MediaImage::unnamed(1, 1, tiny_png().to_vec())
            .unwrap_or_else(|_| panic!("valid image"));
        let frame = backend(7).encode(&image).unwrap_or_else(|_| panic!("valid frame"));
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(8));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Ok(2));
        let mut session = TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("headless session"));
        session
            .reconnect_probes(
                crate::ProbeGeneration::new(7, "iterm2").unwrap_or_else(|_| panic!("generation")),
                0,
            )
            .unwrap_or_else(|_| panic!("reconnect"));
        assert!(frame.write_to(&mut session).is_err());
        assert!(session.output_is_fenced());
        assert!(backend(7).cleanup(&mut session).is_err());
        assert!(session.output_is_fenced());
        assert!(backend(7).cleanup(&mut session).is_ok());
        assert!(!session.output_is_fenced());
        session.write_frame(b"later").unwrap_or_else(|_| panic!("retry output"));
    }
}
