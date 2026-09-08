//! Bounded, stateless DEC Sixel media lowering.
//!
//! Sixel is intentionally kept separate from retained Kitty placement state:
//! every draw carries its absolute cursor position and complete image data.
//! Callers own clearing the previous region before a redraw.  No output is
//! emitted unless current Sixel, route, and transfer evidence all agree.

use core::fmt;
use std::num::NonZeroU64;

use crate::{
    CapabilityEvidenceRecord, GraphicsCapabilityProfile, GraphicsEncoding, MAX_GRAPHICS_DIMENSION,
    MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, TransferCapabilities, TransferMedia,
    TransferRoute, TransferRouteEvidence,
};

/// Maximum Sixel image width or height in pixels.
pub const MAX_SIXEL_DIMENSION: u32 = MAX_GRAPHICS_DIMENSION;
/// Maximum Sixel image pixel area.
pub const MAX_SIXEL_PIXELS: u64 = MAX_GRAPHICS_PIXELS;
/// Maximum complete Sixel output bytes.
pub const MAX_SIXEL_ENCODED_BYTES: usize = MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES;
/// Maximum cell fallback bytes retained by one render result.
pub const MAX_SIXEL_FALLBACK_BYTES: usize = MAX_SIXEL_ENCODED_BYTES;
/// Number of colors in the fixed 6x6x6 Sixel palette.
pub const MAX_SIXEL_PALETTE_ENTRIES: usize = 216;
/// Maximum height-by-palette work admitted before encoding begins.
pub const MAX_SIXEL_WORK: usize = 524_288;
const TRANSPARENT_INDEX: u8 = 216;

/// A protocol-specific Sixel draw witness.
///
/// Sixel support alone is insufficient: the route and direct transfer medium
/// must also be independently proven for the same terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelCapabilityProfile {
    /// Protocol-specific Sixel evidence.
    pub sixel: CapabilityEvidenceRecord,
    /// Independent route evidence for the transfer endpoint.
    pub route: TransferRouteEvidence,
    /// Independent direct-transfer evidence for the route.
    pub transfer: TransferCapabilities,
}

impl SixelCapabilityProfile {
    /// Adapt the shared graphics profile without inferring support from Kitty
    /// or route identity.
    #[must_use]
    pub const fn from_graphics_profile(profile: &GraphicsCapabilityProfile) -> Self {
        let generation = profile.session_generation();
        Self {
            sixel: profile.encoding(GraphicsEncoding::Sixel),
            route: TransferRouteEvidence::new(
                TransferRoute::Unknown,
                CapabilityEvidenceRecord::unknown(generation),
            ),
            transfer: TransferCapabilities::unknown(),
        }
    }

    /// Compatibility spelling for [`Self::from_graphics_profile`].
    #[must_use]
    pub const fn from_profile(profile: &GraphicsCapabilityProfile) -> Self {
        Self::from_graphics_profile(profile)
    }

    /// Combine Sixel, route, and direct-transfer evidence for one endpoint.
    #[must_use]
    pub const fn from_parts(
        profile: &GraphicsCapabilityProfile,
        route: TransferRouteEvidence,
        transfer: TransferCapabilities,
    ) -> Self {
        Self { sixel: profile.encoding(GraphicsEncoding::Sixel), route, transfer }
    }

    /// Construct an adapter from one already-correlated evidence record.
    #[must_use]
    pub const fn from_evidence(evidence: CapabilityEvidenceRecord) -> Self {
        Self {
            sixel: evidence,
            route: TransferRouteEvidence::new(
                TransferRoute::Unknown,
                CapabilityEvidenceRecord::unknown(evidence.session_generation),
            ),
            transfer: TransferCapabilities::unknown(),
        }
    }

    /// Return the Sixel evidence record.
    #[must_use]
    pub const fn evidence(self) -> CapabilityEvidenceRecord {
        self.sixel
    }

    /// Return the evidence generation.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.sixel.session_generation
    }

    /// Return whether this evidence is positive for `session_generation`.
    #[must_use]
    pub fn supports_for(self, session_generation: u64) -> bool {
        self.sixel.is_current(session_generation)
            && self.sixel.enables()
            && self.route.route.is_supported()
            && self.route.evidence.is_current(session_generation)
            && self.route.evidence.enables()
            && self.transfer.session_generation == session_generation
            && self.transfer.route == self.route.route
            && self.transfer.supports(TransferMedia::Direct)
    }
}

/// Compatibility spelling for a Sixel capability projection.
pub type SixelCapabilities = SixelCapabilityProfile;

/// Absolute one-based terminal-cell origin for one Sixel image.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelPlacement {
    /// One-based terminal column.
    pub column: u16,
    /// One-based terminal row.
    pub row: u16,
}

impl SixelPlacement {
    /// Construct an absolute one-based placement.
    #[must_use]
    pub const fn new(column: u16, row: u16) -> Self {
        Self { column, row }
    }
}

/// Stable owner identity used to authorize a draw-issued clear.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct SixelOwnerId(NonZeroU64);

impl SixelOwnerId {
    /// Construct a non-zero owner identity.
    ///
    /// # Errors
    ///
    /// Returns [`SixelError::InvalidOwner`] for zero.
    pub const fn new(value: u64) -> Result<Self, SixelError> {
        match NonZeroU64::new(value) {
            Some(value) => Ok(Self(value)),
            None => Err(SixelError::InvalidOwner),
        }
    }

