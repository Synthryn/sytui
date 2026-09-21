//! Bounded direct payloads for the Kitty graphics protocol.
//!
//! Raw pixels are packed before they reach the transfer layer. PNG bytes stay
//! opaque here; base64 framing belongs to a later layer.

use core::fmt;

use crate::{
    DimensionAxis, GraphicsCapabilityProfile, GraphicsCompression, GraphicsDimensions,
    GraphicsEncoding, GraphicsPayloadError, KittyAction, KittyCommand, KittyCommandError,
    KittyField, KittyFormat, KittyTransmission,
};

/// Maximum bytes retained by one direct Kitty payload.
pub const MAX_KITTY_TRANSFER_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;

/// Arithmetic operation used while validating a direct payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyPayloadArithmetic {
    /// Width multiplied by bytes per pixel.
    RowBytes,
    /// Stride multiplied by height.
    SourceBytes,
    /// Packed row bytes multiplied by height.
    PayloadBytes,
}

/// Stable classification for direct payload failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyPayloadErrorKind {
    /// The format is not a direct Kitty format.
    UnsupportedFormat,
    /// Dimensions are zero or outside the hard bounds.
    InvalidDimensions,
    /// The row stride cannot represent the requested pixels.
    InvalidStride,
    /// Source bytes do not describe the declared rows.
    LengthMismatch,
    /// The payload exceeds the hard byte bound.
    PayloadLimitExceeded,
    /// No payload bytes were supplied.
    EmptyPayload,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
    /// The payload backing allocation was rejected by the allocator.
    AllocationFailed,
    /// Capability evidence did not prove the requested format.
    EncodingUnavailable,
    /// Compression was not valid for the payload format.
    InvalidCompression,
    /// Compression capability evidence was unavailable.
    CompressionUnavailable,
    /// Compressed bytes were malformed or exceeded the decoded bound.
    CompressionMalformed,
}

/// Error returned while constructing or admitting a direct Kitty payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyPayloadError {
    /// The format is not one of the three direct Kitty formats.
    UnsupportedFormat { format: KittyFormat },
    /// A payload dimension is zero.
    ZeroDimension { axis: DimensionAxis },
    /// A payload dimension exceeds the hard bound.
    DimensionLimitExceeded {
        /// Dimension axis that exceeded the bound.
        axis: DimensionAxis,
        /// Supplied dimension.
        actual: u32,
        /// Hard dimension bound.
        maximum: u32,
    },
    /// The payload's pixel area exceeds the hard bound.
    PixelLimitExceeded {
        /// Supplied pixel area.
        actual: u64,
        /// Hard pixel bound.
        maximum: u64,
    },
    /// The source stride is smaller than one packed row.
    StrideTooSmall {
        /// Minimum stride required by the format and width.
        required: usize,
        /// Supplied source stride.
        actual: usize,
    },
    /// The source stride exceeds the bounded payload policy.
    StrideLimitExceeded {
        /// Supplied source stride.
        actual: usize,
        /// Hard source stride bound.
        maximum: usize,
    },
    /// A checked row, source, or output byte calculation overflowed.
    ArithmeticOverflow { operation: KittyPayloadArithmetic },
    /// The source length does not equal `stride * height`.
    PayloadLengthMismatch {
        /// Required source bytes.
        expected: usize,
        /// Supplied source bytes.
        actual: usize,
    },
    /// A non-empty PNG or packed payload was not supplied.
    EmptyPayload,
    /// The packed or opaque payload exceeds the hard bound.
    PayloadLimitExceeded {
        /// Supplied byte count.
        actual: usize,
        /// Hard payload bound.
        maximum: usize,
    },
    /// The payload backing allocation could not be reserved.
    AllocationFailed {
        /// Requested allocation bytes.
        bytes: usize,
    },
    /// The requested format has no current positive capability evidence.
    EncodingUnavailable { format: KittyFormat },
    /// The requested compression mode is not valid for this payload format.
    InvalidCompression { format: KittyFormat, compression: GraphicsCompression },
    /// The requested compression mode has no current positive evidence.
    CompressionUnavailable { compression: GraphicsCompression },
    /// The zlib stream was malformed or did not decode to the exact raw size.
    CompressionMalformed,
}

