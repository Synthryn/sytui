//! Capability evidence and bounded declarations for terminal image encodings.
//!
//! This module describes image bytes only.  Placement, composition, and the
//! medium used to transfer bytes are separate capabilities and are not implied
//! by an encoding observation.

use core::fmt;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityState,
};

/// Maximum encoded payload admitted by the graphics capability boundary.
pub const MAX_GRAPHICS_PAYLOAD_BYTES: u64 = 4 * 1024 * 1024;
/// Maximum width or height admitted by one graphics declaration.
pub const MAX_GRAPHICS_DIMENSION: u32 = 4_096;
/// Maximum pixel area admitted by one graphics declaration.
pub const MAX_GRAPHICS_PIXELS: u64 = 16 * 1024 * 1024;

/// Image encodings that a terminal may understand independently.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum GraphicsEncoding {
    /// 24-bit sRGB pixels, stored as three bytes per pixel.
    RawRgb,
    /// 32-bit sRGB pixels with an alpha byte, stored as four bytes per pixel.
    RawRgba,
    /// A PNG image.
    Png,
    /// DEC Sixel image data.
    Sixel,
    /// The iTerm2 inline-image protocol's image data.
    Iterm2Image,
    /// An unrecognized encoding.  This can never be admitted.
    Unknown,
}

impl GraphicsEncoding {
    /// Return the raw bytes per pixel, when the encoding has fixed-width raw
    /// pixels.
    #[must_use]
    pub const fn bytes_per_pixel(self) -> Option<u64> {
        match self {
            Self::RawRgb => Some(3),
            Self::RawRgba => Some(4),
            Self::Png | Self::Sixel | Self::Iterm2Image | Self::Unknown => None,
        }
    }

    /// Return whether this encoding is known by this contract.
    #[must_use]
    pub const fn is_known(self) -> bool {
        !matches!(self, Self::Unknown)
    }
}

/// Compression modes understood by the graphics boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsCompression {
    /// The payload is not additionally compressed.
    None,
    /// RFC 1950 zlib-wrapped deflate, the compression mode specified by
    /// Kitty graphics.
    Zlib,
    /// An unrecognized compression mode.  This can never be admitted.
    Unknown,
}

impl GraphicsCompression {
    /// Return whether this value names a known compression mode.
    #[must_use]
    pub const fn is_known(self) -> bool {
        !matches!(self, Self::Unknown)
    }

    /// Return whether this mode needs independent capability evidence.
    #[must_use]
    pub const fn requires_capability(self) -> bool {
        matches!(self, Self::Zlib)
    }
}

/// Bounded image dimensions supplied alongside an encoded payload.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct GraphicsDimensions {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

impl GraphicsDimensions {
    /// Validate and construct dimensions.
    ///
    /// # Errors
    ///
    /// Returns an error for zero, oversized, or over-area dimensions.
    pub fn new(width: u32, height: u32) -> Result<Self, GraphicsPayloadError> {
        if width == 0 {
            return Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Width });
        }
        if height == 0 {
            return Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Height });
        }
        if width > MAX_GRAPHICS_DIMENSION {
            return Err(GraphicsPayloadError::DimensionLimitExceeded {
                axis: DimensionAxis::Width,
                actual: width,
                maximum: MAX_GRAPHICS_DIMENSION,
            });
        }
        if height > MAX_GRAPHICS_DIMENSION {
            return Err(GraphicsPayloadError::DimensionLimitExceeded {
                axis: DimensionAxis::Height,
                actual: height,
                maximum: MAX_GRAPHICS_DIMENSION,
            });
        }
        let pixels = u64::from(width) * u64::from(height);
        if pixels > MAX_GRAPHICS_PIXELS {
            return Err(GraphicsPayloadError::PixelLimitExceeded {
                actual: pixels,
                maximum: MAX_GRAPHICS_PIXELS,
            });
        }
        Ok(Self { width, height })
    }

    /// Return the checked pixel area.
    #[must_use]
    pub const fn pixels(self) -> u64 {
        self.width as u64 * self.height as u64
    }
}

