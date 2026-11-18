//! Protocol bounds, bounded text and the clip rectangle value.

use alloc::{string::String, vec::Vec};

use crate::{LimitError, LimitKind, ValueError};

/// A validated half-open rectangle shared by independent native adapters.
///
/// The rectangle deliberately carries no renderer or terminal ownership. It
/// is used only after a higher layer has resolved one canonical visibility
/// result, so lower layers do not need to depend on the engine crate.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct ClipRect {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

/// Rejection returned by [`ClipRect::validate`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ClipRectError {
    /// The rectangle has an empty extent.
    Empty,
    /// A derived union cannot fit the wire representation.
    Unrepresentable,
}

impl ClipRect {
    /// Construct a rectangle without validation.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Construct a non-empty rectangle.
    ///
    /// # Errors
    ///
    /// Returns [`ClipRectError::Empty`] when either extent is zero.
    pub const fn try_new(x: i32, y: i32, width: u32, height: u32) -> Result<Self, ClipRectError> {
        if width == 0 || height == 0 {
            return Err(ClipRectError::Empty);
        }
        Ok(Self::new(x, y, width, height))
    }

    /// Return whether this rectangle has visible area.
    #[must_use]
    pub const fn is_non_empty(self) -> bool {
        self.width != 0 && self.height != 0
    }

    /// Validate this rectangle.
    ///
    /// # Errors
    ///
    /// Returns [`ClipRectError::Empty`] when either extent is zero.
    pub const fn validate(self) -> Result<(), ClipRectError> {
        if self.is_non_empty() { Ok(()) } else { Err(ClipRectError::Empty) }
    }

    /// Return the exclusive right edge.
    #[must_use]
    pub fn right(self) -> Option<i64> {
        i64::from(self.x).checked_add(i64::from(self.width))
    }

    /// Return the exclusive bottom edge.
    #[must_use]
    pub fn bottom(self) -> Option<i64> {
        i64::from(self.y).checked_add(i64::from(self.height))
    }

    /// Return the non-empty intersection of two rectangles.
    #[must_use]
    pub fn intersect(self, other: Self) -> Option<Self> {
        if !self.is_non_empty() || !other.is_non_empty() {
            return None;
        }
        let left = i64::from(self.x).max(i64::from(other.x));
        let top = i64::from(self.y).max(i64::from(other.y));
        let right = self.right()?.min(other.right()?);
        let bottom = self.bottom()?.min(other.bottom()?);
        if left >= right || top >= bottom {
            return None;
        }
        Some(Self::new(
            i32::try_from(left).ok()?,
            i32::try_from(top).ok()?,
            u32::try_from(right - left).ok()?,
            u32::try_from(bottom - top).ok()?,
        ))
    }

    /// Return the non-empty union of two rectangles.
    ///
    /// # Errors
    ///
    /// Returns [`ClipRectError::Empty`] for an empty input or
    /// [`ClipRectError::Unrepresentable`] when the union exceeds this type.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn union(self, other: Self) -> Result<Self, ClipRectError> {
        self.validate().map_err(|_| ClipRectError::Empty)?;
        other.validate().map_err(|_| ClipRectError::Empty)?;
        let left = i64::from(self.x).min(i64::from(other.x));
        let top = i64::from(self.y).min(i64::from(other.y));
        let right = self
            .right()
            .ok_or(ClipRectError::Unrepresentable)?
            .max(other.right().ok_or(ClipRectError::Unrepresentable)?);
        let bottom = self
            .bottom()
            .ok_or(ClipRectError::Unrepresentable)?
            .max(other.bottom().ok_or(ClipRectError::Unrepresentable)?);
        let width = u32::try_from(right - left).map_err(|_| ClipRectError::Unrepresentable)?;
        let height = u32::try_from(bottom - top).map_err(|_| ClipRectError::Unrepresentable)?;
        Ok(Self::new(
            i32::try_from(left).map_err(|_| ClipRectError::Unrepresentable)?,
            i32::try_from(top).map_err(|_| ClipRectError::Unrepresentable)?,
            width,
            height,
        ))
    }
}

/// Maximum encoded mutation batch size.
pub const MAX_BATCH_BYTES: u32 = 3_145_728;
/// Maximum records in a mutation or event batch.
pub const MAX_RECORDS: u32 = 4_096;
/// Maximum nested container depth in a batch.
pub const MAX_NESTING_DEPTH: u16 = 64;
/// Maximum UTF-8 text payload in one value.
pub const MAX_TEXT_BYTES: u32 = 65_536;
/// Maximum bytes in one binary media property value (an encoded image, for example).
pub const MAX_MEDIA_BYTES: u32 = 1_048_576;
/// Maximum binary media property bytes shared by every property in one mutation batch.
pub const MAX_MEDIA_BATCH_BYTES: u32 = 2_097_152;
/// Maximum encoded event batch returned by one poll.
pub const MAX_EVENT_BYTES: u32 = 262_144;
/// Maximum diagnostic payload returned by one poll.
pub const MAX_DIAGNOSTIC_BYTES: u32 = 16_384;
/// Maximum number of commits waiting for a session acknowledgement.
pub const MAX_PENDING_COMMITS: u16 = 256;

