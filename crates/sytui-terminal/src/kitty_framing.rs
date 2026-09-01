//! Bounded Kitty graphics base64 framing.
//!
//! The framer consumes a checked [`KittyTransferPayload`] and produces one
//! serialized output frame.  Building the complete frame before writing keeps
//! unrelated terminal output from landing between image chunks.

use core::fmt;
use std::ops::Range;

use crate::{
    KittyAction, KittyCommand, KittyCommandError, KittyField, KittyTransferPayload, SessionError,
    TerminalIo, TerminalPlatform, TerminalSession, TransferLimits, WritePolicy, WriteReceipt,
};

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// A checked error from the Kitty base64 framing boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyFramingError {
    /// The transfer limits are invalid or cannot admit this payload.
    InvalidLimits { limits: TransferLimits },
    /// A payload with no bytes cannot produce a Kitty transfer.
    EmptyPayload,
    /// The payload exceeds the configured complete-transfer bound.
    PayloadTooLarge { bytes: usize, maximum: usize },
    /// A chunk limit below one base64 quartet cannot frame a transfer.
    ChunkLimitTooSmall { maximum: usize },
    /// A checked framing-size calculation overflowed.
    ArithmeticOverflow,
    /// The output backing allocation could not be reserved.
    AllocationFailed { bytes: usize },
    /// The typed Kitty command rejected its fields or envelope.
    Command(KittyCommandError),
    /// The terminal session rejected the complete serialized frame.
    Session(SessionError),
}

impl fmt::Display for KittyFramingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimits { limits } => write!(
                formatter,
                "Kitty transfer limits are invalid: chunk={}, payload={}",
                limits.max_chunk_bytes, limits.max_payload_bytes
            ),
            Self::EmptyPayload => formatter.write_str("Kitty transfer payload must not be empty"),
            Self::PayloadTooLarge { bytes, maximum } => {
                write!(formatter, "Kitty transfer payload is too large: {bytes} > {maximum}")
            }
            Self::ChunkLimitTooSmall { maximum } => write!(
                formatter,
                "Kitty transfer chunk limit cannot hold one base64 quartet: {maximum}"
            ),
            Self::ArithmeticOverflow => {
                formatter.write_str("Kitty transfer framing size overflowed")
            }
            Self::AllocationFailed { bytes } => {
                write!(formatter, "Kitty transfer allocation of {bytes} bytes failed")
            }
            Self::Command(error) => error.fmt(formatter),
            Self::Session(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for KittyFramingError {}

impl From<KittyCommandError> for KittyFramingError {
    fn from(error: KittyCommandError) -> Self {
        Self::Command(error)
    }
}

impl From<SessionError> for KittyFramingError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

/// A complete, serialized Kitty transfer.
///
/// The bytes contain all APC chunks for one image and are intended to be
/// passed to one session frame write.  There is no append or per-chunk write
/// operation, so another producer cannot interleave output between chunks.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyTransferFrame {
    bytes: Vec<u8>,
    chunks: Vec<Range<usize>>,
}

/// Reusable bounded framer for one transfer route's limits.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyTransferFramer {
    limits: TransferLimits,
}

impl KittyTransferFramer {
    /// Construct a framer. Limits are checked when a payload is framed.
    #[must_use]
    pub const fn new(limits: TransferLimits) -> Self {
        Self { limits }
    }

    /// Return the limits used by this framer.
    #[must_use]
    pub const fn limits(self) -> TransferLimits {
        self.limits
    }

    /// Frame one validated payload into a complete serialized transfer.
    ///
    /// # Errors
    ///
    /// Returns an error when the configured limits or bounded output contract
    /// is violated.
    pub fn frame(
        self,
        payload: &KittyTransferPayload,
    ) -> Result<KittyTransferFrame, KittyFramingError> {
        KittyTransferFrame::new(payload, self.limits)
    }

    /// Encode one validated payload into one serialized byte sequence.
    ///
    /// # Errors
    ///
    /// Returns an error when the configured limits or bounded output contract
    /// is violated.
    pub fn encode(self, payload: &KittyTransferPayload) -> Result<Vec<u8>, KittyFramingError> {
        self.frame(payload).map(KittyTransferFrame::into_bytes)
    }

    /// Write one validated payload as one serialized session frame.
    ///
    /// # Errors
    ///
    /// Returns an error when framing fails or the session rejects the write.
    pub fn write_to<IO, PLATFORM>(
        self,
        session: &mut TerminalSession<IO, PLATFORM>,
        payload: &KittyTransferPayload,
    ) -> Result<WriteReceipt, KittyFramingError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.frame(payload)?.write_to(session)
    }
}

/// Compatibility spelling for callers that name the base64 layer directly.
pub type KittyBase64Framer = KittyTransferFramer;

