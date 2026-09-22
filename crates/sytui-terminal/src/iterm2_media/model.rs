use core::fmt;

use crate::{
    CapabilityEvidenceRecord, GraphicsDimensions, GraphicsEncoding, GraphicsPayloadError,
    GraphicsResourceError, SessionError, TransferMedia, TransferRoute,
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
    /// A decoded scanline begins with an unsupported filter byte.
    Filter,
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

pub(super) struct Iterm2MediaImage<'a> {
    pub(super) name: &'a str,
    pub(super) dimensions: GraphicsDimensions,
    pub(super) payload: &'a [u8],
}

/// Validated intrinsic and decoded bounds from one PNG payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Iterm2PngMetadata {
    pub(super) intrinsic: GraphicsDimensions,
    pub(super) decoded_bytes: usize,
    pub(super) metadata_bytes: usize,
    pub(super) chunks: usize,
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

/// A complete, terminated OSC 1337 image request.
#[derive(Debug, Eq, PartialEq)]
pub struct Iterm2MediaFrame {
    pub(super) bytes: Vec<u8>,
    pub(super) feature_generation: u64,
    pub(super) route_generation: u64,
}

/// Compatibility spelling for a complete iTerm2 inline-image frame.
pub type Iterm2InlineFrame = Iterm2MediaFrame;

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
        let label = super::validation::bounded_label(&label_input)?;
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
#[derive(Debug, Eq, PartialEq)]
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