    /// Return the numeric owner identity.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Cell viewport bound captured by a Sixel draw.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelViewport {
    /// Viewport columns.
    pub columns: u16,
    /// Viewport rows.
    pub rows: u16,
}

impl SixelViewport {
    /// Construct a viewport bound.
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self { columns, rows }
    }
}

/// Opaque authority issued by a successful draw for one clear operation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelClearAuthority {
    placement: SixelPlacement,
    columns: u16,
    rows: u16,
    owner: SixelOwnerId,
    session_generation: u64,
    viewport: SixelViewport,
}

impl SixelClearAuthority {
    /// Return the owner that issued this authority.
    #[must_use]
    pub const fn owner(self) -> SixelOwnerId {
        self.owner
    }

    /// Return the draw session generation.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }

    /// Return the draw viewport bound.
    #[must_use]
    pub const fn viewport(self) -> SixelViewport {
        self.viewport
    }
}

/// Borrowed RGBA image region for one stateless Sixel draw.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SixelImageRegion<'a> {
    /// Absolute one-based terminal-cell origin.
    pub placement: SixelPlacement,
    /// Image width in pixels.
    pub width: u32,
    /// Image height in pixels.
    pub height: u32,
    /// Row-major RGBA pixels.
    pub rgba: &'a [u8],
    /// Optional owner that receives the draw-issued clear authority.
    pub owner: Option<SixelOwnerId>,
    /// Optional viewport bound for the clear authority.
    pub viewport: Option<SixelViewport>,
    /// Cell columns covered by the draw, when clear authority is requested.
    pub clear_columns: u16,
    /// Cell rows covered by the draw, when clear authority is requested.
    pub clear_rows: u16,
}

impl<'a> SixelImageRegion<'a> {
    /// Construct a borrowed RGBA region.  Dimensions and bytes are checked by
    /// [`SixelEncoder::encode_for_session`].
    #[must_use]
    pub const fn new(column: u16, row: u16, width: u32, height: u32, rgba: &'a [u8]) -> Self {
        Self {
            placement: SixelPlacement::new(column, row),
            width,
            height,
            rgba,
            owner: None,
            viewport: None,
            clear_columns: 0,
            clear_rows: 0,
        }
    }

    /// Construct a region from an explicit placement.
    #[must_use]
    pub const fn at(placement: SixelPlacement, width: u32, height: u32, rgba: &'a [u8]) -> Self {
        Self {
            placement,
            width,
            height,
            rgba,
            owner: None,
            viewport: None,
            clear_columns: 0,
            clear_rows: 0,
        }
    }

    /// Bind an owner for a draw-issued clear authority.
    #[must_use]
    pub const fn with_owner(mut self, owner: SixelOwnerId) -> Self {
        self.owner = Some(owner);
        self
    }

    /// Bind the current cell viewport for a draw-issued clear authority.
    #[must_use]
    pub const fn with_viewport(mut self, viewport: SixelViewport) -> Self {
        self.viewport = Some(viewport);
        self
    }

    /// Set the cell footprint that a draw-issued clear may erase.
    #[must_use]
    pub const fn with_clear_footprint(mut self, columns: u16, rows: u16) -> Self {
        self.clear_columns = columns;
        self.clear_rows = rows;
        self
    }
}

/// Compatibility spelling for an image region.
pub type SixelRegion<'a> = SixelImageRegion<'a>;

/// Stable classification for Sixel validation and output failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelErrorKind {
    /// Sixel has no current positive capability evidence.
    EncodingUnavailable,
    /// The one-based terminal placement is invalid or overflows its region.
    InvalidPlacement,
    /// An owner identity is zero.
    InvalidOwner,
    /// An image dimension is zero.
    ZeroDimension,
    /// An image dimension exceeds the hard bound.
    DimensionLimitExceeded,
    /// An image pixel area exceeds the hard bound.
    PixelLimitExceeded,
    /// RGBA bytes do not match the declared dimensions.
    PixelDataLengthMismatch,
    /// A partially transparent pixel cannot be represented by Sixel.
    UnsupportedAlpha,
    /// The image contains no opaque pixels after transparent pixels are unset.
    NoVisiblePixels,
    /// Height multiplied by the fixed palette would exceed the work bound.
    WorkLimitExceeded,
    /// Cell fallback bytes exceed the hard output bound.
    FallbackLimitExceeded,
    /// Encoded bytes exceed the hard output bound.
    EncodedLimitExceeded,
    /// A bounded output allocation was rejected.
    AllocationFailed,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// A clear authority is missing, stale, or outside its viewport.
    InvalidClearAuthority,
}