/// A checked, transport-neutral graphics payload declaration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsPayloadDeclaration {
    /// Image encoding of the payload.
    pub encoding: GraphicsEncoding,
    /// Optional additional compression applied before transport.
    pub compression: GraphicsCompression,
    /// Declared image dimensions.
    pub dimensions: GraphicsDimensions,
    /// Encoded payload size in bytes.
    pub payload_bytes: u64,
}

impl GraphicsPayloadDeclaration {
    /// Validate and construct a payload declaration.
    ///
    /// The declaration does not own or decode bytes.  The caller must provide
    /// the dimensions and encoded size so an undecodable or untrusted payload
    /// cannot bypass the hard limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the encoding, dimensions, payload size, or
    /// encoding/compression combination is not admitted.
    pub fn new(
        encoding: GraphicsEncoding,
        compression: GraphicsCompression,
        width: u32,
        height: u32,
        payload_bytes: u64,
    ) -> Result<Self, GraphicsPayloadError> {
        let declaration = Self {
            encoding,
            compression,
            dimensions: GraphicsDimensions { width, height },
            payload_bytes,
        };
        declaration.validate()?;
        Ok(declaration)
    }

    /// Validate a declaration, including values supplied by a struct literal.
    ///
    /// # Errors
    ///
    /// Returns an error when the encoding, dimensions, payload size, or
    /// encoding/compression combination is not admitted.
    pub fn validate(self) -> Result<(), GraphicsPayloadError> {
        let Self { encoding, compression, dimensions, payload_bytes } = self;
        if !encoding.is_known() {
            return Err(GraphicsPayloadError::UnknownEncoding);
        }
        if !compression.is_known() {
            return Err(GraphicsPayloadError::UnknownCompression);
        }
        if !valid_compression(encoding, compression) {
            return Err(GraphicsPayloadError::InvalidCompressionCombination {
                encoding,
                compression,
            });
        }
        let dimensions = GraphicsDimensions::new(dimensions.width, dimensions.height)?;
        if payload_bytes == 0 {
            return Err(GraphicsPayloadError::EmptyPayload);
        }
        if payload_bytes > MAX_GRAPHICS_PAYLOAD_BYTES {
            return Err(GraphicsPayloadError::PayloadLimitExceeded {
                actual: payload_bytes,
                maximum: MAX_GRAPHICS_PAYLOAD_BYTES,
            });
        }

        let raw_bytes = match encoding.bytes_per_pixel() {
            Some(bytes_per_pixel) => dimensions.pixels() * bytes_per_pixel,
            None => 0,
        };
        if raw_bytes > MAX_GRAPHICS_PAYLOAD_BYTES {
            return Err(GraphicsPayloadError::DecodedPayloadLimitExceeded {
                actual: raw_bytes,
                maximum: MAX_GRAPHICS_PAYLOAD_BYTES,
            });
        }
        if matches!(compression, GraphicsCompression::None)
            && encoding.bytes_per_pixel().is_some()
            && payload_bytes != raw_bytes
        {
            return Err(GraphicsPayloadError::RawPayloadMismatch {
                expected: raw_bytes,
                actual: payload_bytes,
            });
        }
        if matches!(compression, GraphicsCompression::Zlib)
            && payload_bytes >= raw_bytes
            && encoding.bytes_per_pixel().is_some()
        {
            return Err(GraphicsPayloadError::CompressionNotBeneficial {
                uncompressed: raw_bytes,
                compressed: payload_bytes,
            });
        }

        Ok(())
    }

    /// Check whether the payload's encoding and compression are proven by the
    /// supplied independent capability profile.
    ///
    /// # Errors
    ///
    /// Returns an unavailable error whenever evidence is unknown,
    /// unsupported, stale, or otherwise cannot enable the requested method.
    pub fn admit(self, profile: &GraphicsCapabilityProfile) -> Result<Self, GraphicsPayloadError> {
        self.validate()?;
        if !profile.supports_encoding(self.encoding) {
            return Err(GraphicsPayloadError::EncodingUnavailable { encoding: self.encoding });
        }
        if !profile.supports_compression(self.compression) {
            return Err(GraphicsPayloadError::CompressionUnavailable {
                compression: self.compression,
            });
        }
        Ok(self)
    }
}

/// Alias emphasizing that this declaration is the bounded graphics payload
/// value admitted by the terminal capability seam.
pub type GraphicsPayload = GraphicsPayloadDeclaration;

