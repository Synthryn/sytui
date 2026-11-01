//! Bounded little-endian bundle readers, writers, and digests.

use std::str;

use super::{
    HASH_OFFSET, HASH_PRIME, MAX_STYLE_BUNDLE_STRING_BYTES, STYLE_BUNDLE_CHECKSUM_BYTES,
    StyleBundleError,
};

pub(super) struct Writer {
    bytes: Vec<u8>,
}

impl Writer {
    pub(super) fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    pub(super) fn bytes(&mut self, value: &[u8]) {
        self.bytes.extend_from_slice(value);
    }

    pub(super) fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    pub(super) fn u16(&mut self, value: u16) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn i64(&mut self, value: i64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn string(&mut self, value: &str) -> Result<(), StyleBundleError> {
        if value.len() > MAX_STYLE_BUNDLE_STRING_BYTES {
            return Err(StyleBundleError::limit("style bundle string exceeds its byte limit"));
        }
        self.u32(
            u32::try_from(value.len())
                .map_err(|_| StyleBundleError::overflow("string length overflowed"))?,
        );
        self.bytes(value.as_bytes());
        Ok(())
    }

    pub(super) fn finish(self) -> Vec<u8> {
        self.bytes
    }
}

pub(super) struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Reader<'a> {
    pub(super) const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    pub(super) fn remaining(&self) -> &'a [u8] {
        &self.bytes[self.cursor..]
    }

    pub(super) fn take(&mut self, length: usize) -> Result<&'a [u8], StyleBundleError> {
        let end = self
            .cursor
            .checked_add(length)
            .ok_or_else(|| StyleBundleError::invalid_encoding("style bundle cursor overflowed"))?;
        let value = self.bytes.get(self.cursor..end).ok_or_else(|| {
            StyleBundleError::invalid_encoding("style bundle payload is truncated")
        })?;
        self.cursor = end;
        Ok(value)
    }

    pub(super) fn u8(&mut self) -> Result<u8, StyleBundleError> {
        Ok(self.take(1)?[0])
    }

    pub(super) fn u16(&mut self) -> Result<u16, StyleBundleError> {
        let value = self.take(2)?;
        Ok(u16::from_le_bytes([value[0], value[1]]))
    }

    pub(super) fn u32(&mut self) -> Result<u32, StyleBundleError> {
        let value = self.take(4)?;
        Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
    }

    pub(super) fn u64(&mut self) -> Result<u64, StyleBundleError> {
        let value = self.take(8)?;
        Ok(u64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    pub(super) fn i64(&mut self) -> Result<i64, StyleBundleError> {
        let value = self.take(8)?;
        Ok(i64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    pub(super) fn string(&mut self, maximum: usize) -> Result<String, StyleBundleError> {
        let length = usize::try_from(self.u32()?)
            .map_err(|_| StyleBundleError::invalid_encoding("string length is unrepresentable"))?;
        if length > maximum || length > MAX_STYLE_BUNDLE_STRING_BYTES {
            return Err(StyleBundleError::limit("style bundle string exceeds its byte limit"));
        }
        str::from_utf8(self.take(length)?)
            .map(str::to_owned)
            .map_err(|_| StyleBundleError::invalid_encoding("style bundle string is not UTF-8"))
    }

    pub(super) fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}

pub(super) fn read_u64_at(bytes: &[u8]) -> u64 {
    let start = bytes.len() - STYLE_BUNDLE_CHECKSUM_BYTES;
    u64::from_le_bytes([
        bytes[start],
        bytes[start + 1],
        bytes[start + 2],
        bytes[start + 3],
        bytes[start + 4],
        bytes[start + 5],
        bytes[start + 6],
        bytes[start + 7],
    ])
}

pub(super) fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = HASH_OFFSET;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(HASH_PRIME);
    }
    hash
}