impl KittyPayloadError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> KittyPayloadErrorKind {
        match self {
            Self::UnsupportedFormat { .. } => KittyPayloadErrorKind::UnsupportedFormat,
            Self::ZeroDimension { .. }
            | Self::DimensionLimitExceeded { .. }
            | Self::PixelLimitExceeded { .. } => KittyPayloadErrorKind::InvalidDimensions,
            Self::StrideTooSmall { .. } | Self::StrideLimitExceeded { .. } => {
                KittyPayloadErrorKind::InvalidStride
            }
            Self::ArithmeticOverflow { .. } => KittyPayloadErrorKind::ArithmeticOverflow,
            Self::PayloadLengthMismatch { .. } => KittyPayloadErrorKind::LengthMismatch,
            Self::EmptyPayload => KittyPayloadErrorKind::EmptyPayload,
            Self::PayloadLimitExceeded { .. } => KittyPayloadErrorKind::PayloadLimitExceeded,
            Self::AllocationFailed { .. } => KittyPayloadErrorKind::AllocationFailed,
            Self::EncodingUnavailable { .. } => KittyPayloadErrorKind::EncodingUnavailable,
            Self::InvalidCompression { .. } => KittyPayloadErrorKind::InvalidCompression,
            Self::CompressionUnavailable { .. } => KittyPayloadErrorKind::CompressionUnavailable,
            Self::CompressionMalformed => KittyPayloadErrorKind::CompressionMalformed,
        }
    }
}

impl fmt::Display for KittyPayloadError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedFormat { format } => {
                write!(formatter, "Kitty direct payload format {format:?} is unsupported")
            }
            Self::ZeroDimension { axis } => {
                write!(formatter, "Kitty payload {axis:?} must be non-zero")
            }
            Self::DimensionLimitExceeded { axis, actual, maximum } => write!(
                formatter,
                "Kitty payload {axis:?} exceeds dimension limit: {actual} > {maximum}"
            ),
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "Kitty payload pixel limit exceeded: {actual} > {maximum}")
            }
            Self::StrideTooSmall { required, actual } => {
                write!(formatter, "Kitty payload stride is too small: {actual} < {required}")
            }
            Self::StrideLimitExceeded { actual, maximum } => {
                write!(formatter, "Kitty payload stride limit exceeded: {actual} > {maximum}")
            }
            Self::ArithmeticOverflow { operation } => {
                write!(formatter, "Kitty payload {operation:?} arithmetic overflowed")
            }
            Self::PayloadLengthMismatch { expected, actual } => write!(
                formatter,
                "Kitty payload length does not match dimensions: expected {expected}, got {actual}"
            ),
            Self::EmptyPayload => formatter.write_str("Kitty payload must not be empty"),
            Self::PayloadLimitExceeded { actual, maximum } => {
                write!(formatter, "Kitty payload limit exceeded: {actual} > {maximum}")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "Kitty payload allocation of {bytes} bytes failed")
            }
            Self::EncodingUnavailable { format } => {
                write!(formatter, "Kitty payload format capability is unavailable: {format:?}")
            }
            Self::InvalidCompression { format, compression } => write!(
                formatter,
                "Kitty payload compression {compression:?} is invalid for {format:?}"
            ),
            Self::CompressionUnavailable { compression } => {
                write!(
                    formatter,
                    "Kitty payload compression capability is unavailable: {compression:?}"
                )
            }
            Self::CompressionMalformed => formatter.write_str("Kitty zlib payload is malformed"),
        }
    }
}

impl std::error::Error for KittyPayloadError {}

/// Metadata needed to emit one direct Kitty transmission.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyPayloadMetadata {
    /// Kitty wire format.
    format: KittyFormat,
    /// Image width, omitted for opaque PNG bytes.
    width: Option<u32>,
    /// Image height, omitted for opaque PNG bytes.
    height: Option<u32>,
    /// Packed payload stride, omitted for opaque PNG bytes.
    stride: Option<usize>,
    /// Number of packed or opaque payload bytes.
    payload_bytes: usize,
    /// Compression applied to the payload bytes.
    compression: GraphicsCompression,
}