/// Error returned when a Sixel draw or clear cannot be admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelError {
    /// The profile did not prove Sixel support for its current generation.
    EncodingUnavailable,
    /// The one-based terminal placement is invalid or overflows its region.
    InvalidPlacement,
    /// An owner identity is zero.
    InvalidOwner,
    /// An image dimension is zero.
    ZeroDimension,
    /// An image dimension exceeds the hard bound.
    DimensionLimitExceeded {
        /// Supplied dimension.
        actual: u32,
        /// Hard dimension bound.
        maximum: u32,
    },
    /// An image pixel area exceeds the hard bound.
    PixelLimitExceeded {
        /// Supplied pixel area.
        actual: u64,
        /// Hard pixel bound.
        maximum: u64,
    },
    /// RGBA bytes do not match the declared dimensions.
    PixelDataLengthMismatch {
        /// Required byte count.
        expected: usize,
        /// Supplied byte count.
        actual: usize,
    },
    /// A partially transparent pixel cannot be represented by Sixel.
    UnsupportedAlpha {
        /// Supplied alpha value.
        alpha: u8,
    },
    /// The image contains no opaque pixels after transparent pixels are unset.
    NoVisiblePixels,
    /// Height multiplied by the fixed palette would exceed the work bound.
    WorkLimitExceeded {
        /// Projected height-by-palette work.
        actual: usize,
        /// Hard work bound.
        maximum: usize,
    },
    /// Cell fallback bytes exceed the hard output bound.
    FallbackLimitExceeded {
        /// Supplied fallback bytes.
        actual: usize,
        /// Hard fallback bound.
        maximum: usize,
    },
    /// Encoded bytes exceed the hard output bound.
    EncodedLimitExceeded {
        /// Projected output bytes.
        actual: usize,
        /// Hard output bound.
        maximum: usize,
    },
    /// A bounded output allocation was rejected.
    AllocationFailed {
        /// Requested additional bytes.
        bytes: usize,
    },
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// A clear authority is missing, stale, or outside its viewport.
    InvalidClearAuthority,
}

impl SixelError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> SixelErrorKind {
        match self {
            Self::EncodingUnavailable => SixelErrorKind::EncodingUnavailable,
            Self::InvalidPlacement => SixelErrorKind::InvalidPlacement,
            Self::InvalidOwner => SixelErrorKind::InvalidOwner,
            Self::ZeroDimension => SixelErrorKind::ZeroDimension,
            Self::DimensionLimitExceeded { .. } => SixelErrorKind::DimensionLimitExceeded,
            Self::PixelLimitExceeded { .. } => SixelErrorKind::PixelLimitExceeded,
            Self::PixelDataLengthMismatch { .. } => SixelErrorKind::PixelDataLengthMismatch,
            Self::UnsupportedAlpha { .. } => SixelErrorKind::UnsupportedAlpha,
            Self::NoVisiblePixels => SixelErrorKind::NoVisiblePixels,
            Self::WorkLimitExceeded { .. } => SixelErrorKind::WorkLimitExceeded,
            Self::FallbackLimitExceeded { .. } => SixelErrorKind::FallbackLimitExceeded,
            Self::EncodedLimitExceeded { .. } => SixelErrorKind::EncodedLimitExceeded,
            Self::AllocationFailed { .. } => SixelErrorKind::AllocationFailed,
            Self::ArithmeticOverflow => SixelErrorKind::ArithmeticOverflow,
            Self::InvalidClearAuthority => SixelErrorKind::InvalidClearAuthority,
        }
    }
}

impl fmt::Display for SixelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EncodingUnavailable => {
                formatter.write_str("Sixel capability evidence is unavailable")
            }
            Self::InvalidPlacement => formatter.write_str("Sixel placement is invalid"),
            Self::InvalidOwner => formatter.write_str("Sixel owner identity is invalid"),
            Self::ZeroDimension => formatter.write_str("Sixel image dimensions must be non-zero"),
            Self::DimensionLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel image dimension {actual} exceeds maximum {maximum}")
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel image pixel area {actual} exceeds maximum {maximum}")
            }
            Self::PixelDataLengthMismatch { expected, actual } => write!(
                formatter,
                "Sixel RGBA data length {actual} does not match required {expected}"
            ),
            Self::UnsupportedAlpha { alpha } => {
                write!(formatter, "Sixel cannot represent partial alpha value {alpha}")
            }
            Self::NoVisiblePixels => formatter.write_str("Sixel image has no opaque pixels"),
            Self::WorkLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel height-by-palette work {actual} exceeds maximum {maximum}")
            }
            Self::FallbackLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel cell fallback {actual} exceeds maximum {maximum}")
            }
            Self::EncodedLimitExceeded { actual, maximum } => {
                write!(formatter, "Sixel output {actual} exceeds maximum {maximum}")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "Sixel output allocation of {bytes} bytes failed")
            }
            Self::ArithmeticOverflow => formatter.write_str("Sixel size arithmetic overflowed"),
            Self::InvalidClearAuthority => formatter.write_str("Sixel clear authority is invalid"),
        }
    }
}

impl std::error::Error for SixelError {}

/// Whether a render contains Sixel bytes or the complete cell fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SixelRenderPath {
    /// A complete Sixel draw.
    Sixel,
    /// Cell bytes supplied by the caller after Sixel was rejected.
    CellFallback,
    /// Explicit cell erasure for a caller-owned previous image region.
    Clear,
}

/// Complete bytes ready for one terminal write.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SixelRender {
    bytes: Vec<u8>,
    path: SixelRenderPath,
    clear_authority: Option<SixelClearAuthority>,
}

impl SixelRender {
    fn new(
        bytes: Vec<u8>,
        path: SixelRenderPath,
        clear_authority: Option<SixelClearAuthority>,
    ) -> Self {
        Self { bytes, path, clear_authority }
    }

    /// Return bytes without exposing mutable internal state.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the complete write bytes.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return which stateless path produced these bytes.
    #[must_use]
    pub const fn path(&self) -> SixelRenderPath {
        self.path
    }

    /// Return whether this result contains Sixel bytes.
    #[must_use]
    pub const fn uses_sixel(&self) -> bool {
        matches!(self.path, SixelRenderPath::Sixel)
    }

    /// Return whether this result is the complete cell fallback.
    #[must_use]
    pub const fn is_cell_fallback(&self) -> bool {
        matches!(self.path, SixelRenderPath::CellFallback)
    }

