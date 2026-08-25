use alloc::{string::String, vec::Vec};

use crate::{LimitError, LimitKind, ValueError};

/// Maximum encoded mutation batch size.
pub const MAX_BATCH_BYTES: u32 = 1_048_576;
/// Maximum records in a mutation or event batch.
pub const MAX_RECORDS: u32 = 4_096;
/// Maximum nested container depth in a batch.
pub const MAX_NESTING_DEPTH: u16 = 64;
/// Maximum UTF-8 text payload in one value.
pub const MAX_TEXT_BYTES: u32 = 65_536;
/// Maximum encoded event batch returned by one poll.
pub const MAX_EVENT_BYTES: u32 = 262_144;
/// Maximum diagnostic payload returned by one poll.
pub const MAX_DIAGNOSTIC_BYTES: u32 = 16_384;
/// Maximum number of commits waiting for a session acknowledgement.
pub const MAX_PENDING_COMMITS: u16 = 256;

/// Independent budgets applied before a value enters the private wire model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    max_batch_bytes: u32,
    max_records: u32,
    max_nesting_depth: u16,
    max_text_bytes: u32,
    max_event_bytes: u32,
    max_diagnostic_bytes: u32,
    max_pending_commits: u16,
}

impl Limits {
    /// The default limits used by native sessions.
    pub const DEFAULT: Self = Self {
        max_batch_bytes: MAX_BATCH_BYTES,
        max_records: MAX_RECORDS,
        max_nesting_depth: MAX_NESTING_DEPTH,
        max_text_bytes: MAX_TEXT_BYTES,
        max_event_bytes: MAX_EVENT_BYTES,
        max_diagnostic_bytes: MAX_DIAGNOSTIC_BYTES,
        max_pending_commits: MAX_PENDING_COMMITS,
    };

    /// Construct a custom set of non-zero limits.
    pub const fn new(
        max_batch_bytes: u32,
        max_records: u32,
        max_nesting_depth: u16,
        max_text_bytes: u32,
        max_event_bytes: u32,
        max_diagnostic_bytes: u32,
        max_pending_commits: u16,
    ) -> Result<Self, LimitError> {
        let checks = [
            (LimitKind::BatchBytes, max_batch_bytes as u64),
            (LimitKind::Records, max_records as u64),
            (LimitKind::NestingDepth, max_nesting_depth as u64),
            (LimitKind::TextBytes, max_text_bytes as u64),
            (LimitKind::EventBytes, max_event_bytes as u64),
            (LimitKind::DiagnosticBytes, max_diagnostic_bytes as u64),
            (LimitKind::PendingCommits, max_pending_commits as u64),
        ];
        let mut index = 0;
        while index < checks.len() {
            let (kind, maximum) = checks[index];
            if maximum == 0 {
                return Err(LimitError::Invalid { kind, maximum });
            }
            index += 1;
        }
        Ok(Self {
            max_batch_bytes,
            max_records,
            max_nesting_depth,
            max_text_bytes,
            max_event_bytes,
            max_diagnostic_bytes,
            max_pending_commits,
        })
    }