impl KittyPayloadMetadata {
    /// Return the dimensions for raw pixels.
    #[must_use]
    pub const fn dimensions(self) -> Option<GraphicsDimensions> {
        match (self.width, self.height) {
            (Some(width), Some(height)) => Some(GraphicsDimensions { width, height }),
            _ => None,
        }
    }

    /// Return the exact typed KGP fields for a direct transmission.
    #[must_use]
    pub fn fields(self) -> Vec<KittyField> {
        let mut fields = vec![
            KittyField::Format(self.format),
            KittyField::Transmission(KittyTransmission::Direct),
        ];
        if !matches!(self.compression, GraphicsCompression::None) {
            fields.push(KittyField::Compression(self.compression));
        }
        if let (Some(width), Some(height)) = (self.width, self.height) {
            fields.extend([
                KittyField::Width(u64::from(width)),
                KittyField::Height(u64::from(height)),
            ]);
        }
        fields
    }

    /// Return the encoded payload byte count.
    #[must_use]
    pub const fn byte_len(self) -> usize {
        self.payload_bytes
    }

    /// Return the compression applied to the payload bytes.
    #[must_use]
    pub const fn compression(self) -> GraphicsCompression {
        self.compression
    }

    /// Build a payload-free command containing only this transmission metadata.
    ///
    /// Payload bytes are intentionally left to the later base64/chunking layer.
    /// No placement fields are added.
    ///
    /// # Errors
    ///
    /// Returns a Kitty command validation error if the metadata cannot be
    /// represented by the bounded command encoder.
    pub fn command(self) -> Result<KittyCommand, KittyCommandError> {
        KittyCommand::new(KittyAction::Transmit).with_fields(self.fields())
    }

    /// Encode the direct metadata envelope without a payload.
    ///
    /// This is useful for exact protocol vectors; binary payload framing is a
    /// separate operation.
    ///
    /// # Errors
    ///
    /// Returns a Kitty command validation error if the metadata cannot be
    /// represented by the bounded command encoder.
    pub fn encode_metadata(self) -> Result<Vec<u8>, KittyCommandError> {
        self.command()?.encode()
    }
}

/// An owned, validated direct RGB, RGBA, or PNG payload.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyTransferPayload {
    metadata: KittyPayloadMetadata,
    bytes: Vec<u8>,
}

impl KittyTransferPayload {
    /// Construct packed RGB bytes from a source with no row padding.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when dimensions or source bytes are
    /// outside the bounded direct-payload contract.
    pub fn rgb(
        width: u32,
        height: u32,
        bytes: impl AsRef<[u8]>,
    ) -> Result<Self, KittyPayloadError> {
        checked_dimensions(width, height)?;
        let width_bytes = checked_row_bytes(KittyFormat::Rgb, width)?;
        Self::rgb_with_stride(width, height, width_bytes, bytes)
    }

    /// Construct packed RGB bytes from a source with an explicit row stride.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when dimensions, stride, or source bytes
    /// are outside the bounded direct-payload contract.
    pub fn rgb_with_stride(
        width: u32,
        height: u32,
        stride: usize,
        bytes: impl AsRef<[u8]>,
    ) -> Result<Self, KittyPayloadError> {
        Self::raw(KittyFormat::Rgb, width, height, stride, bytes.as_ref())
    }

    /// Construct packed RGBA bytes from a source with no row padding.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when dimensions or source bytes are
    /// outside the bounded direct-payload contract.
    pub fn rgba(
        width: u32,
        height: u32,
        bytes: impl AsRef<[u8]>,
    ) -> Result<Self, KittyPayloadError> {
        checked_dimensions(width, height)?;
        let width_bytes = checked_row_bytes(KittyFormat::Rgba, width)?;
        Self::rgba_with_stride(width, height, width_bytes, bytes)
    }