    /// Return the opaque authority issued by a successful draw, if any.
    #[must_use]
    pub const fn clear_authority(&self) -> Option<SixelClearAuthority> {
        self.clear_authority
    }

    /// Return the complete write length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether no bytes need to be written.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

/// Stateless Sixel encoder and explicit clear builder.
#[derive(Clone, Copy, Debug, Default)]
pub struct SixelEncoder;

impl SixelEncoder {
    /// Construct a stateless encoder.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Encode one draw only when every witness is current for the supplied
    /// terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns an error when any Sixel, route, or transfer witness is missing,
    /// contradictory, stale, or when the region/output is malformed.
    pub fn encode_for_session(
        &self,
        capability: &SixelCapabilityProfile,
        session_generation: u64,
        region: SixelImageRegion<'_>,
    ) -> Result<Vec<u8>, SixelError> {
        if !capability.supports_for(session_generation) {
            return Err(SixelError::EncodingUnavailable);
        }
        validate_region(region)?;
        preflight_region(region)?;
        encode_region(region)
    }

    /// Encode a draw for a session generation, falling back to complete cell
    /// bytes whenever its witnesses or Sixel payload are rejected.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback exceeds its bound or cannot be
    /// allocated.
    pub fn render_for_session(
        &self,
        capability: &SixelCapabilityProfile,
        session_generation: u64,
        region: SixelImageRegion<'_>,
        cell_fallback: &[u8],
    ) -> Result<SixelRender, SixelError> {
        validate_fallback(cell_fallback)?;
        match self.encode_for_session(capability, session_generation, region) {
            Ok(bytes) => match draw_clear_authority(region, session_generation) {
                Ok(authority) => Ok(SixelRender::new(bytes, SixelRenderPath::Sixel, authority)),
                Err(_) => fallback_render(cell_fallback),
            },
            Err(_) => fallback_render(cell_fallback),
        }
    }

    /// Emit explicit cell erasure only when every witness is current for the
    /// supplied terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns an error when evidence is missing or stale, or when the clear
    /// region/output is invalid.
    pub fn clear_for_session(
        &self,
        capability: &SixelCapabilityProfile,
        session_generation: u64,
        owner: SixelOwnerId,
        viewport: SixelViewport,
        authority: SixelClearAuthority,
    ) -> Result<SixelRender, SixelError> {
        if !capability.supports_for(session_generation) {
            return Err(SixelError::EncodingUnavailable);
        }
        validate_clear_authority(authority, owner, viewport, session_generation)?;
        let mut output = BoundedOutput::new();
        for offset in 0..u32::from(authority.rows) {
            let row = u32::from(authority.placement.row)
                .checked_add(offset)
                .ok_or(SixelError::ArithmeticOverflow)?;
            output.push(b"\x1b[")?;
            output.push_decimal(u64::from(row))?;
            output.push_byte(b';')?;
            output.push_decimal(u64::from(authority.placement.column))?;
            output.push(b"H\x1b[")?;
            output.push_decimal(u64::from(authority.columns))?;
            output.push_byte(b'X')?;
        }
        Ok(SixelRender::new(output.into_bytes(), SixelRenderPath::Clear, None))
    }

