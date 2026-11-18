//! Bounded little-endian readers and writers for the registry wire format.

use std::str;

use super::catalog::StyleRegistryError;
use super::validation::{invalid_encoding, limit_error};

pub(super) struct Writer {
    bytes: Vec<u8>,
}

impl Writer {
    pub(super) fn with_capacity(capacity: usize) -> Self {
        Self { bytes: Vec::with_capacity(capacity) }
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

    pub(super) fn string(&mut self, value: &str) {
        self.u32(u32::try_from(value.len()).unwrap_or(u32::MAX));
        self.bytes(value.as_bytes());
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
    pub(super) fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    pub(super) fn take(&mut self, length: usize) -> Result<&'a [u8], StyleRegistryError> {
        let end = self
            .cursor
            .checked_add(length)
            .ok_or_else(|| invalid_encoding("style registry cursor overflow"))?;
        let value = self
            .bytes
            .get(self.cursor..end)
            .ok_or_else(|| invalid_encoding("style registry payload is truncated"))?;
        self.cursor = end;
        Ok(value)
    }

    pub(super) fn u8(&mut self) -> Result<u8, StyleRegistryError> {
        Ok(self.take(1)?[0])
    }

    pub(super) fn u16(&mut self) -> Result<u16, StyleRegistryError> {
        let value = self.take(2)?;
        Ok(u16::from_le_bytes([value[0], value[1]]))
    }

    pub(super) fn u32(&mut self) -> Result<u32, StyleRegistryError> {
        let value = self.take(4)?;
        Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
    }

    pub(super) fn u64(&mut self) -> Result<u64, StyleRegistryError> {
        let value = self.take(8)?;
        Ok(u64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    pub(super) fn i64(&mut self) -> Result<i64, StyleRegistryError> {
        let value = self.take(8)?;
        Ok(i64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn string(&mut self, maximum: usize) -> Result<String, StyleRegistryError> {
        let length = usize::try_from(self.u32()?)
            .map_err(|_| invalid_encoding("string length cannot be represented"))?;
        if length > maximum {
            return Err(limit_error("style registry string exceeds its limit"));
        }
        str::from_utf8(self.take(length)?)
            .map(str::to_owned)
            .map_err(|_| invalid_encoding("style registry string is not UTF-8"))
    }

    pub(super) const fn position(&self) -> usize {
        self.cursor
    }

    pub(super) fn remaining(&self) -> &'a [u8] {
        &self.bytes[self.cursor..]
    }

    pub(super) fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}