    /// Construct packed RGBA bytes from a source with an explicit row stride.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when dimensions, stride, or source bytes
    /// are outside the bounded direct-payload contract.
    pub fn rgba_with_stride(
        width: u32,
        height: u32,
        stride: usize,
        bytes: impl AsRef<[u8]>,
    ) -> Result<Self, KittyPayloadError> {
        Self::raw(KittyFormat::Rgba, width, height, stride, bytes.as_ref())
    }

    /// Construct an opaque PNG payload without decoding or rewriting its bytes.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when the byte slice is empty or exceeds
    /// the bounded direct-payload contract.
    pub fn png(bytes: impl AsRef<[u8]>) -> Result<Self, KittyPayloadError> {
        let bytes = bytes.as_ref();
        validate_opaque_len(bytes.len())?;
        let mut owned = Vec::new();
        owned
            .try_reserve_exact(bytes.len())
            .map_err(|_| KittyPayloadError::AllocationFailed { bytes: bytes.len() })?;
        owned.extend_from_slice(bytes);
        Ok(Self {
            metadata: KittyPayloadMetadata {
                format: KittyFormat::Png,
                width: None,
                height: None,
                stride: None,
                payload_bytes: owned.len(),
                compression: GraphicsCompression::None,
            },
            bytes: owned,
        })
    }

    /// Construct any supported raw format from an explicitly strided source.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when the format, dimensions, stride, or
    /// source bytes are outside the bounded direct-payload contract.
    fn raw(
        format: KittyFormat,
        width: u32,
        height: u32,
        stride: usize,
        bytes: &[u8],
    ) -> Result<Self, KittyPayloadError> {
        let channels = match format {
            KittyFormat::Rgb => 3,
            KittyFormat::Rgba => 4,
            KittyFormat::Png => return Err(KittyPayloadError::UnsupportedFormat { format }),
        };
        let dimensions = checked_dimensions(width, height)?;
        let row_bytes = checked_row_bytes_with_channels(width, channels)?;
        if stride < row_bytes {
            return Err(KittyPayloadError::StrideTooSmall { required: row_bytes, actual: stride });
        }
        if stride > MAX_KITTY_TRANSFER_PAYLOAD_BYTES {
            return Err(KittyPayloadError::StrideLimitExceeded {
                actual: stride,
                maximum: MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
            });
        }
        let source_bytes = stride.checked_mul(dimensions.height as usize).ok_or(
            KittyPayloadError::ArithmeticOverflow {
                operation: KittyPayloadArithmetic::SourceBytes,
            },
        )?;
        let packed_bytes = row_bytes.checked_mul(dimensions.height as usize).ok_or(
            KittyPayloadError::ArithmeticOverflow {
                operation: KittyPayloadArithmetic::PayloadBytes,
            },
        )?;
        if source_bytes > MAX_KITTY_TRANSFER_PAYLOAD_BYTES {
            return Err(KittyPayloadError::PayloadLimitExceeded {
                actual: source_bytes,
                maximum: MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
            });
        }
        if packed_bytes > MAX_KITTY_TRANSFER_PAYLOAD_BYTES {
            return Err(KittyPayloadError::PayloadLimitExceeded {
                actual: packed_bytes,
                maximum: MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
            });
        }
        if bytes.len() != source_bytes {
            return Err(KittyPayloadError::PayloadLengthMismatch {
                expected: source_bytes,
                actual: bytes.len(),
            });
        }

        let mut owned = Vec::new();
        owned
            .try_reserve_exact(packed_bytes)
            .map_err(|_| KittyPayloadError::AllocationFailed { bytes: packed_bytes })?;
        for row in bytes.chunks_exact(stride) {
            owned.extend_from_slice(&row[..row_bytes]);
        }
        Ok(Self {
            metadata: KittyPayloadMetadata {
                format,
                width: Some(dimensions.width),
                height: Some(dimensions.height),
                stride: Some(row_bytes),
                payload_bytes: packed_bytes,
                compression: GraphicsCompression::None,
            },
            bytes: owned,
        })
    }