/// Independent evidence for image encodings and zlib compression.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsCapabilityProfile {
    /// Evidence for raw RGB pixels.
    pub raw_rgb: CapabilityEvidenceRecord,
    /// Evidence for raw RGBA pixels.
    pub raw_rgba: CapabilityEvidenceRecord,
    /// Evidence for PNG images.
    pub png: CapabilityEvidenceRecord,
    /// Evidence for Sixel images.
    pub sixel: CapabilityEvidenceRecord,
    /// Evidence for iTerm2 inline images.
    pub iterm2_image: CapabilityEvidenceRecord,
    /// Evidence for zlib compression.
    pub zlib: CapabilityEvidenceRecord,
    session_generation: u64,
    revision: u64,
}

impl Default for GraphicsCapabilityProfile {
    fn default() -> Self {
        Self::unknown(0)
    }
}

impl GraphicsCapabilityProfile {
    /// Construct a profile with no usable evidence.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            raw_rgb: unknown,
            raw_rgba: unknown,
            png: unknown,
            sixel: unknown,
            iterm2_image: unknown,
            zlib: unknown,
            session_generation,
            revision: 0,
        }
    }

    /// Construct an explicit all-supported fixture for deterministic tests.
    #[must_use]
    pub const fn supported(session_generation: u64) -> Self {
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        Self {
            raw_rgb: supported,
            raw_rgba: supported,
            png: supported,
            sixel: supported,
            iterm2_image: supported,
            zlib: supported,
            session_generation,
            revision: 1,
        }
    }

    /// Construct a partial fixture with Kitty-style RGB/RGBA/PNG and zlib
    /// support proven while Sixel and iTerm2 remain unknown.
    #[must_use]
    pub const fn partial(session_generation: u64) -> Self {
        let mut profile = Self::unknown(session_generation);
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        profile.raw_rgb = supported;
        profile.raw_rgba = supported;
        profile.png = supported;
        profile.zlib = supported;
        profile.revision = 1;
        profile
    }

    /// Return the profile's session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return evidence for one encoding, with unknown for an unknown key.
    #[must_use]
    pub const fn encoding(&self, encoding: GraphicsEncoding) -> CapabilityEvidenceRecord {
        match encoding {
            GraphicsEncoding::RawRgb => self.raw_rgb,
            GraphicsEncoding::RawRgba => self.raw_rgba,
            GraphicsEncoding::Png => self.png,
            GraphicsEncoding::Sixel => self.sixel,
            GraphicsEncoding::Iterm2Image => self.iterm2_image,
            GraphicsEncoding::Unknown => CapabilityEvidenceRecord::unknown(self.session_generation),
        }
    }

    /// Return evidence for one compression mode.  No compression is available
    /// without a capability claim for an encoding, so only zlib has a record.
    #[must_use]
    pub const fn compression(&self, compression: GraphicsCompression) -> CapabilityEvidenceRecord {
        match compression {
            GraphicsCompression::Zlib => self.zlib,
            GraphicsCompression::None | GraphicsCompression::Unknown => {
                CapabilityEvidenceRecord::unknown(self.session_generation)
            }
        }
    }

    /// Return whether an encoding has explicit usable support evidence.
    #[must_use]
    pub const fn supports_encoding(&self, encoding: GraphicsEncoding) -> bool {
        let evidence = self.encoding(encoding);
        evidence.is_current(self.session_generation) && evidence.enables()
    }

    /// Return whether a compression mode has explicit usable support evidence.
    #[must_use]
    pub const fn supports_compression(&self, compression: GraphicsCompression) -> bool {
        match compression {
            GraphicsCompression::None => true,
            GraphicsCompression::Zlib => {
                self.zlib.is_current(self.session_generation) && self.zlib.enables()
            }
            GraphicsCompression::Unknown => false,
        }
    }

    /// Record and merge one encoding observation.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown encoding or stale session evidence.
    pub fn observe_encoding(
        &mut self,
        encoding: GraphicsEncoding,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> Result<CapabilityEvidenceRecord, GraphicsCapabilityError> {
        self.merge_encoding(
            encoding,
            CapabilityEvidenceRecord::new(
                state,
                source,
                confidence,
                self.session_generation,
                self.revision.saturating_add(1),
            ),
        )
    }

    /// Record and merge one compression observation.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown compression mode or stale session
    /// evidence.
    pub fn observe_compression(
        &mut self,
        compression: GraphicsCompression,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> Result<CapabilityEvidenceRecord, GraphicsCapabilityError> {
        self.merge_compression(
            compression,
            CapabilityEvidenceRecord::new(
                state,
                source,
                confidence,
                self.session_generation,
                self.revision.saturating_add(1),
            ),
        )
    }

    /// Merge pre-built encoding evidence.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown encoding or stale session evidence.
    pub fn merge_encoding(
        &mut self,
        encoding: GraphicsEncoding,
        candidate: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, GraphicsCapabilityError> {
        if !encoding.is_known() {
            return Err(GraphicsCapabilityError::UnknownEncoding);
        }
        self.check_generation(candidate)?;
        self.revision = self.revision.max(candidate.revision).saturating_add(1);
        let resolved = self.encoding(encoding).merge(candidate);
        self.set_encoding(encoding, resolved);
        Ok(resolved)
    }

    /// Merge pre-built compression evidence.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown compression mode or stale session
    /// evidence.
    pub fn merge_compression(
        &mut self,
        compression: GraphicsCompression,
        candidate: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, GraphicsCapabilityError> {
        if !matches!(compression, GraphicsCompression::Zlib) {
            return Err(GraphicsCapabilityError::UnknownCompression);
        }
        self.check_generation(candidate)?;
        self.revision = self.revision.max(candidate.revision).saturating_add(1);
        let resolved = self.zlib.merge(candidate);
        self.zlib = resolved;
        Ok(resolved)
    }

    fn check_generation(
        &self,
        candidate: CapabilityEvidenceRecord,
    ) -> Result<(), GraphicsCapabilityError> {
        if candidate.session_generation != self.session_generation {
            return Err(GraphicsCapabilityError::StaleEvidence {
                expected: self.session_generation,
                actual: candidate.session_generation,
            });
        }
        Ok(())
    }

    fn set_encoding(&mut self, encoding: GraphicsEncoding, evidence: CapabilityEvidenceRecord) {
        match encoding {
            GraphicsEncoding::RawRgb => self.raw_rgb = evidence,
            GraphicsEncoding::RawRgba => self.raw_rgba = evidence,
            GraphicsEncoding::Png => self.png = evidence,
            GraphicsEncoding::Sixel => self.sixel = evidence,
            GraphicsEncoding::Iterm2Image => self.iterm2_image = evidence,
            GraphicsEncoding::Unknown => {}
        }
    }
}

/// The axis that violated a graphics dimension rule.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DimensionAxis {
    /// Image width.
    Width,
    /// Image height.
    Height,
}

/// A bounded graphics declaration or capability admission failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsPayloadError {
    /// The encoding is not recognized.
    UnknownEncoding,
    /// The compression mode is not recognized.
    UnknownCompression,
    /// One format/compression pairing is not part of the admitted contract.
    InvalidCompressionCombination {
        /// The requested encoding.
        encoding: GraphicsEncoding,
        /// The requested compression.
        compression: GraphicsCompression,
    },
    /// A dimension was zero.
    ZeroDimension {
        /// The zero dimension.
        axis: DimensionAxis,
    },
    /// A dimension exceeded the hard edge limit.
    DimensionLimitExceeded {
        /// The oversized dimension.
        axis: DimensionAxis,
        /// The supplied dimension.
        actual: u32,
        /// The hard edge limit.
        maximum: u32,
    },
    /// The image area exceeded the hard pixel limit.
    PixelLimitExceeded {
        /// The supplied pixel area.
        actual: u64,
        /// The hard area limit.
        maximum: u64,
    },
    /// A declaration had no payload bytes.
    EmptyPayload,
    /// The encoded payload exceeded the hard byte limit.
    PayloadLimitExceeded {
        /// The supplied byte count.
        actual: u64,
        /// The hard byte limit.
        maximum: u64,
    },
    /// Raw RGB/RGBA data did not match dimensions and channel width.
    RawPayloadMismatch {
        /// The required raw byte count.
        expected: u64,
        /// The declared raw byte count.
        actual: u64,
    },
    /// A compressed declaration is not smaller than its raw representation.
    CompressionNotBeneficial {
        /// Raw byte count implied by dimensions and format.
        uncompressed: u64,
        /// Declared compressed byte count.
        compressed: u64,
    },
    /// The implied raw decoded data exceeded the hard byte limit.
    DecodedPayloadLimitExceeded {
        /// The implied decoded byte count.
        actual: u64,
        /// The hard decoded byte limit.
        maximum: u64,
    },
    /// The encoding has no usable capability evidence.
    EncodingUnavailable {
        /// The requested encoding.
        encoding: GraphicsEncoding,
    },
    /// The compression has no usable capability evidence.
    CompressionUnavailable {
        /// The requested compression.
        compression: GraphicsCompression,
    },
}

impl fmt::Display for GraphicsPayloadError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownEncoding => formatter.write_str("graphics encoding is unknown"),
            Self::UnknownCompression => formatter.write_str("graphics compression is unknown"),
            Self::InvalidCompressionCombination { .. } => {
                formatter.write_str("graphics encoding/compression combination is invalid")
            }
            Self::ZeroDimension { axis } => write!(formatter, "graphics {axis:?} must be non-zero"),
            Self::DimensionLimitExceeded { axis, actual, maximum } => {
                write!(formatter, "graphics {axis:?} exceeds dimension limit: {actual} > {maximum}")
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics pixel limit exceeded: {actual} > {maximum}")
            }
            Self::EmptyPayload => formatter.write_str("graphics payload must not be empty"),
            Self::PayloadLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics payload limit exceeded: {actual} > {maximum}")
            }
            Self::RawPayloadMismatch { expected, actual } => write!(
                formatter,
                "raw graphics payload does not match dimensions: expected {expected}, got {actual}"
            ),
            Self::CompressionNotBeneficial { uncompressed, compressed } => write!(
                formatter,
                "compressed graphics payload is not beneficial: {compressed} >= {uncompressed}"
            ),
            Self::DecodedPayloadLimitExceeded { actual, maximum } => {
                write!(formatter, "decoded graphics payload limit exceeded: {actual} > {maximum}")
            }
            Self::EncodingUnavailable { .. } => {
                formatter.write_str("graphics encoding capability is unavailable")
            }
            Self::CompressionUnavailable { .. } => {
                formatter.write_str("graphics compression capability is unavailable")
            }
        }
    }
}