/// Independent budgets applied before a value enters the private wire model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    batch_bytes: u32,
    records: u32,
    nesting_depth: u16,
    text_bytes: u32,
    media_bytes: u32,
    media_batch_bytes: u32,
    event_bytes: u32,
    diagnostic_bytes: u32,
    pending_commits: u16,
}

impl Limits {
    /// The default limits used by native sessions.
    pub const DEFAULT: Self = Self {
        batch_bytes: MAX_BATCH_BYTES,
        records: MAX_RECORDS,
        nesting_depth: MAX_NESTING_DEPTH,
        text_bytes: MAX_TEXT_BYTES,
        media_bytes: MAX_MEDIA_BYTES,
        media_batch_bytes: MAX_MEDIA_BATCH_BYTES,
        event_bytes: MAX_EVENT_BYTES,
        diagnostic_bytes: MAX_DIAGNOSTIC_BYTES,
        pending_commits: MAX_PENDING_COMMITS,
    };

    /// Construct a custom set of non-zero limits with the default media budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when any limit is zero.
    pub const fn new(
        max_batch_bytes: u32,
        max_records: u32,
        max_nesting_depth: u16,
        max_text_bytes: u32,
        max_event_bytes: u32,
        max_diagnostic_bytes: u32,
        max_pending_commits: u16,
    ) -> Result<Self, LimitError> {
        let limits = Self {
            batch_bytes: max_batch_bytes,
            records: max_records,
            nesting_depth: max_nesting_depth,
            text_bytes: max_text_bytes,
            media_bytes: MAX_MEDIA_BYTES,
            media_batch_bytes: MAX_MEDIA_BATCH_BYTES,
            event_bytes: max_event_bytes,
            diagnostic_bytes: max_diagnostic_bytes,
            pending_commits: max_pending_commits,
        };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Replace the binary media property budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when a budget is zero or the per-property budget exceeds the batch budget.
    pub const fn with_media_limits(
        self,
        max_media_bytes: u32,
        max_media_batch_bytes: u32,
    ) -> Result<Self, LimitError> {
        let limits =
            Self { media_bytes: max_media_bytes, media_batch_bytes: max_media_batch_bytes, ..self };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Check that all limits are non-zero.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured limit is zero.
    pub const fn validate(self) -> Result<(), LimitError> {
        if self.batch_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::BatchBytes, maximum: 0 });
        }
        if self.records == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::Records, maximum: 0 });
        }
        if self.nesting_depth == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::NestingDepth, maximum: 0 });
        }
        if self.text_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::TextBytes, maximum: 0 });
        }
        if self.media_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::Bytes, maximum: 0 });
        }
        if self.media_batch_bytes < self.media_bytes {
            return Err(LimitError::Invalid {
                kind: LimitKind::MediaBytes,
                maximum: self.media_batch_bytes as u64,
            });
        }
        if self.event_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::EventBytes, maximum: 0 });
        }
        if self.diagnostic_bytes == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::DiagnosticBytes, maximum: 0 });
        }
        if self.pending_commits == 0 {
            return Err(LimitError::Invalid { kind: LimitKind::PendingCommits, maximum: 0 });
        }
        Ok(())
    }

    /// Largest encoded mutation batch, in bytes.
    #[must_use]
    pub const fn max_batch_bytes(self) -> u32 {
        self.batch_bytes
    }

    /// Most records in one batch.
    #[must_use]
    pub const fn max_records(self) -> u32 {
        self.records
    }

    /// Deepest record nesting.
    #[must_use]
    pub const fn max_nesting_depth(self) -> u16 {
        self.nesting_depth
    }

    /// Largest text value, in bytes.
    #[must_use]
    pub const fn max_text_bytes(self) -> u32 {
        self.text_bytes
    }

    /// Largest media payload, in bytes.
    #[must_use]
    pub const fn max_media_bytes(self) -> u32 {
        self.media_bytes
    }

    /// Largest media payload per batch, in bytes.
    #[must_use]
    pub const fn max_media_batch_bytes(self) -> u32 {
        self.media_batch_bytes
    }

    /// Largest encoded event batch, in bytes.
    #[must_use]
    pub const fn max_event_bytes(self) -> u32 {
        self.event_bytes
    }

    /// Largest diagnostic payload, in bytes.
    #[must_use]
    pub const fn max_diagnostic_bytes(self) -> u32 {
        self.diagnostic_bytes
    }

    /// Most commits awaiting acknowledgement.
    #[must_use]
    pub const fn max_pending_commits(self) -> u16 {
        self.pending_commits
    }

    /// Validate aggregate batch budgets without allocating or decoding.
    ///
    /// # Errors
    ///
    /// Returns an error when a batch budget is exceeded.
    pub fn validate_batch(
        self,
        bytes: usize,
        records: usize,
        nesting_depth: usize,
        text_bytes: usize,
        media_bytes: usize,
    ) -> Result<(), LimitError> {
        check(LimitKind::BatchBytes, bytes, u64::from(self.batch_bytes))?;
        check(LimitKind::Records, records, u64::from(self.records))?;
        check(LimitKind::NestingDepth, nesting_depth, u64::from(self.nesting_depth))?;
        check(LimitKind::TextBytes, text_bytes, u64::from(self.text_bytes))?;
        check(LimitKind::MediaBytes, media_bytes, u64::from(self.media_batch_bytes))
    }

    /// Validate a poll's event budget.
    ///
    /// # Errors
    ///
    /// Returns an error when the event budget is exceeded.
    pub fn validate_event_bytes(self, bytes: usize) -> Result<(), LimitError> {
        check(LimitKind::EventBytes, bytes, u64::from(self.event_bytes))
    }

    /// Validate a diagnostic budget.
    ///
    /// # Errors
    ///
    /// Returns an error when the diagnostic budget is exceeded.
    pub fn validate_diagnostic_bytes(self, bytes: usize) -> Result<(), LimitError> {
        check(LimitKind::DiagnosticBytes, bytes, u64::from(self.diagnostic_bytes))
    }

    /// Validate the number of acknowledgements waiting for a session.
    ///
    /// # Errors
    ///
    /// Returns an error when the pending-commit budget is exceeded.
    pub fn validate_pending_commits(self, count: usize) -> Result<(), LimitError> {
        check(LimitKind::PendingCommits, count, u64::from(self.pending_commits))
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
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` exceeds `maximum`.
    pub fn try_from_slice(bytes: &[u8], maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::Bytes, bytes.len(), u64::from(maximum))?;
        Ok(Self { inner: bytes.to_vec() })
    }

    /// Admit an owned byte vector without copying it.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` exceeds `maximum`.
    pub fn try_from_vec(bytes: Vec<u8>, maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::Bytes, bytes.len(), u64::from(maximum))?;
        Ok(Self { inner: bytes })
    }

    /// The bytes.
    #[must_use]
    pub fn as_slice(&self) -> &[u8] {
        &self.inner
    }

    /// Return the contents as a byte slice.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        self.as_slice()
    }

    /// Length in bytes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.inner.len()
    }

    /// Whether there are no bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    /// Take the bytes.
    #[must_use]
    pub fn into_vec(self) -> Vec<u8> {
        self.inner
    }
}

