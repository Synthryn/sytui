use std::collections::BTreeMap;

use sytui_engine::SharedPixels;

use super::{
    admission::GraphicsResourceInput,
    ids::{GraphicsContentHash, GraphicsResourceKey},
    model::{
        ContentBlob, GraphicsResourceArithmetic, GraphicsResourceError, GraphicsResourceLedger,
        GraphicsResourceLimit, ResourceEntry,
    },
};

impl GraphicsResourceLedger {
    pub(super) fn lookup_entry(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&ResourceEntry, GraphicsResourceError> {
        let Some(entry) = self.resources.get(&key.id()) else {
            return Err(GraphicsResourceError::Missing { id: key.id() });
        };
        if entry.key.generation() != key.generation() {
            return Err(GraphicsResourceError::StaleGeneration {
                id: key.id(),
                expected: entry.key.generation(),
                actual: key.generation(),
            });
        }
        if entry.key != key {
            return Err(GraphicsResourceError::IdentityCollision { id: key.id() });
        }
        Ok(entry)
    }

    /// Check `input` against the limits and return its digest. A `hash` computed ahead must be
    /// the digest of `input.bytes`; it only saves reading them again, so debug and test builds
    /// read them anyway and refuse another digest.
    pub(super) fn validate_input(
        &self,
        input: &GraphicsResourceInput,
        hash: Option<GraphicsContentHash>,
    ) -> Result<GraphicsContentHash, GraphicsResourceError> {
        if !input.format.is_known() {
            return Err(GraphicsResourceError::UnknownFormat { format: input.format });
        }
        let width = input.dimensions.width;
        let height = input.dimensions.height;
        if width == 0 || height == 0 {
            return Err(GraphicsResourceError::InvalidDimensions { width, height });
        }
        if width > self.limits.max_width {
            return Err(GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Width,
                actual: width,
                maximum: self.limits.max_width,
            });
        }
        if height > self.limits.max_height {
            return Err(GraphicsResourceError::DimensionLimitExceeded {
                limit: GraphicsResourceLimit::Height,
                actual: height,
                maximum: self.limits.max_height,
            });
        }
        let pixels = u64::from(width).checked_mul(u64::from(height)).ok_or(
            GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Pixels,
            },
        )?;
        if pixels > self.limits.max_pixels {
            return Err(GraphicsResourceError::PixelLimitExceeded {
                actual: pixels,
                maximum: self.limits.max_pixels,
            });
        }
        let bytes = input.bytes.len();
        if bytes == 0 || bytes > self.limits.max_payload_bytes {
            return Err(GraphicsResourceError::PayloadByteLimitExceeded {
                actual: bytes,
                maximum: self.limits.max_payload_bytes,
            });
        }
        if let Some(bytes_per_pixel) = input.format.bytes_per_pixel() {
            let expected = pixels.checked_mul(bytes_per_pixel).ok_or(
                GraphicsResourceError::ArithmeticOverflow {
                    operation: GraphicsResourceArithmetic::Bytes,
                },
            )?;
            if expected != u64::try_from(bytes).unwrap_or(u64::MAX) {
                return Err(GraphicsResourceError::RawByteLengthMismatch {
                    expected,
                    actual: bytes,
                });
            }
        }
        let Some(hash) = hash else { return Ok(GraphicsContentHash::from_bytes(&input.bytes)) };
        debug_assert_eq!(
            hash,
            GraphicsContentHash::from_bytes(&input.bytes),
            "a digest computed ahead is not the digest of the admitted bytes"
        );
        Ok(hash)
    }

    pub(super) fn find_content(
        &self,
        input: &GraphicsResourceInput,
        hash: GraphicsContentHash,
    ) -> Result<bool, GraphicsResourceError> {
        let Some(blobs) = self.content.get(&hash) else { return Ok(false) };
        for blob in blobs {
            let same_metadata = blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions;
            if same_metadata && blob.bytes == input.bytes {
                return Ok(true);
            }
            if same_metadata {
                return Err(GraphicsResourceError::ContentHashCollision);
            }
        }
        Ok(false)
    }

    pub(super) fn content_pixels(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&SharedPixels, GraphicsResourceError> {
        let Some(blobs) = self.content.get(&key.hash()) else {
            return Err(GraphicsResourceError::IdentityCollision { id: key.id() });
        };
        blobs
            .iter()
            .find(|blob| {
                blob.kind == key.kind()
                    && blob.format == key.format()
                    && blob.dimensions == key.dimensions()
            })
            .map(|blob| &blob.bytes)
            .ok_or(GraphicsResourceError::IdentityCollision { id: key.id() })
    }
}

pub(super) fn entry_matches(
    key: GraphicsResourceKey,
    input: &GraphicsResourceInput,
    hash: GraphicsContentHash,
    content: &BTreeMap<GraphicsContentHash, Vec<ContentBlob>>,
) -> bool {
    key.kind() == input.kind
        && key.format() == input.format
        && key.dimensions() == input.dimensions
        && key.hash() == hash
        && content.get(&hash).is_some_and(|blobs| {
            blobs.iter().any(|blob| {
                blob.kind == input.kind
                    && blob.format == input.format
                    && blob.dimensions == input.dimensions
                    && blob.bytes == input.bytes
            })
        })
}