impl std::error::Error for GraphicsPayloadError {}

/// A malformed or stale capability observation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsCapabilityError {
    /// The encoding key is not recognized.
    UnknownEncoding,
    /// The compression key is not recognized or is not independently tracked.
    UnknownCompression,
    /// The evidence belongs to another terminal session generation.
    StaleEvidence {
        /// The profile's current generation.
        expected: u64,
        /// The candidate's generation.
        actual: u64,
    },
}

impl fmt::Display for GraphicsCapabilityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownEncoding => formatter.write_str("graphics encoding is unknown"),
            Self::UnknownCompression => formatter.write_str("graphics compression is unknown"),
            Self::StaleEvidence { expected, actual } => write!(
                formatter,
                "graphics capability evidence is stale: expected generation {expected}, got {actual}"
            ),
        }
    }
}

impl std::error::Error for GraphicsCapabilityError {}

fn valid_compression(encoding: GraphicsEncoding, compression: GraphicsCompression) -> bool {
    match compression {
        GraphicsCompression::None => true,
        GraphicsCompression::Zlib => {
            // PNG is already a compressed container.  Applying the Kitty
            // zlib wrapper would waste bytes and makes the payload contract
            // ambiguous, so only fixed-width raw pixels may request it.
            matches!(encoding, GraphicsEncoding::RawRgb | GraphicsEncoding::RawRgba)
        }
        GraphicsCompression::Unknown => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: CapabilityEvidenceSource = CapabilityEvidenceSource::ProbeReply;
    const CONFIDENCE: CapabilityConfidence = CapabilityConfidence::Confirmed;

    #[test]
    fn supported_fixture_admits_each_encoding_and_zlib_independently() {
        let profile = GraphicsCapabilityProfile::supported(3);
        for encoding in [
            GraphicsEncoding::RawRgb,
            GraphicsEncoding::RawRgba,
            GraphicsEncoding::Png,
            GraphicsEncoding::Sixel,
            GraphicsEncoding::Iterm2Image,
        ] {
            let payload_bytes = encoding.bytes_per_pixel().unwrap_or(1);
            assert!(
                GraphicsPayloadDeclaration::new(
                    encoding,
                    GraphicsCompression::None,
                    1,
                    1,
                    payload_bytes,
                )
                .is_ok_and(|payload| payload.admit(&profile).is_ok())
            );
        }
        assert!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::Zlib,
                1,
                1,
                2,
            )
            .is_ok_and(|payload| payload.admit(&profile).is_ok())
        );
    }

    #[test]
    fn partial_fixture_does_not_infer_sixel_or_iterm2_from_png() {
        let profile = GraphicsCapabilityProfile::partial(3);
        assert!(profile.supports_encoding(GraphicsEncoding::Png));
        assert!(!profile.supports_encoding(GraphicsEncoding::Sixel));
        assert!(!profile.supports_encoding(GraphicsEncoding::Iterm2Image));
        assert!(!profile.supports_compression(GraphicsCompression::Unknown));
    }

    #[test]
    fn contradictory_equal_strength_observations_resolve_to_unknown() {
        let mut profile = GraphicsCapabilityProfile::unknown(3);
        assert!(
            profile
                .observe_encoding(
                    GraphicsEncoding::Png,
                    CapabilityEvidence::Supported,
                    SOURCE,
                    CONFIDENCE
                )
                .is_ok_and(CapabilityEvidenceRecord::enables)
        );
        let contradictory = profile.observe_encoding(
            GraphicsEncoding::Png,
            CapabilityEvidence::Unsupported,
            SOURCE,
            CONFIDENCE,
        );
        assert_eq!(contradictory.map(|record| record.state), Ok(CapabilityEvidence::Unknown));
        assert!(!profile.supports_encoding(GraphicsEncoding::Png));
    }

    #[test]
    fn malformed_dimensions_payload_and_combinations_fail_closed() {
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::None,
                0,
                1,
                0
            ),
            Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Width })
        ));
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::None,
                1,
                1,
                MAX_GRAPHICS_PAYLOAD_BYTES + 1,
            ),
            Err(GraphicsPayloadError::PayloadLimitExceeded { .. })
        ));
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::Sixel,
                GraphicsCompression::Zlib,
                1,
                1,
                1,
            ),
            Err(GraphicsPayloadError::InvalidCompressionCombination { .. })
        ));
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::Unknown,
                GraphicsCompression::None,
                1,
                1,
                1
            ),
            Err(GraphicsPayloadError::UnknownEncoding)
        ));

        let malformed = GraphicsPayloadDeclaration {
            encoding: GraphicsEncoding::RawRgb,
            compression: GraphicsCompression::None,
            dimensions: GraphicsDimensions { width: 0, height: 1 },
            payload_bytes: 3,
        };
        assert!(matches!(
            malformed.admit(&GraphicsCapabilityProfile::supported(3)),
            Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Width })
        ));
    }

    #[test]
    fn raw_payload_must_match_dimensions_unless_compressed() {
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::None,
                2,
                1,
                3
            ),
            Err(GraphicsPayloadError::RawPayloadMismatch { expected: 6, actual: 3 })
        ));
        assert!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::Zlib,
                2,
                1,
                1,
            )
            .is_ok()
        );
        assert!(matches!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::RawRgb,
                GraphicsCompression::Zlib,
                2,
                1,
                6,
            ),
            Err(GraphicsPayloadError::CompressionNotBeneficial { .. })
        ));
    }

    #[test]
    fn stale_and_unknown_evidence_never_enables_a_method() {
        let mut profile = GraphicsCapabilityProfile::unknown(3);
        let stale =
            CapabilityEvidenceRecord::new(CapabilityEvidence::Supported, SOURCE, CONFIDENCE, 2, 1);
        assert!(matches!(
            profile.merge_encoding(GraphicsEncoding::RawRgb, stale),
            Err(GraphicsCapabilityError::StaleEvidence { expected: 3, actual: 2 })
        ));
        assert!(!profile.supports_encoding(GraphicsEncoding::RawRgb));
        assert!(!profile.supports_encoding(GraphicsEncoding::Unknown));
        assert!(!profile.supports_compression(GraphicsCompression::Unknown));
    }
}
