//! Bounded append/replace text deltas for incrementally streamed content.
//!
//! The delta buffer is deliberately independent from retained nodes and wire
//! mutations.  It gives those callers one checked seam for applying text
//! chunks without allocating an unbounded intermediate string.

use core::fmt;

/// Maximum bytes admitted for one delta source.
pub const MAX_TEXT_DELTA_BYTES: usize = crate::MAX_UNICODE_INPUT_BYTES;

/// A bounded change to a streamed text value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TextDelta<'a> {
    /// Add text to the end of the current value.
    Append(&'a str),
    /// Replace the current value with text.
    Replace(&'a str),
}

impl<'a> TextDelta<'a> {
    /// Construct an append delta.
    #[must_use]
    pub const fn append(text: &'a str) -> Self {
        Self::Append(text)
    }

    /// Construct a replacement delta.
    #[must_use]
    pub const fn replace(text: &'a str) -> Self {
        Self::Replace(text)
    }

    const fn text(self) -> &'a str {
        match self {
            Self::Append(text) | Self::Replace(text) => text,
        }
    }
}

/// Errors returned before a text delta can be admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum TextDeltaError {
    /// The source chunk exceeded the configured per-delta bound.
    SourceTooLarge {
        /// Size of the offending chunk.
        actual: usize,
        /// Configured per-delta bound.
        maximum: usize,
    },
    /// The initial value exceeded the configured stream bound.
    InitialTooLarge {
        /// Size of the initial value.
        actual: usize,
        /// Configured stream bound.
        maximum: usize,
    },
    /// A cancelled stream cannot receive more content.
    Cancelled,
    /// The stream revision cannot be incremented further.
    RevisionExhausted,
    /// The stream bound must be non-zero and no larger than the engine input bound.
    InvalidLimit {
        /// Rejected bound.
        maximum: usize,
    },
}

impl fmt::Display for TextDeltaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SourceTooLarge { actual, maximum } => {
                write!(f, "text delta source exceeds {maximum} bytes (got {actual})")
            }
            Self::InitialTooLarge { actual, maximum } => {
                write!(f, "initial stream text exceeds {maximum} bytes (got {actual})")
            }
            Self::Cancelled => f.write_str("text stream is cancelled"),
            Self::RevisionExhausted => f.write_str("text stream revision is exhausted"),
            Self::InvalidLimit { maximum } => {
                write!(f, "text stream limit is invalid: {maximum} bytes")
            }
        }
    }
}

impl std::error::Error for TextDeltaError {}

/// Receipt for one admitted delta.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextDeltaReceipt {
    /// Monotonic stream revision after this delta.
    pub revision: u64,
    /// Current UTF-8 byte length.
    pub bytes: usize,
    /// Whether this update discarded text to stay within the stream bound.
    pub truncated: bool,
}

/// A bounded text value that accepts append/replace deltas.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextDeltaBuffer {
    text: String,
    maximum: usize,
    revision: u64,
    truncated: bool,
    cancelled: bool,
}

impl TextDeltaBuffer {
    /// Create a stream with a checked initial value and byte bound.
    ///
    /// # Errors
    ///
    /// Returns an error when `maximum` is invalid or `initial` exceeds it.
    pub fn new(initial: &str, maximum: usize) -> Result<Self, TextDeltaError> {
        validate_limit(maximum)?;
        if initial.len() > maximum {
            return Err(TextDeltaError::InitialTooLarge { actual: initial.len(), maximum });
        }
        Ok(Self {
            text: String::from(initial),
            maximum,
            revision: 0,
            truncated: false,
            cancelled: false,
        })
    }

    /// Return the configured stream byte bound.
    #[must_use]
    pub const fn maximum(&self) -> usize {
        self.maximum
    }

    /// Return the current stream revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the current retained text without materializing another value.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Return the current retained UTF-8 byte length.
    #[must_use]
    pub fn bytes(&self) -> usize {
        self.text.len()
    }

    /// Return whether any admitted delta has discarded source text.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Return whether this stream has been cancelled.
    #[must_use]
    pub const fn is_cancelled(&self) -> bool {
        self.cancelled
    }

    /// Cancel the stream. Repeated cancellation is harmless.
    pub fn cancel(&mut self) {
        self.cancelled = true;
    }