impl core::fmt::Debug for BoundedBytes {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("BoundedBytes").field(&self.inner).finish()
    }
}

/// An owned, valid UTF-8 value admitted under an explicit byte maximum.
#[derive(Clone, PartialEq, Eq)]
pub struct BoundedText {
    inner: String,
}

impl BoundedText {
    /// Copy text after checking its UTF-8 byte length.
    ///
    /// # Errors
    ///
    /// Returns an error when `text` exceeds `maximum` bytes.
    pub fn try_from_str(text: &str, maximum: u32) -> Result<Self, LimitError> {
        check(LimitKind::TextBytes, text.len(), u64::from(maximum))?;
        Ok(Self { inner: String::from(text) })
    }

    /// Validate UTF-8 and copy bytes after checking their maximum length.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` exceeds `maximum` or is not valid UTF-8.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn try_from_bytes(bytes: &[u8], maximum: u32) -> Result<Self, crate::ProtocolError> {
        check(LimitKind::TextBytes, bytes.len(), u64::from(maximum))?;
        let text = core::str::from_utf8(bytes).map_err(|_| ValueError::InvalidUtf8)?;
        Ok(Self { inner: String::from(text) })
    }

    /// The text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.inner
    }

    /// The UTF-8 bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        self.inner.as_bytes()
    }

    /// Length in bytes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.inner.len()
    }

    /// Whether the text is empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    /// Take the text.
    #[must_use]
    pub fn into_string(self) -> String {
        self.inner
    }
}

impl core::fmt::Debug for BoundedText {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_tuple("BoundedText").field(&self.inner).finish()
    }
}