impl KittyTransferFrame {
    /// Build a complete serialized transfer from a validated payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the transfer limits, size arithmetic, command
    /// envelope, or output allocation is outside the bounded contract.
    pub fn new(
        payload: &KittyTransferPayload,
        limits: TransferLimits,
    ) -> Result<Self, KittyFramingError> {
        let chunks = chunk_ranges(payload.len(), limits)?;
        let first = command(payload.fields(), chunks.len() > 1)?;
        let continuation = command(Vec::new(), true)?;
        let final_command = command(Vec::new(), false)?;

        let mut capacity = 0usize;
        for (index, range) in chunks.iter().enumerate() {
            let command = if index == 0 {
                &first
            } else if index + 1 == chunks.len() {
                &final_command
            } else {
                &continuation
            };
            let encoded = base64_len(range.len())?;
            let bytes = command
                .encoded_len()
                .map_err(KittyFramingError::Command)?
                .checked_add(1)
                .and_then(|length| length.checked_add(encoded))
                .ok_or(KittyFramingError::ArithmeticOverflow)?;
            capacity = capacity.checked_add(bytes).ok_or(KittyFramingError::ArithmeticOverflow)?;
        }

        let mut output = Vec::new();
        output
            .try_reserve_exact(capacity)
            .map_err(|_| KittyFramingError::AllocationFailed { bytes: capacity })?;
        let mut serialized_chunks = Vec::new();
        serialized_chunks
            .try_reserve_exact(chunks.len())
            .map_err(|_| KittyFramingError::AllocationFailed { bytes: chunks.len() })?;
        for (index, range) in chunks.iter().enumerate() {
            let command = if index == 0 {
                &first
            } else if index + 1 == chunks.len() {
                &final_command
            } else {
                &continuation
            };
            let mut encoded = Vec::new();
            let encoded_len = base64_len(range.len())?;
            encoded
                .try_reserve_exact(encoded_len)
                .map_err(|_| KittyFramingError::AllocationFailed { bytes: encoded_len })?;
            encode_base64(&payload.bytes()[range.clone()], &mut encoded);

            let start = output.len();
            command
                .clone()
                .with_payload(&encoded)
                .map_err(KittyFramingError::Command)?
                .write_to(&mut output)
                .map_err(KittyFramingError::Command)?;
            serialized_chunks.push(start..output.len());
        }

        Ok(Self { bytes: output, chunks: serialized_chunks })
    }

    /// Return the complete APC byte sequence.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the complete APC byte sequence.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return each complete APC chunk without copying its bytes.
    #[must_use = "iterate the serialized Kitty chunks"]
    pub fn chunks(&self) -> impl Iterator<Item = &[u8]> {
        self.chunks.iter().map(|range| &self.bytes[range.clone()])
    }

    /// Return the number of APC chunks in this transfer.
    #[must_use]
    pub fn chunk_count(&self) -> usize {
        self.chunks.len()
    }

    /// Return the serialized transfer length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether the serialized transfer is empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Write the complete transfer as one session frame.
    ///
    /// # Errors
    ///
    /// Returns a framing or session error.  Session cleanup remains owned by
    /// [`TerminalSession`] when an interrupted write is rejected.
    pub fn write_to<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<WriteReceipt, KittyFramingError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        session
            .write_frame_with_policy(
                &self.bytes,
                WritePolicy::new(self.bytes.len(), self.bytes.len().max(1)),
            )
            .map_err(KittyFramingError::Session)
    }
}

/// Build all APC chunks for one validated payload.
///
/// # Errors
///
/// Returns an error when the transfer limits or bounded output contract is
/// violated.
pub fn frame_kitty_payload(
    payload: &KittyTransferPayload,
    limits: TransferLimits,
) -> Result<Vec<Vec<u8>>, KittyFramingError> {
    let frame = KittyTransferFrame::new(payload, limits)?;
    Ok(frame.chunks().map(ToOwned::to_owned).collect())
}

/// Encode all APC chunks into one serialized output frame.
///
/// # Errors
///
/// Returns an error when the transfer limits or bounded output contract is
/// violated.
pub fn encode_kitty_transfer(
    payload: &KittyTransferPayload,
    limits: TransferLimits,
) -> Result<Vec<u8>, KittyFramingError> {
    KittyTransferFrame::new(payload, limits).map(KittyTransferFrame::into_bytes)
}

/// Write all APC chunks as one serialized session frame.
///
/// # Errors
///
/// Returns an error when framing fails or the session rejects the write.
pub fn write_kitty_transfer<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    payload: &KittyTransferPayload,
    limits: TransferLimits,
) -> Result<WriteReceipt, KittyFramingError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    KittyTransferFrame::new(payload, limits)?.write_to(session)
}

fn command(mut fields: Vec<KittyField>, more: bool) -> Result<KittyCommand, KittyFramingError> {
    fields.push(KittyField::More(more));
    KittyCommand::new(KittyAction::Transmit).with_fields(fields).map_err(KittyFramingError::Command)
}