    /// Return the typed payload metadata.
    #[must_use]
    pub const fn metadata(&self) -> KittyPayloadMetadata {
        self.metadata
    }

    /// Return the image dimensions, or `None` for PNG bytes.
    #[must_use]
    pub const fn dimensions(&self) -> Option<GraphicsDimensions> {
        self.metadata.dimensions()
    }

    /// Return the Kitty format.
    #[must_use]
    pub const fn format(&self) -> KittyFormat {
        self.metadata.format
    }

    /// Return the compression applied to the payload bytes.
    #[must_use]
    pub const fn compression(&self) -> GraphicsCompression {
        self.metadata.compression
    }

    /// Return the capability encoding represented by this payload.
    #[must_use]
    pub const fn encoding(&self) -> GraphicsEncoding {
        self.format().encoding()
    }

    /// Return raw width, or `None` for PNG.
    #[must_use]
    pub const fn width(&self) -> Option<u32> {
        self.metadata.width
    }

    /// Return raw height, or `None` for PNG.
    #[must_use]
    pub const fn height(&self) -> Option<u32> {
        self.metadata.height
    }

    /// Return packed stride, or `None` for PNG.
    #[must_use]
    pub const fn stride(&self) -> Option<usize> {
        self.metadata.stride
    }

    /// Return the exact packed or opaque payload length.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.metadata.payload_bytes
    }

    /// Return the exact packed or opaque payload length.
    #[must_use]
    pub const fn payload_bytes(&self) -> usize {
        self.len()
    }

    /// Return whether the payload contains no bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Borrow the packed or opaque payload bytes.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the payload bytes.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Select zlib only when it is valid and makes the payload smaller.
    ///
    /// Raw RGB and RGBA bytes are compressed with Kitty's zlib wrapper. PNG
    /// bytes are already compressed and are returned unchanged. Calling this
    /// on an already compressed payload is also a no-op.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError`] when the source is outside the bounded
    /// payload contract or compression cannot be represented safely.
    pub fn compress(&self) -> Result<Self, KittyPayloadError> {
        if !matches!(self.compression(), GraphicsCompression::None)
            || matches!(self.format(), KittyFormat::Png)
        {
            return Ok(self.clone());
        }
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&self.bytes, 6);
        if compressed.len() >= self.bytes.len() {
            return Ok(self.clone());
        }
        validate_opaque_len(compressed.len())?;
        let mut metadata = self.metadata;
        metadata.compression = GraphicsCompression::Zlib;
        metadata.payload_bytes = compressed.len();
        Ok(Self { metadata, bytes: compressed })
    }

    /// Select compression using capability evidence.
    ///
    /// Missing zlib evidence is a normal downgrade to uncompressed bytes;
    /// malformed payloads and stale encoding evidence still return errors.
    /// This keeps optional compression from suppressing required failures.
    ///
    /// # Errors
    ///
    /// Returns an encoding admission error when the profile does not prove
    /// support for this payload's format.
    pub fn choose_compression(
        &self,
        profile: &GraphicsCapabilityProfile,
    ) -> Result<Self, KittyPayloadError> {
        if !profile.supports_encoding(self.encoding()) {
            return Err(KittyPayloadError::EncodingUnavailable { format: self.format() });
        }
        if !matches!(self.compression(), GraphicsCompression::None) {
            return self.clone().admit(profile);
        }
        if matches!(self.format(), KittyFormat::Png)
            || !profile.supports_compression(GraphicsCompression::Zlib)
        {
            return Ok(self.clone());
        }
        self.compress()
    }

    /// Decompress the payload to its exact original bytes.
    ///
    /// The decoded size is derived from the checked raw dimensions and is
    /// passed to the inflater before it allocates output storage.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError::CompressionMalformed`] for invalid zlib
    /// bytes or a decoded length that does not match the original payload.
    pub fn decompress(&self) -> Result<Vec<u8>, KittyPayloadError> {
        if self.metadata.payload_bytes != self.bytes.len() {
            return Err(KittyPayloadError::CompressionMalformed);
        }
        if matches!(self.compression(), GraphicsCompression::None) {
            return clone_bounded(&self.bytes);
        }
        let expected = expected_raw_bytes(self.metadata)?;
        let decoded =
            miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&self.bytes, expected)
                .map_err(|_| KittyPayloadError::CompressionMalformed)?;
        if decoded.len() != expected {
            return Err(KittyPayloadError::CompressionMalformed);
        }
        Ok(decoded)
    }

    /// Return the exact typed KGP fields for this direct payload.
    #[must_use]
    pub fn fields(&self) -> Vec<KittyField> {
        self.metadata.fields()
    }

    /// Build a payload-free Kitty command with no placement fields.
    ///
    /// # Errors
    ///
    /// Returns a Kitty command validation error if the metadata cannot be
    /// represented by the bounded command encoder.
    pub fn command(&self) -> Result<KittyCommand, KittyCommandError> {
        self.metadata.command()
    }

    /// Encode only the direct Kitty metadata envelope.
    ///
    /// # Errors
    ///
    /// Returns a Kitty command validation error if the metadata cannot be
    /// represented by the bounded command encoder.
    pub fn encode_metadata(&self) -> Result<Vec<u8>, KittyCommandError> {
        self.metadata.encode_metadata()
    }

    /// Admit this payload only when its format has current positive evidence.
    ///
    /// # Errors
    ///
    /// Returns [`KittyPayloadError::EncodingUnavailable`] when the profile
    /// does not prove support for this payload format.
    pub fn admit(self, profile: &GraphicsCapabilityProfile) -> Result<Self, KittyPayloadError> {
        if profile.supports_encoding(self.format().encoding()) {
            if profile.supports_compression(self.compression()) {
                Ok(self)
            } else {
                Err(KittyPayloadError::CompressionUnavailable { compression: self.compression() })
            }
        } else {
            Err(KittyPayloadError::EncodingUnavailable { format: self.format() })
        }
    }
}