    /// Clear only when every witness is current for the supplied session;
    /// otherwise return complete cell bytes without emitting erase controls.
    ///
    /// # Errors
    ///
    /// Returns an error when the fallback exceeds its bound or cannot be
    /// allocated.
    pub fn clear_or_fallback_for_session(
        &self,
        capability: &SixelCapabilityProfile,
        session_generation: u64,
        owner: SixelOwnerId,
        viewport: SixelViewport,
        authority: SixelClearAuthority,
        cell_fallback: &[u8],
    ) -> Result<SixelRender, SixelError> {
        validate_fallback(cell_fallback)?;
        if !capability.supports_for(session_generation) {
            return fallback_render(cell_fallback);
        }
        match self.clear_for_session(capability, session_generation, owner, viewport, authority) {
            Ok(render) => Ok(render),
            Err(_) => fallback_render(cell_fallback),
        }
    }
}

fn validate_region(region: SixelImageRegion<'_>) -> Result<(), SixelError> {
    validate_placement(region.placement)?;
    if region.width == 0 || region.height == 0 {
        return Err(SixelError::ZeroDimension);
    }
    if region.width > MAX_SIXEL_DIMENSION {
        return Err(SixelError::DimensionLimitExceeded {
            actual: region.width,
            maximum: MAX_SIXEL_DIMENSION,
        });
    }
    if region.height > MAX_SIXEL_DIMENSION {
        return Err(SixelError::DimensionLimitExceeded {
            actual: region.height,
            maximum: MAX_SIXEL_DIMENSION,
        });
    }
    let pixels = u64::from(region.width)
        .checked_mul(u64::from(region.height))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if pixels > MAX_SIXEL_PIXELS {
        return Err(SixelError::PixelLimitExceeded { actual: pixels, maximum: MAX_SIXEL_PIXELS });
    }
    let expected = pixels
        .checked_mul(4)
        .and_then(|bytes| usize::try_from(bytes).ok())
        .ok_or(SixelError::ArithmeticOverflow)?;
    if region.rgba.len() != expected {
        return Err(SixelError::PixelDataLengthMismatch { expected, actual: region.rgba.len() });
    }
    Ok(())
}

fn preflight_region(region: SixelImageRegion<'_>) -> Result<(), SixelError> {
    let width = usize::try_from(region.width).map_err(|_| SixelError::ArithmeticOverflow)?;
    let height = usize::try_from(region.height).map_err(|_| SixelError::ArithmeticOverflow)?;
    let work =
        height.checked_mul(MAX_SIXEL_PALETTE_ENTRIES).ok_or(SixelError::ArithmeticOverflow)?;
    if work > MAX_SIXEL_WORK {
        return Err(SixelError::WorkLimitExceeded { actual: work, maximum: MAX_SIXEL_WORK });
    }
    let bands = height.div_ceil(6);
    let per_color_line = width
        .checked_mul(2)
        .and_then(|bytes| bytes.checked_add(8))
        .ok_or(SixelError::ArithmeticOverflow)?;
    let encoded = bands
        .checked_mul(MAX_SIXEL_PALETTE_ENTRIES)
        .and_then(|bytes| bytes.checked_mul(per_color_line))
        .and_then(|bytes| bytes.checked_add(MAX_SIXEL_PALETTE_ENTRIES * 32))
        .and_then(|bytes| bytes.checked_add(bands))
        .and_then(|bytes| bytes.checked_add(64))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if encoded > MAX_SIXEL_ENCODED_BYTES {
        return Err(SixelError::EncodedLimitExceeded {
            actual: encoded,
            maximum: MAX_SIXEL_ENCODED_BYTES,
        });
    }
    Ok(())
}

fn validate_placement(placement: SixelPlacement) -> Result<(), SixelError> {
    if placement.column == 0 || placement.row == 0 {
        return Err(SixelError::InvalidPlacement);
    }
    Ok(())
}

fn draw_clear_authority(
    region: SixelImageRegion<'_>,
    session_generation: u64,
) -> Result<Option<SixelClearAuthority>, SixelError> {
    let requested = region.owner.is_some()
        || region.viewport.is_some()
        || region.clear_columns != 0
        || region.clear_rows != 0;
    if !requested {
        return Ok(None);
    }
    let owner = region.owner.ok_or(SixelError::InvalidClearAuthority)?;
    let viewport = region.viewport.ok_or(SixelError::InvalidClearAuthority)?;
    let authority = SixelClearAuthority {
        placement: region.placement,
        columns: region.clear_columns,
        rows: region.clear_rows,
        owner,
        session_generation,
        viewport,
    };
    validate_clear_authority(authority, owner, viewport, session_generation)?;
    Ok(Some(authority))
}

fn validate_clear_authority(
    authority: SixelClearAuthority,
    owner: SixelOwnerId,
    viewport: SixelViewport,
    session_generation: u64,
) -> Result<(), SixelError> {
    if authority.owner != owner
        || authority.viewport != viewport
        || authority.session_generation != session_generation
    {
        return Err(SixelError::InvalidClearAuthority);
    }
    validate_placement(authority.placement)?;
    if authority.columns == 0 || authority.rows == 0 || viewport.columns == 0 || viewport.rows == 0
    {
        return Err(SixelError::InvalidClearAuthority);
    }
    let right = u32::from(authority.placement.column)
        .checked_add(u32::from(authority.columns).saturating_sub(1))
        .ok_or(SixelError::ArithmeticOverflow)?;
    let bottom = u32::from(authority.placement.row)
        .checked_add(u32::from(authority.rows).saturating_sub(1))
        .ok_or(SixelError::ArithmeticOverflow)?;
    if right > u32::from(viewport.columns) || bottom > u32::from(viewport.rows) {
        return Err(SixelError::InvalidClearAuthority);
    }
    Ok(())
}

fn validate_fallback(bytes: &[u8]) -> Result<(), SixelError> {
    if bytes.len() > MAX_SIXEL_FALLBACK_BYTES {
        return Err(SixelError::FallbackLimitExceeded {
            actual: bytes.len(),
            maximum: MAX_SIXEL_FALLBACK_BYTES,
        });
    }
    Ok(())
}

fn fallback_render(bytes: &[u8]) -> Result<SixelRender, SixelError> {
    let mut fallback = Vec::new();
    fallback
        .try_reserve_exact(bytes.len())
        .map_err(|_| SixelError::AllocationFailed { bytes: bytes.len() })?;
    fallback.extend_from_slice(bytes);
    Ok(SixelRender::new(fallback, SixelRenderPath::CellFallback, None))
}

fn encode_region(region: SixelImageRegion<'_>) -> Result<Vec<u8>, SixelError> {
    let image = QuantizedImage::new(region)?;
    let mut output = BoundedOutput::new();
    output.push(b"\x1b[")?;
    output.push_decimal(u64::from(region.placement.row))?;
    output.push_byte(b';')?;
    output.push_decimal(u64::from(region.placement.column))?;
    output.push_byte(b'H')?;
    if image.has_transparent_pixels {
        output.push(b"\x1bP0;1q")?;
    } else {
        output.push(b"\x1bPq")?;
    }
    output.push(b"\"1;1;")?;
    output.push_decimal(u64::from(region.width))?;
    output.push_byte(b';')?;
    output.push_decimal(u64::from(region.height))?;

    for index in 0..MAX_SIXEL_PALETTE_ENTRIES {
        if !image.bands.iter().any(|band| mask_has_color(band, index)) {
            continue;
        }
        output.push_byte(b'#')?;
        output.push_decimal(u64::try_from(index).map_err(|_| SixelError::ArithmeticOverflow)?)?;
        output.push(b";2;")?;
        output.push_decimal(
            u64::try_from(index / 36 * 20).map_err(|_| SixelError::ArithmeticOverflow)?,
        )?;
        output.push_byte(b';')?;
        output.push_decimal(
            u64::try_from((index / 6) % 6 * 20).map_err(|_| SixelError::ArithmeticOverflow)?,
        )?;
        output.push_byte(b';')?;
        output.push_decimal(
            u64::try_from(index % 6 * 20).map_err(|_| SixelError::ArithmeticOverflow)?,
        )?;
    }

    let plane_bytes =
        MAX_SIXEL_PALETTE_ENTRIES.checked_mul(image.width).ok_or(SixelError::ArithmeticOverflow)?;
    let mut planes = Vec::new();
    planes
        .try_reserve_exact(plane_bytes)
        .map_err(|_| SixelError::AllocationFailed { bytes: plane_bytes })?;
    planes.resize(plane_bytes, 0);
    for (band, mask) in image.bands.iter().enumerate() {
        planes.fill(0);
        let first_row = band * 6;
        for offset in 0..6_usize {
            let row = first_row + offset;
            if row >= image.height {
                break;
            }
            for x in 0..image.width {
                let index = usize::from(image.pixels[row * image.width + x]);
                if index < MAX_SIXEL_PALETTE_ENTRIES {
                    planes[index * image.width + x] |= 1_u8 << offset;
                }
            }
        }
        let mut band_len = 0_usize;
        for index in 0..MAX_SIXEL_PALETTE_ENTRIES {
            if mask_has_color(mask, index) {
                band_len += 1;
            }
        }
        let mut color_index = 0_usize;
        for index in 0..MAX_SIXEL_PALETTE_ENTRIES {
            if !mask_has_color(mask, index) {
                continue;
            }
            let index = u8::try_from(index).map_err(|_| SixelError::ArithmeticOverflow)?;
            output.push_byte(b'#')?;
            output.push_decimal(u64::from(index))?;
            let mut x = 0_usize;
            while x < image.width {
                let value = b'?' + planes[usize::from(index) * image.width + x];
                let mut run = 1_usize;
                while x.saturating_add(run) < image.width
                    && b'?' + planes[usize::from(index) * image.width + x + run] == value
                {
                    run += 1;
                }
                push_sixel_run(
                    &mut output,
                    value,
                    u64::try_from(run).map_err(|_| SixelError::ArithmeticOverflow)?,
                )?;
                x += run;
            }
            color_index += 1;
            if color_index < band_len {
                output.push_byte(b'$')?;
            }
        }
        if band + 1 < image.bands.len() {
            output.push_byte(b'-')?;
        }
    }
    output.push(b"\x1b\\")?;
    output.into_result()
}

struct QuantizedImage {
    width: usize,
    height: usize,
    pixels: Vec<u8>,
    bands: Vec<[u64; 4]>,
    has_transparent_pixels: bool,
}

impl QuantizedImage {
    fn new(region: SixelImageRegion<'_>) -> Result<Self, SixelError> {
        let width = usize::try_from(region.width).map_err(|_| SixelError::ArithmeticOverflow)?;
        let height = usize::try_from(region.height).map_err(|_| SixelError::ArithmeticOverflow)?;
        let pixel_count = width.checked_mul(height).ok_or(SixelError::ArithmeticOverflow)?;
        let band_count = height.div_ceil(6);
        let mut pixels = Vec::new();
        pixels
            .try_reserve_exact(pixel_count)
            .map_err(|_| SixelError::AllocationFailed { bytes: pixel_count })?;
        let mut bands = Vec::new();
        bands
            .try_reserve_exact(band_count)
            .map_err(|_| SixelError::AllocationFailed { bytes: band_count * 32 })?;
        for _ in 0..band_count {
            bands.push([0; 4]);
        }

        let mut visible = false;
        let mut has_transparent_pixels = false;
        for (pixel_number, pixel) in region.rgba.chunks_exact(4).enumerate() {
            let index = match quantize_pixel(pixel[0], pixel[1], pixel[2], pixel[3])? {
                Some(index) => {
                    visible = true;
                    let band = pixel_number / width / 6;
                    let word = usize::from(index) / 64;
                    bands[band][word] |= 1_u64 << (usize::from(index) % 64);
                    index
                }
                None => TRANSPARENT_INDEX,
            };
            if index == TRANSPARENT_INDEX {
                has_transparent_pixels = true;
            }
            pixels.push(index);
        }
        if !visible {
            return Err(SixelError::NoVisiblePixels);
        }
        Ok(Self { width, height, pixels, bands, has_transparent_pixels })
    }
}

fn mask_has_color(mask: &[u64; 4], index: usize) -> bool {
    mask[index / 64] & (1_u64 << (index % 64)) != 0
}

fn quantize_pixel(red: u8, green: u8, blue: u8, alpha: u8) -> Result<Option<u8>, SixelError> {
    if alpha == 0 {
        return Ok(None);
    }
    if alpha != u8::MAX {
        return Err(SixelError::UnsupportedAlpha { alpha });
    }
    let red = u8::try_from((u16::from(red) * 5 + 127) / 255).unwrap_or(5);
    let green = u8::try_from((u16::from(green) * 5 + 127) / 255).unwrap_or(5);
    let blue = u8::try_from((u16::from(blue) * 5 + 127) / 255).unwrap_or(5);
    Ok(Some(red * 36 + green * 6 + blue))
}

fn push_sixel_run(output: &mut BoundedOutput, value: u8, run: u64) -> Result<(), SixelError> {
    if run >= 3 {
        output.push_byte(b'!')?;
        output.push_decimal(run)?;
        output.push_byte(value)
    } else {
        for _ in 0..run {
            output.push_byte(value)?;
        }
        Ok(())
    }
}

struct BoundedOutput {
    bytes: Vec<u8>,
}

impl BoundedOutput {
    fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    fn push(&mut self, bytes: &[u8]) -> Result<(), SixelError> {
        self.reserve(bytes.len())?;
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    fn push_byte(&mut self, byte: u8) -> Result<(), SixelError> {
        self.reserve(1)?;
        self.bytes.push(byte);
        Ok(())
    }

    fn push_decimal(&mut self, value: u64) -> Result<(), SixelError> {
        let mut digits = [0_u8; 20];
        let mut length = 0_usize;
        let mut value = value;
        loop {
            digits[digits.len() - length - 1] = b'0' + (value % 10) as u8;
            length += 1;
            value /= 10;
            if value == 0 {
                break;
            }
        }
        self.push(&digits[digits.len() - length..])
    }

    fn reserve(&mut self, additional: usize) -> Result<(), SixelError> {
        let projected =
            self.bytes.len().checked_add(additional).ok_or(SixelError::ArithmeticOverflow)?;
        if projected > MAX_SIXEL_ENCODED_BYTES {
            return Err(SixelError::EncodedLimitExceeded {
                actual: projected,
                maximum: MAX_SIXEL_ENCODED_BYTES,
            });
        }
        self.bytes
            .try_reserve(additional)
            .map_err(|_| SixelError::AllocationFailed { bytes: additional })
    }

    fn into_result(self) -> Result<Vec<u8>, SixelError> {
        if self.bytes.is_empty() {
            return Err(SixelError::ArithmeticOverflow);
        }
        Ok(self.bytes)
    }

    fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource};