    /// Check that all limits are non-zero.
    pub const fn validate(self) -> Result<(), LimitError> {
        if self.max_batch_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::BatchBytes, maximum: 0 });
        }
        if self.max_records == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::Records, maximum: 0 });
        }
        if self.max_nesting_depth == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::NestingDepth, maximum: 0 });
        }
        if self.max_text_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::TextBytes, maximum: 0 });
        }
        if self.max_event_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::EventBytes, maximum: 0 });
        }
        if self.max_diagnostic_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::DiagnosticBytes, maximum: 0 });
        }
        if self.max_pending_commits == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::PendingCommits, maximum: 0 });
        }
        Ok(())
    }

    pub const fn max_batch_bytes(self) -> u32 {
        self.max_batch_bytes
    }

    pub const fn max_records(self) -> u32 {
        self.max_records
    }

    pub const fn max_nesting_depth(self) -> u16 {
        self.max_nesting_depth
    }

    pub const fn max_text_bytes(self) -> u32 {
        self.max_text_bytes
    }

    pub const fn max_event_bytes(self) -> u32 {
        self.max_event_bytes
    }

    pub const fn max_diagnostic_bytes(self) -> u32 {
        self.max_diagnostic_bytes
    }

    pub const fn max_pending_commits(self) -> u16 {
        self.max_pending_commits
    }

    /// Validate aggregate batch budgets without allocating or decoding.
    pub fn validate_batch(
        self,
        bytes: usize,
        records: usize,
        nesting_depth: usize,
        text_bytes: usize,
    ) -> Result<(), LimitError> {
        check(LimitKind::BatchBytes, bytes, self.max_batch_bytes as u64)?;
        check(LimitKind::Records, records, self.max_records as u64)?;
        check(LimitKind::NestingDepth, nesting_depth, self.max_nesting_depth as u64)?;
        check(LimitKind::TextBytes, text_bytes, self.max_text_bytes as u64)
    }

    /// Validate a poll's event budget.
    pub fn validate_event_bytes(self, bytes: usize) -> Result<(), LimitError> {
        check(LimitKind::EventBytes, bytes, self.max_event_bytes as u64)
    }

    /// Validate a diagnostic budget.
    pub fn validate_diagnostic_bytes(self, bytes: usize) -> Result<(), LimitError> {
        check(LimitKind::DiagnosticBytes, bytes, self.max_diagnostic_bytes as u64)
    }

    /// Validate the number of acknowledgements waiting for a session.
    pub fn validate_pending_commits(self, count: usize) -> Result<(), LimitError> {
        check(LimitKind::PendingCommits, count, self.max_pending_commits as u64)
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

fn check(kind: LimitKind, actual: usize, maximum: u64) -> Result<(), LimitError> {
    let actual = u64::try_from(actual).unwrap_or(u64::MAX);
    if actual > maximum { Err(LimitError::Exceeded { kind, actual, maximum }) } else { Ok(()) }
}

/// An owned byte value admitted under an explicit maximum.
#[derive(Clone, PartialEq, Eq)]
pub struct BoundedBytes {
    inner: Vec<u8>,
}

impl BoundedBytes {
    /// Copy bytes after checking their maximum length.
    pub fn try_from_slice(bytes: &[u8], maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::Bytes, bytes.len(), maximum as u64)?;
        Ok(Self { inner: bytes.to_vec() })
    }

    /// Admit an owned byte vector without copying it.
    pub fn try_from_vec(bytes: Vec<u8>, maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::Bytes, bytes.len(), maximum as u64)?;
        Ok(Self { inner: bytes })
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.inner
    }

    pub fn as_bytes(&self) -> &[u8] {
        self.as_slice()
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    pub fn into_vec(self) -> Vec<u8> {
        self.inner
    }
}

impl core::fmt::Debug for BoundedBytes {
    fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        formatter.debug_tuple("BoundedBytes").field(&self.inner).finish()
    }
}

/// An owned, valid UTF-8 value admitted under an explicit byte maximum.
#[derive(Clone, PartialEq, Eq)]
pub struct BoundedText {
    inner: String,
}

impl BoundedText {
    /// Copy text after checking its UTF-8 byte length.
    pub fn try_from_str(text: &str, maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::TextBytes, text.len(), maximum as u64)?;
        Ok(Self { inner: String::from(text) })
    }

    /// Validate UTF-8 and copy bytes after checking their maximum length.
    pub fn try_from_bytes(bytes: &[u8], maximum: u32) -> Result<Self, crate::ProtocolError> {
        check(LimitKind::TextBytes, bytes.len(), maximum as u64)?;
        let text = core::str::from_utf8(bytes).map_err(|_| ValueError::InvalidUtf8)?;
        Ok(Self { inner: String::from(text) })
    }

    pub fn as_str(&self) -> &str {
        &self.inner
    }

    pub fn as_bytes(&self) -> &[u8] {
        self.inner.as_bytes()
    }

    pub fn len(&self) -> usize {
        self.inner.len()
    }

    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    pub fn into_string(self) -> String {
        self.inner
    }
}

impl core::fmt::Debug for BoundedText {
    fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        formatter.debug_tuple("BoundedText").field(&self.inner).finish()
    }
}