fn chunk_ranges(
    payload_len: usize,
    limits: TransferLimits,
) -> Result<Vec<Range<usize>>, KittyFramingError> {
    if !limits.is_valid() {
        return Err(KittyFramingError::InvalidLimits { limits });
    }
    if payload_len == 0 {
        return Err(KittyFramingError::EmptyPayload);
    }
    if payload_len > limits.max_payload_bytes {
        return Err(KittyFramingError::PayloadTooLarge {
            bytes: payload_len,
            maximum: limits.max_payload_bytes,
        });
    }

    let full_raw =
        (limits.max_chunk_bytes / 4).checked_mul(3).ok_or(KittyFramingError::ArithmeticOverflow)?;
    if full_raw == 0 {
        return Err(KittyFramingError::ChunkLimitTooSmall { maximum: limits.max_chunk_bytes });
    }

    let chunk_count = payload_len
        .checked_add(full_raw - 1)
        .map(|length| length / full_raw)
        .ok_or(KittyFramingError::ArithmeticOverflow)?;
    let mut ranges = Vec::new();
    ranges
        .try_reserve_exact(chunk_count)
        .map_err(|_| KittyFramingError::AllocationFailed { bytes: chunk_count })?;
    let mut offset = 0usize;
    while offset < payload_len {
        let remaining = payload_len - offset;
        let length = remaining.min(full_raw);
        ranges.push(offset..offset + length);
        offset += length;
    }
    Ok(ranges)
}

fn base64_len(bytes: usize) -> Result<usize, KittyFramingError> {
    bytes
        .checked_add(2)
        .and_then(|length| (length / 3).checked_mul(4))
        .ok_or(KittyFramingError::ArithmeticOverflow)
}

fn encode_base64(input: &[u8], output: &mut Vec<u8>) {
    for group in input.chunks(3) {
        let first = group[0];
        let second = group.get(1).copied();
        let third = group.get(2).copied();
        output.push(BASE64_ALPHABET[usize::from(first >> 2)]);
        output
            .push(BASE64_ALPHABET[usize::from(((first & 0x03) << 4) | (second.unwrap_or(0) >> 4))]);
        output.push(match second {
            Some(second) => {
                BASE64_ALPHABET[usize::from(((second & 0x0f) << 2) | (third.unwrap_or(0) >> 6))]
            }
            None => b'=',
        });
        output.push(match third {
            Some(third) => BASE64_ALPHABET[usize::from(third & 0x3f)],
            None => b'=',
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};

    fn limits(max_chunk_bytes: usize) -> TransferLimits {
        TransferLimits::new(max_chunk_bytes, crate::MAX_TRANSFER_PAYLOAD_BYTES)
    }

    #[test]
    fn one_chunk_is_final_and_carries_metadata() {
        let payload = KittyTransferPayload::png(b"foo").unwrap_or_else(|_| panic!("valid PNG"));
        let frame =
            KittyTransferFrame::new(&payload, limits(8)).unwrap_or_else(|_| panic!("frame"));

        assert_eq!(
            frame.chunks().collect::<Vec<_>>(),
            [b"\x1b_Ga=t,f=100,t=d,m=0;Zm9v\x1b\\".as_slice()]
        );
    }

    #[test]
    fn continuation_chunks_are_aligned_and_omit_metadata() {
        let payload = KittyTransferPayload::png(b"foob").unwrap_or_else(|_| panic!("valid PNG"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));

        assert_eq!(
            frame.chunks().collect::<Vec<_>>(),
            [
                b"\x1b_Ga=t,f=100,t=d,m=1;Zm9v\x1b\\".as_slice(),
                b"\x1b_Ga=t,m=0;Yg==\x1b\\".as_slice(),
            ]
        );
    }

    #[test]
    fn invalid_chunk_limit_is_rejected_before_output_allocation() {
        let payload = KittyTransferPayload::png(b"foo").unwrap_or_else(|_| panic!("valid PNG"));
        assert_eq!(
            KittyTransferFrame::new(&payload, limits(3)),
            Err(KittyFramingError::ChunkLimitTooSmall { maximum: 3 })
        );
    }

    #[test]
    fn interrupted_serialized_transfer_is_cleaned_before_later_output() {
        let payload = KittyTransferPayload::png(b"foob").unwrap_or_else(|_| panic!("valid PNG"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(10, crate::TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform)
            .unwrap_or_else(|_| panic!("headless session"));

        assert!(frame.write_to(&mut session).is_err());
        assert!(session.io().output().ends_with(b"\x1b\\"));
        session.write_frame(b"later").unwrap_or_else(|_| panic!("cleanup permits output"));
        assert!(session.io().output().ends_with(b"later"));
    }
}