impl KittyFormat {
    const fn encoding(self) -> GraphicsEncoding {
        match self {
            Self::Rgb => GraphicsEncoding::RawRgb,
            Self::Rgba => GraphicsEncoding::RawRgba,
            Self::Png => GraphicsEncoding::Png,
        }
    }
}

fn checked_row_bytes(format: KittyFormat, width: u32) -> Result<usize, KittyPayloadError> {
    let channels = match format {
        KittyFormat::Rgb => 3,
        KittyFormat::Rgba => 4,
        KittyFormat::Png => return Err(KittyPayloadError::UnsupportedFormat { format }),
    };
    checked_row_bytes_with_channels(width, channels)
}

fn checked_dimensions(width: u32, height: u32) -> Result<GraphicsDimensions, KittyPayloadError> {
    GraphicsDimensions::new(width, height).map_err(|error| match error {
        GraphicsPayloadError::ZeroDimension { axis } => KittyPayloadError::ZeroDimension { axis },
        GraphicsPayloadError::DimensionLimitExceeded { axis, actual, maximum } => {
            KittyPayloadError::DimensionLimitExceeded { axis, actual, maximum }
        }
        GraphicsPayloadError::PixelLimitExceeded { actual, maximum } => {
            KittyPayloadError::PixelLimitExceeded { actual, maximum }
        }
        _ => KittyPayloadError::ArithmeticOverflow {
            operation: KittyPayloadArithmetic::PayloadBytes,
        },
    })
}

fn checked_row_bytes_with_channels(
    width: u32,
    channels: usize,
) -> Result<usize, KittyPayloadError> {
    (width as usize).checked_mul(channels).ok_or(KittyPayloadError::ArithmeticOverflow {
        operation: KittyPayloadArithmetic::RowBytes,
    })
}

fn validate_opaque_len(bytes: usize) -> Result<(), KittyPayloadError> {
    if bytes == 0 {
        return Err(KittyPayloadError::EmptyPayload);
    }
    if bytes > MAX_KITTY_TRANSFER_PAYLOAD_BYTES {
        return Err(KittyPayloadError::PayloadLimitExceeded {
            actual: bytes,
            maximum: MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
        });
    }
    Ok(())
}