    fn profile(generation: u64) -> GraphicsCapabilityProfile {
        let mut profile = GraphicsCapabilityProfile::unknown(generation);
        let result = profile.observe_encoding(
            GraphicsEncoding::Sixel,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        assert!(result.is_ok());
        profile
    }

    fn capability(generation: u64) -> SixelCapabilityProfile {
        let profile = profile(generation);
        let evidence = profile.encoding(GraphicsEncoding::Sixel);
        let route = TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let transfer = TransferCapabilities::from_observations(
            route,
            &[crate::TransferCapabilityObservation::new(
                TransferMedia::Direct,
                evidence,
                crate::TransferReplyExpectation::None,
                crate::TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        SixelCapabilityProfile::from_parts(&profile, route, transfer)
    }

    fn owner() -> SixelOwnerId {
        SixelOwnerId(NonZeroU64::MIN)
    }

    fn viewport() -> SixelViewport {
        SixelViewport::new(80, 24)
    }

    fn draw_authority(generation: u64) -> SixelClearAuthority {
        let owner = owner();
        let viewport = viewport();
        let region = SixelImageRegion::new(4, 3, 1, 1, &[255, 0, 0, 255])
            .with_owner(owner)
            .with_viewport(viewport)
            .with_clear_footprint(2, 2);
        let render = SixelEncoder::new().render_for_session(
            &capability(generation),
            generation,
            region,
            b"cells",
        );
        assert!(render.is_ok());
        render.ok().and_then(|render| render.clear_authority()).unwrap_or(SixelClearAuthority {
            placement: SixelPlacement::new(4, 3),
            columns: 2,
            rows: 2,
            owner,
            session_generation: generation,
            viewport,
        })
    }

    #[test]
    fn one_pixel_vector_is_deterministic_and_positioned() {
        let rgba = [255, 0, 0, 255];
        let region = SixelImageRegion::new(3, 2, 1, 1, &rgba);
        let bytes = SixelEncoder::new().encode_for_session(&capability(7), 7, region);
        assert_eq!(bytes, Ok(b"\x1b[2;3H\x1bPq\"1;1;1;1#180;2;100;0;0#180@\x1b\\".to_vec()));
    }

    #[test]
    fn unknown_or_malformed_draw_returns_only_complete_cells() {
        let fallback = b"cells\r\n";
        let rgba = [255, 0, 0, 255];
        let region = SixelImageRegion::new(1, 1, 0, 1, &rgba);
        let render = SixelEncoder::new().render_for_session(
            &SixelCapabilityProfile::from_profile(&GraphicsCapabilityProfile::unknown(7)),
            7,
            region,
            fallback,
        );
        assert_eq!(render.as_ref().map(SixelRender::as_bytes), Ok(fallback.as_slice()));
        assert!(render.as_ref().is_ok_and(SixelRender::is_cell_fallback));
        assert!(!render.as_ref().is_ok_and(|render| render.as_bytes().contains(&0x1b)));
    }

    #[test]
    fn stale_evidence_cannot_enable_a_draw() {
        let rgba = [0, 255, 0, 255];
        let region = SixelImageRegion::new(1, 1, 1, 1, &rgba);
        let profile = GraphicsCapabilityProfile::unknown(8);
        assert_eq!(
            SixelEncoder::new().encode_for_session(
                &SixelCapabilityProfile::from_profile(&profile),
                8,
                region,
            ),
            Err(SixelError::EncodingUnavailable)
        );
    }

    #[test]
    fn clear_is_explicit_and_stateless() {
        let authority = draw_authority(7);
        let render = SixelEncoder::new().clear_for_session(
            &capability(7),
            7,
            owner(),
            viewport(),
            authority,
        );
        assert_eq!(
            render.map(SixelRender::into_bytes),
            Ok(b"\x1b[3;4H\x1b[2X\x1b[4;4H\x1b[2X".to_vec())
        );
    }

    #[test]
    fn invalid_clear_falls_back_without_partial_erase() {
        let authority = draw_authority(7);
        let fallback = b"full cells";
        let render = SixelEncoder::new().clear_or_fallback_for_session(
            &capability(7),
            7,
            owner(),
            SixelViewport::new(79, 24),
            authority,
            fallback,
        );
        assert_eq!(render.as_ref().map(SixelRender::as_bytes), Ok(fallback.as_slice()));
        assert!(render.is_ok_and(|render| render.is_cell_fallback()));
    }

    #[test]
    fn route_and_transfer_witnesses_are_required_for_draw_and_clear() {
        let profile = profile(7);
        let evidence = profile.encoding(GraphicsEncoding::Sixel);
        let route = TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let missing_transfer =
            SixelCapabilityProfile::from_parts(&profile, route, TransferCapabilities::unknown());
        let rgba = [255, 0, 0, 255];
        let image = SixelImageRegion::new(1, 1, 1, 1, &rgba);
        let fallback = b"cells";
        let encoder = SixelEncoder::new();
        assert!(
            encoder
                .render_for_session(&missing_transfer, 7, image, fallback)
                .is_ok_and(|render| render.is_cell_fallback())
        );
        assert!(
            encoder
                .clear_or_fallback_for_session(
                    &missing_transfer,
                    7,
                    owner(),
                    viewport(),
                    draw_authority(7),
                    fallback,
                )
                .is_ok_and(|render| render.is_cell_fallback())
        );
        let stale_route = TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Confirmed,
                8,
                1,
            ),
        );
        let stale =
            SixelCapabilityProfile::from_parts(&profile, stale_route, missing_transfer.transfer);
        assert!(
            encoder
                .render_for_session(&stale, 7, image, fallback)
                .is_ok_and(|render| render.is_cell_fallback())
        );
        assert_eq!(
            encoder.clear_or_fallback_for_session(
                &capability(7),
                8,
                owner(),
                viewport(),
                draw_authority(7),
                fallback,
            ),
            Ok(SixelRender::new(fallback.to_vec(), SixelRenderPath::CellFallback, None))
        );
    }

    #[test]
    fn transparent_pixels_are_unset_and_partial_alpha_falls_back() {
        let encoder = SixelEncoder::new();
        let transparent_then_opaque = [255, 0, 0, 0, 0, 255, 0, 255];
        let image = SixelImageRegion::new(1, 1, 2, 1, &transparent_then_opaque);
        let bytes = encoder.encode_for_session(&capability(7), 7, image);
        assert!(bytes.is_ok());
        let bytes = bytes.unwrap_or_default();
        assert!(bytes.starts_with(b"\x1b[1;1H\x1bP0;1q\"1;1;2;1"));
        assert!(!bytes.windows(3).any(|window| window == b"180"));
        assert!(bytes.windows(3).any(|window| window == b"#30"));

        let partial = [255, 0, 0, 127];
        let partial_image = SixelImageRegion::new(1, 1, 1, 1, &partial);
        assert_eq!(
            encoder.encode_for_session(&capability(7), 7, partial_image),
            Err(SixelError::UnsupportedAlpha { alpha: 127 })
        );
        let fallback = b"cells";
        assert!(
            encoder
                .render_for_session(&capability(7), 7, partial_image, fallback)
                .is_ok_and(|render| render.is_cell_fallback() && render.as_bytes() == fallback)
        );
        let empty = [255, 0, 0, 0];
        let empty_image = SixelImageRegion::new(1, 1, 1, 1, &empty);
        assert_eq!(
            encoder.encode_for_session(&capability(7), 7, empty_image),
            Err(SixelError::NoVisiblePixels)
        );
    }

    #[test]
    fn multicolor_band_is_bounded_and_deterministic() {
        let mut rgba = vec![0_u8; MAX_SIXEL_PALETTE_ENTRIES * 6 * 4];
        for index in 0..MAX_SIXEL_PALETTE_ENTRIES {
            let red = u8::try_from(index / 36).unwrap_or(0) * 51;
            let green = u8::try_from((index / 6) % 6).unwrap_or(0) * 51;
            let blue = u8::try_from(index % 6).unwrap_or(0) * 51;
            for row in 0..6 {
                let offset = (row * MAX_SIXEL_PALETTE_ENTRIES + index) * 4;
                rgba[offset..offset + 4].copy_from_slice(&[red, green, blue, 255]);
            }
        }
        let bytes = SixelEncoder::new().encode_for_session(
            &capability(7),
            7,
            SixelImageRegion::new(1, 1, 216, 6, &rgba),
        );
        assert!(bytes.is_ok());
        let bytes = bytes.unwrap_or_default();
        assert!(bytes.len() <= MAX_SIXEL_ENCODED_BYTES);
        assert!(bytes.windows(20).any(|window| window.starts_with(b"#215;2;100;100;100")));
    }

    #[test]
    fn capability_adapter_preserves_only_sixel_evidence() {
        let adapter = capability(9);
        assert!(adapter.supports_for(9));
        assert!(!adapter.supports_for(10));
    }
}
