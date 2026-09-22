use std::collections::BTreeMap;

use super::{
    admission::GraphicsResourceInput,
    ids::{GraphicsContentHash, GraphicsResourceKey},
    model::{
        ContentBlob, GraphicsResourceArithmetic, GraphicsResourceError, GraphicsResourceLedger,
        GraphicsResourceLimit, ResourceEntry,
    },
};

impl GraphicsResourceLedger {
    pub(crate) fn validate_replacement(
        &self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<(), GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let current =
            self.resources.get(&input.id).ok_or(GraphicsResourceError::Missing { id: input.id })?;
        if entry_matches(current.key, input, hash, &self.content) {
            return Ok(());
        }
        let content_reused = self.find_content(input, hash)?;
        let old_content_unique = self.content_is_unique(current.key);
        let new_content_bytes = if content_reused { 0 } else { input.bytes.len() };
        let projected = self
            .resident_bytes
            .checked_sub(old_content_unique)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?
            .checked_add(new_content_bytes)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        if projected > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual: projected,
                maximum: self.limits.max_bytes,
            });
        }
        self.peek_generation().map(|_| ())
    }

    pub(crate) fn replacement_key(
        &self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input)?;
        let current =
            self.resources.get(&input.id).ok_or(GraphicsResourceError::Missing { id: input.id })?;
        if entry_matches(current.key, input, hash, &self.content) {
            return Ok(current.key);
        }
        self.validate_replacement(input)?;
        let generation = self.peek_generation()?;
        Ok(GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        ))
    }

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

    pub(super) fn validate_input(
        &self,
        input: GraphicsResourceInput<'_>,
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
        Ok(GraphicsContentHash::from_bytes(input.bytes))
    }

    pub(super) fn find_content(
        &self,
        input: GraphicsResourceInput<'_>,
        hash: GraphicsContentHash,
    ) -> Result<bool, GraphicsResourceError> {
        let Some(blobs) = self.content.get(&hash) else { return Ok(false) };
        for blob in blobs {
            let same_metadata = blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions;
            if same_metadata && blob.bytes.as_ref() == input.bytes {
                return Ok(true);
            }
            if same_metadata {
                return Err(GraphicsResourceError::ContentHashCollision);
            }
        }
        Ok(false)
    }

    pub(super) fn content_bytes(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<&[u8], GraphicsResourceError> {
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
            .map(|blob| blob.bytes.as_ref())
            .ok_or(GraphicsResourceError::IdentityCollision { id: key.id() })
    }
}

pub(super) fn entry_matches(
    key: GraphicsResourceKey,
    input: GraphicsResourceInput<'_>,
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
                    && blob.bytes.as_ref() == input.bytes
            })
        })
}