fn expected_raw_bytes(metadata: KittyPayloadMetadata) -> Result<usize, KittyPayloadError> {
    let (Some(stride), Some(height)) = (metadata.stride, metadata.height) else {
        return Err(KittyPayloadError::CompressionMalformed);
    };
    let expected =
        stride.checked_mul(height as usize).ok_or(KittyPayloadError::ArithmeticOverflow {
            operation: KittyPayloadArithmetic::PayloadBytes,
        })?;
    if expected > MAX_KITTY_TRANSFER_PAYLOAD_BYTES {
        return Err(KittyPayloadError::PayloadLimitExceeded {
            actual: expected,
            maximum: MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
        });
    }
    Ok(expected)
}

fn clone_bounded(bytes: &[u8]) -> Result<Vec<u8>, KittyPayloadError> {
    validate_opaque_len(bytes.len())?;
    let mut owned = Vec::new();
    owned
        .try_reserve_exact(bytes.len())
        .map_err(|_| KittyPayloadError::AllocationFailed { bytes: bytes.len() })?;
    owned.extend_from_slice(bytes);
    Ok(owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_metadata_and_pixels_are_exact() {
        let payload = KittyTransferPayload::rgb(2, 1, [1, 2, 3, 4, 5, 6])
            .unwrap_or_else(|_| panic!("valid RGB payload"));
        assert_eq!(payload.format(), KittyFormat::Rgb);
        assert_eq!(payload.width(), Some(2));
        assert_eq!(payload.height(), Some(1));
        assert_eq!(payload.stride(), Some(6));
        assert_eq!(payload.bytes(), [1, 2, 3, 4, 5, 6]);
        assert_eq!(payload.encode_metadata(), Ok(b"\x1b_Ga=t,f=24,t=d,s=2,v=1\x1b\\".to_vec()));
        let command = payload.command().and_then(|command| command.with_payload(b"AAAA"));
        assert_eq!(
            command.and_then(|command| command.encode()),
            Ok(b"\x1b_Ga=t,f=24,t=d,s=2,v=1;AAAA\x1b\\".to_vec())
        );
    }

    #[test]
    fn rgba_padding_is_removed_before_ownership() {
        let payload = KittyTransferPayload::rgba_with_stride(
            1,
            2,
            8,
            [1, 2, 3, 4, 9, 9, 9, 9, 5, 6, 7, 8, 0, 0, 0, 0],
        )
        .unwrap_or_else(|_| panic!("valid strided RGBA payload"));
        assert_eq!(payload.bytes(), [1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(payload.len(), 8);
        assert_eq!(payload.stride(), Some(4));
        assert_eq!(payload.encode_metadata(), Ok(b"\x1b_Ga=t,f=32,t=d,s=1,v=2\x1b\\".to_vec()));
    }

    #[test]
    fn png_bytes_stay_opaque_and_omit_dimensions() {
        let payload = KittyTransferPayload::png([0, 0xff, 0, 0x89])
            .unwrap_or_else(|_| panic!("valid opaque PNG payload"));
        assert_eq!(payload.format(), KittyFormat::Png);
        assert_eq!(payload.width(), None);
        assert_eq!(payload.height(), None);
        assert_eq!(payload.stride(), None);
        assert_eq!(payload.bytes(), [0, 0xff, 0, 0x89]);
        assert_eq!(payload.encode_metadata(), Ok(b"\x1b_Ga=t,f=100,t=d\x1b\\".to_vec()));
    }

    #[test]
    fn malformed_rows_fail_before_copying() {
        assert_eq!(
            KittyTransferPayload::rgb_with_stride(2, 1, 5, [0; 6]),
            Err(KittyPayloadError::StrideTooSmall { required: 6, actual: 5 })
        );
        assert_eq!(
            KittyTransferPayload::rgb_with_stride(2, 2, 8, [0; 15]),
            Err(KittyPayloadError::PayloadLengthMismatch { expected: 16, actual: 15 })
        );
        assert_eq!(KittyTransferPayload::png([]), Err(KittyPayloadError::EmptyPayload));
    }

    #[test]
    fn hostile_dimensions_and_payloads_are_bounded() {
        assert!(matches!(
            KittyTransferPayload::rgba(u32::MAX, u32::MAX, []),
            Err(KittyPayloadError::DimensionLimitExceeded { .. })
        ));
        assert!(matches!(
            KittyTransferPayload::rgba(4_096, 4_096, []),
            Err(KittyPayloadError::PayloadLimitExceeded { .. })
        ));
        assert!(matches!(
            KittyTransferPayload::png(vec![0; MAX_KITTY_TRANSFER_PAYLOAD_BYTES + 1]),
            Err(KittyPayloadError::PayloadLimitExceeded { .. })
        ));
    }

    #[test]
    fn admission_requires_format_evidence() {
        let payload =
            KittyTransferPayload::png([1, 2, 3]).unwrap_or_else(|_| panic!("valid payload"));
        assert!(payload.clone().admit(&GraphicsCapabilityProfile::unknown(0)).is_err());
        assert!(payload.admit(&GraphicsCapabilityProfile::partial(0)).is_ok());
    }

    #[test]
    fn zlib_selection_is_beneficial_and_round_trips_exactly() {
        let original = vec![0; 64 * 64 * 4];
        let payload = KittyTransferPayload::rgba(64, 64, &original)
            .unwrap_or_else(|_| panic!("valid RGBA payload"));
        let compressed = payload
            .choose_compression(&GraphicsCapabilityProfile::partial(0))
            .unwrap_or_else(|_| panic!("compression selection"));
        assert_eq!(compressed.compression(), GraphicsCompression::Zlib);
        assert!(compressed.len() < payload.len());
        assert_eq!(compressed.decompress(), Ok(original));
        assert!(compressed.fields().contains(&KittyField::Compression(GraphicsCompression::Zlib)));
        assert!(compressed.clone().admit(&GraphicsCapabilityProfile::partial(0)).is_ok());
        let mut no_zlib = GraphicsCapabilityProfile::partial(0);
        no_zlib.zlib = crate::CapabilityEvidenceRecord::unknown(0);
        assert_eq!(
            compressed.admit(&no_zlib),
            Err(KittyPayloadError::CompressionUnavailable {
                compression: GraphicsCompression::Zlib
            })
        );
    }

    #[test]
    fn zlib_selection_downgrades_when_not_beneficial_and_never_wraps_png() {
        let source = (0..=u8::MAX).cycle().take(192).collect::<Vec<_>>();
        let raw = KittyTransferPayload::rgb(64, 1, &source)
            .unwrap_or_else(|_| panic!("valid RGB payload"));
        let selected = raw
            .choose_compression(&GraphicsCapabilityProfile::partial(0))
            .unwrap_or_else(|_| panic!("compression selection"));
        assert_eq!(selected.compression(), GraphicsCompression::None);
        assert_eq!(selected.bytes(), raw.bytes());

        let png =
            KittyTransferPayload::png(vec![0; 256]).unwrap_or_else(|_| panic!("valid PNG payload"));
        let selected = png
            .choose_compression(&GraphicsCapabilityProfile::partial(0))
            .unwrap_or_else(|_| panic!("PNG compression selection"));
        assert_eq!(selected.compression(), GraphicsCompression::None);
        assert_eq!(selected.bytes(), png.bytes());
        assert_eq!(selected.decompress(), Ok(vec![0; 256]));
    }

    #[test]
    fn malformed_zlib_is_rejected_before_unbounded_inflate() {
        let payload = KittyTransferPayload {
            metadata: KittyPayloadMetadata {
                format: KittyFormat::Rgb,
                width: Some(2),
                height: Some(1),
                stride: Some(6),
                payload_bytes: 3,
                compression: GraphicsCompression::Zlib,
            },
            bytes: vec![0xff, 0xff, 0xff],
        };
        assert_eq!(payload.decompress(), Err(KittyPayloadError::CompressionMalformed));
    }
}