    /// Apply one bounded delta without enumerating or copying unrelated text.
    ///
    /// # Errors
    ///
    /// Returns an error when the stream is cancelled or the delta exceeds its bounds.
    pub fn apply(&mut self, delta: TextDelta<'_>) -> Result<TextDeltaReceipt, TextDeltaError> {
        if self.cancelled {
            return Err(TextDeltaError::Cancelled);
        }
        let source = delta.text();
        if source.len() > MAX_TEXT_DELTA_BYTES {
            return Err(TextDeltaError::SourceTooLarge {
                actual: source.len(),
                maximum: MAX_TEXT_DELTA_BYTES,
            });
        }
        let revision = self.revision.checked_add(1).ok_or(TextDeltaError::RevisionExhausted)?;
        let truncated = match delta {
            TextDelta::Replace(_) => {
                let end = utf8_prefix_end(source, self.maximum);
                self.text.clear();
                self.text.push_str(&source[..end]);
                end < source.len()
            }
            TextDelta::Append(_) => {
                let source_start = utf8_tail_start(source, self.maximum);
                let admitted_source = &source[source_start..];
                if self.text.len().saturating_add(admitted_source.len()) <= self.maximum {
                    self.text.push_str(admitted_source);
                    source_start > 0
                } else {
                    let available = self.maximum.saturating_sub(admitted_source.len());
                    let start = utf8_tail_start(&self.text, available);
                    let mut next = String::with_capacity(self.maximum);
                    next.push_str(&self.text[start..]);
                    next.push_str(admitted_source);
                    self.text = next;
                    source_start > 0 || start > 0
                }
            }
        };
        self.truncated |= truncated;
        self.revision = revision;
        Ok(TextDeltaReceipt { revision: self.revision, bytes: self.text.len(), truncated })
    }
}

fn validate_limit(maximum: usize) -> Result<(), TextDeltaError> {
    if maximum == 0 || maximum > MAX_TEXT_DELTA_BYTES {
        return Err(TextDeltaError::InvalidLimit { maximum });
    }
    Ok(())
}

fn utf8_prefix_end(value: &str, maximum: usize) -> usize {
    if value.len() <= maximum {
        return value.len();
    }
    let mut end = maximum;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    end
}

fn utf8_tail_start(value: &str, maximum: usize) -> usize {
    if value.len() <= maximum {
        return 0;
    }
    let mut start = value.len() - maximum;
    while start < value.len() && !value.is_char_boundary(start) {
        start += 1;
    }
    start
}

#[cfg(test)]
mod tests {
    use super::{TextDelta, TextDeltaBuffer, TextDeltaError};

    #[test]
    fn append_and_replace_increment_revision_without_copying_unrelated_state() {
        let mut stream = TextDeltaBuffer::new("old", 64).expect("stream");
        let appended = stream.apply(TextDelta::append(" text")).expect("append");
        assert_eq!(appended.revision, 1);
        assert_eq!(stream.text(), "old text");
        let replaced = stream.apply(TextDelta::replace("new")).expect("replace");
        assert_eq!(replaced.revision, 2);
        assert_eq!(stream.text(), "new");
    }

    #[test]
    fn append_retains_the_newest_utf8_boundary_when_the_stream_is_truncated() {
        let mut stream = TextDeltaBuffer::new("abc", 6).expect("stream");
        let receipt = stream.apply(TextDelta::append("界ef")).expect("append");
        assert!(receipt.truncated);
        assert_eq!(stream.text(), "c界ef");
        assert_eq!(stream.bytes(), 6);
    }

    #[test]
    fn replacement_retains_a_prefix_and_marks_truncation() {
        let mut stream = TextDeltaBuffer::new("", 5).expect("stream");
        let receipt = stream.apply(TextDelta::replace("abcdef")).expect("replace");
        assert!(receipt.truncated);
        assert_eq!(stream.text(), "abcde");
    }

    #[test]
    fn cancellation_and_source_limits_are_checked_before_mutation() {
        let mut stream = TextDeltaBuffer::new("ok", 8).expect("stream");
        stream.cancel();
        stream.revision = u64::MAX;
        let unchanged = stream.clone();
        assert_eq!(stream.apply(TextDelta::append("later")), Err(TextDeltaError::Cancelled));
        assert_eq!(stream, unchanged);

        let mut stream = TextDeltaBuffer::new("ok", 8).expect("stream");
        stream.revision = u64::MAX;
        let unchanged = stream.clone();
        assert_eq!(
            stream.apply(TextDelta::append(&"x".repeat(super::MAX_TEXT_DELTA_BYTES + 1))),
            Err(TextDeltaError::SourceTooLarge {
                actual: super::MAX_TEXT_DELTA_BYTES + 1,
                maximum: super::MAX_TEXT_DELTA_BYTES,
            })
        );
        assert_eq!(stream, unchanged);
    }

    #[test]
    fn revision_exhaustion_leaves_append_replace_and_truncation_state_unchanged() {
        let cases = [
            (TextDelta::append(" later"), "seed", 16),
            (TextDelta::replace("next"), "seed", 16),
            (TextDelta::append("123456"), "seed", 8),
            (TextDelta::replace("123456789"), "seed", 8),
        ];

        for (delta, initial, maximum) in cases {
            let mut stream = TextDeltaBuffer::new(initial, maximum).expect("stream");
            stream.revision = u64::MAX;
            let unchanged = stream.clone();

            assert_eq!(stream.apply(delta), Err(TextDeltaError::RevisionExhausted));
            assert_eq!(stream, unchanged);
        }
    }
}
