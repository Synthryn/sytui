//! Bounded Kitty graphics base64 framing.
//!
//! The framer consumes a checked [`KittyTransferPayload`] and produces one
//! serialized output frame.  Building the complete frame before writing keeps
//! unrelated terminal output from landing between image chunks.

use core::fmt;
use std::ops::Range;

use crate::{
    KittyAction, KittyCommand, KittyCommandError, KittyField, KittyFormat, KittyQueryId,
    KittyQuiet, KittyTempFile, KittyTransferPayload, KittyTransmission, SessionError, TerminalIo,
    TerminalPlatform, TerminalSession, TransferLimits, WritePolicy, WriteReceipt,
};

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Maximum encoded payload bytes in one Kitty graphics APC chunk.
pub const MAX_KITTY_BASE64_CHUNK_BYTES: usize = 4_096;

/// A checked error from the Kitty base64 framing boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KittyFramingError {
    /// The transfer limits are invalid or cannot admit this payload.
    InvalidLimits {
        /// The rejected limits.
        limits: TransferLimits,
    },
    /// A payload with no bytes cannot produce a Kitty transfer.
    EmptyPayload,
    /// The payload exceeds the configured complete-transfer bound.
    PayloadTooLarge {
        /// Payload size.
        bytes: usize,
        /// Transfer bound.
        maximum: usize,
    },
    /// A chunk limit below one base64 quartet cannot frame a transfer.
    ChunkLimitTooSmall {
        /// The rejected chunk limit.
        maximum: usize,
    },
    /// A checked framing-size calculation overflowed.
    ArithmeticOverflow,
    /// The output backing allocation could not be reserved.
    AllocationFailed {
        /// Bytes that could not be reserved.
        bytes: usize,
    },
    /// A temporary file does not hold exactly the declared RGBA pixels.
    TempFileSizeMismatch {
        /// Bytes the declaration requires.
        expected: usize,
        /// Bytes the file holds.
        actual: usize,
    },
    /// The typed Kitty command rejected its fields or envelope.
    Command(KittyCommandError),
    /// The terminal session rejected the complete serialized frame.
    Session(SessionError),
}

impl fmt::Display for KittyFramingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimits { limits } => write!(
                f,
                "Kitty transfer limits are invalid: chunk={}, payload={}",
                limits.max_chunk_bytes, limits.max_payload_bytes
            ),
            Self::EmptyPayload => f.write_str("Kitty transfer payload must not be empty"),
            Self::PayloadTooLarge { bytes, maximum } => {
                write!(f, "Kitty transfer payload is too large: {bytes} > {maximum}")
            }
            Self::ChunkLimitTooSmall { maximum } => {
                write!(f, "Kitty transfer chunk limit cannot hold one base64 quartet: {maximum}")
            }
            Self::ArithmeticOverflow => f.write_str("Kitty transfer framing size overflowed"),
            Self::AllocationFailed { bytes } => {
                write!(f, "Kitty transfer allocation of {bytes} bytes failed")
            }
            Self::TempFileSizeMismatch { expected, actual } => {
                write!(f, "Kitty temporary file holds {actual} bytes, expected {expected}")
            }
            Self::Command(error) => error.fmt(f),
            Self::Session(error) => error.fmt(f),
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
    quiet: Option<KittyQuiet>,
}

impl KittyTransferFramer {
    /// Construct a framer. Limits are checked when a payload is framed.
    #[must_use]
    pub const fn new(limits: TransferLimits) -> Self {
        Self { limits, quiet: None }
    }

    /// Return the limits used by this framer.
    #[must_use]
    pub const fn limits(self) -> TransferLimits {
        self.limits
    }

    /// Retain a reply-suppression field on continuation commands.
    #[must_use]
    pub const fn with_quiet(mut self, quiet: KittyQuiet) -> Self {
        self.quiet = Some(quiet);
        self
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
        KittyTransferFrame::new_with_quiet(
            payload,
            self.limits,
            self.quiet,
            KittyAction::Transmit,
            Vec::new(),
        )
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
        Self::new_with_quiet(payload, limits, None, KittyAction::Transmit, Vec::new())
    }

    /// Build a transfer that replaces the rectangle of image `image_id`'s root frame whose
    /// top-left pixel is `(x, y)` and whose size is the payload's, overwriting what was there.
    /// The terminal answers neither success nor failure: an edit is only sent after the terminal
    /// proved it takes them, and a placement of an image it lost fails on its own.
    ///
    /// # Errors
    ///
    /// Returns an error when the transfer limits, size arithmetic, command
    /// envelope, or output allocation is outside the bounded contract.
    pub fn frame_edit(
        payload: &KittyTransferPayload,
        limits: TransferLimits,
        image_id: KittyQueryId,
        (x, y): (u32, u32),
    ) -> Result<Self, KittyFramingError> {
        let fields = vec![
            KittyField::ImageId(image_id),
            KittyField::SourceX(u64::from(x)),
            KittyField::SourceY(u64::from(y)),
            KittyField::Rows(1),
            KittyField::OffsetX(1),
        ];
        Self::new_with_quiet(
            payload,
            limits,
            Some(KittyQuiet::SuppressFailure),
            KittyAction::EditFrame,
            fields,
        )
    }

    /// Return a copy of this transfer with an explicit Kitty image id.
    ///
    /// The transfer framer intentionally leaves image identity allocation to
    /// the terminal-side residency ledger. Patching the first command keeps
    /// payload framing and image-id ownership separate without retransmitting
    /// or rebuilding the encoded payload.
    ///
    /// # Errors
    ///
    /// Returns a framing error when the first chunk does not contain the
    /// required continuation marker or the bounded copy cannot be allocated.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn with_image_id(&self, image_id: KittyQueryId) -> Result<Self, KittyFramingError> {
        if self.is_empty() || image_id.get() == 0 {
            return Err(KittyFramingError::Command(KittyCommandError::InvalidId));
        }
        let chunks = self.chunks().collect::<Vec<_>>();
        let first = chunks.first().copied().ok_or(KittyFramingError::EmptyPayload)?;
        let marker = b",m=";
        let marker_at = first
            .windows(marker.len())
            .position(|window| window == marker)
            .ok_or(KittyFramingError::Command(KittyCommandError::InvalidId))?;
        let insertion = format!(",i={}", image_id.get());
        let capacity = self
            .bytes
            .len()
            .checked_add(insertion.len())
            .ok_or(KittyFramingError::ArithmeticOverflow)?;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(capacity)
            .map_err(|_| KittyFramingError::AllocationFailed { bytes: capacity })?;
        bytes.extend_from_slice(&first[..marker_at]);
        bytes.extend_from_slice(insertion.as_bytes());
        bytes.extend_from_slice(&first[marker_at..]);
        for chunk in chunks.iter().skip(1) {
            bytes.extend_from_slice(chunk);
        }
        let mut ranges = Vec::with_capacity(chunks.len());
        let mut start = 0_usize;
        for (index, chunk) in chunks.iter().enumerate() {
            let length = chunk.len().saturating_add(usize::from(index == 0) * insertion.len());
            let end = start.checked_add(length).ok_or(KittyFramingError::ArithmeticOverflow)?;
            ranges.push(start..end);
            start = end;
        }
        Ok(Self { bytes, chunks: ranges })
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn new_with_quiet(
        payload: &KittyTransferPayload,
        limits: TransferLimits,
        quiet: Option<KittyQuiet>,
        action: KittyAction,
        extra: Vec<KittyField>,
    ) -> Result<Self, KittyFramingError> {
        let chunks = chunk_ranges(payload.len(), limits)?;
        let mut first_fields = payload.fields();
        first_fields.extend(extra);
        if let Some(quiet) = quiet {
            first_fields.push(KittyField::Quiet(quiet));
        }
        let first = command(action, first_fields, chunks.len() > 1)?;

        let mut capacity = 0usize;
        for (index, range) in chunks.iter().enumerate() {
            let encoded = base64_len(range.len())?;
            let bytes = if index == 0 {
                first
                    .encoded_len()
                    .map_err(KittyFramingError::Command)?
                    .checked_add(1)
                    .and_then(|length| length.checked_add(encoded))
                    .ok_or(KittyFramingError::ArithmeticOverflow)?
            } else {
                continuation_len(quiet)
                    .checked_add(encoded)
                    .ok_or(KittyFramingError::ArithmeticOverflow)?
            };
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
            let mut encoded = Vec::new();
            let encoded_len = base64_len(range.len())?;
            encoded
                .try_reserve_exact(encoded_len)
                .map_err(|_| KittyFramingError::AllocationFailed { bytes: encoded_len })?;
            encode_base64(&payload.bytes()[range.clone()], &mut encoded);

            let start = output.len();
            if index == 0 {
                first
                    .clone()
                    .with_payload(&encoded)
                    .map_err(KittyFramingError::Command)?
                    .write_to(&mut output)
                    .map_err(KittyFramingError::Command)?;
            } else {
                write_continuation(&mut output, quiet, index + 1 != chunks.len(), &encoded);
            }
            serialized_chunks.push(start..output.len());
        }

        Ok(Self { bytes: output, chunks: serialized_chunks })
    }

    /// Build a `t=t` transfer that names a filled temporary RGBA file.
    ///
    /// The single command carries only the base64 file path, so the pixels
    /// never pass through the terminal byte stream.
    ///
    /// # Errors
    ///
    /// Returns an error when the file does not hold exactly `width * height`
    /// RGBA pixels or the command envelope rejects its fields.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn temp_file(
        object: &KittyTempFile,
        width: u32,
        height: u32,
    ) -> Result<Self, KittyFramingError> {
        let expected = usize::try_from(u64::from(width) * u64::from(height) * 4)
            .map_err(|_| KittyFramingError::ArithmeticOverflow)?;
        if width == 0 || height == 0 || object.len() != expected {
            return Err(KittyFramingError::TempFileSizeMismatch { expected, actual: object.len() });
        }
        let mut name = Vec::new();
        encode_base64(object.path_bytes(), &mut name);
        let fields = vec![
            KittyField::Format(KittyFormat::Rgba),
            KittyField::Transmission(KittyTransmission::TemporaryFile),
            KittyField::Width(u64::from(width)),
            KittyField::Height(u64::from(height)),
        ];
        // No `S` (size) key: the terminal reads the whole file, which is exactly
        // the image. Ghostty answers EINVAL to a file transfer that carries one.
        let mut bytes = Vec::new();
        command(KittyAction::Transmit, fields, false)?
            .with_payload(&name)
            .map_err(KittyFramingError::Command)?
            .write_to(&mut bytes)
            .map_err(KittyFramingError::Command)?;
        let chunks = std::iter::once(0..bytes.len()).collect();
        Ok(Self { bytes, chunks })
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
        let mut completed_non_final = false;
        let chunk_ranges = &self.chunks;
        let result = session
            .write_frame_with_progress(
                &self.bytes,
                WritePolicy::new(self.bytes.len(), self.bytes.len().max(1)),
                |accepted| {
                    completed_non_final = chunk_ranges
                        .iter()
                        .take(chunk_ranges.len().saturating_sub(1))
                        .any(|range| range.end <= accepted);
                },
            )
            .map_err(KittyFramingError::Session);
        if result.is_err() && completed_non_final {
            session.fence_output();
        }
        result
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

fn command(
    action: KittyAction,
    mut fields: Vec<KittyField>,
    more: bool,
) -> Result<KittyCommand, KittyFramingError> {
    fields.push(KittyField::More(more));
    KittyCommand::new(action).with_fields(fields).map_err(KittyFramingError::Command)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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

    let encoded_limit = limits.max_chunk_bytes.min(MAX_KITTY_BASE64_CHUNK_BYTES);
    let full_raw =
        (encoded_limit / 4).checked_mul(3).ok_or(KittyFramingError::ArithmeticOverflow)?;
    if full_raw == 0 {
        return Err(KittyFramingError::ChunkLimitTooSmall { maximum: encoded_limit });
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

fn continuation_len(quiet: Option<KittyQuiet>) -> usize {
    3 + usize::from(quiet.is_some()) * 4 + 4 + 2
}

fn write_continuation(output: &mut Vec<u8>, quiet: Option<KittyQuiet>, more: bool, encoded: &[u8]) {
    output.extend_from_slice(crate::KITTY_APC_PREFIX);
    if let Some(quiet) = quiet {
        output.extend_from_slice(b"q=");
        output.push(b'0' + quiet.wire());
        output.push(b',');
    }
    output.extend_from_slice(b"m=");
    output.push(if more { b'1' } else { b'0' });
    output.push(b';');
    output.extend_from_slice(encoded);
    output.extend_from_slice(crate::KITTY_APC_TERMINATOR);
}

fn base64_len(bytes: usize) -> Result<usize, KittyFramingError> {
    bytes
        .checked_add(2)
        .and_then(|length| (length / 3).checked_mul(4))
        .ok_or(KittyFramingError::ArithmeticOverflow)
}

pub(crate) fn encode_base64(input: &[u8], output: &mut Vec<u8>) {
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
        let payload =
            KittyTransferPayload::rgb(1, 1, b"foo").unwrap_or_else(|_| panic!("valid RGB"));
        let frame =
            KittyTransferFrame::new(&payload, limits(8)).unwrap_or_else(|_| panic!("frame"));

        assert_eq!(
            frame.chunks().collect::<Vec<_>>(),
            [b"\x1b_Ga=t,f=24,t=d,s=1,v=1,m=0;Zm9v\x1b\\".as_slice()]
        );
    }

    #[test]
    fn continuation_chunks_are_aligned_and_omit_metadata() {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"foob").unwrap_or_else(|_| panic!("valid RGBA"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));

        assert_eq!(
            frame.chunks().collect::<Vec<_>>(),
            [
                b"\x1b_Ga=t,f=32,t=d,s=1,v=1,m=1;Zm9v\x1b\\".as_slice(),
                b"\x1b_Gm=0;Yg==\x1b\\".as_slice(),
            ]
        );
    }

    #[test]
    fn invalid_chunk_limit_is_rejected_before_output_allocation() {
        let payload =
            KittyTransferPayload::rgb(1, 1, b"foo").unwrap_or_else(|_| panic!("valid RGB"));
        assert_eq!(
            KittyTransferFrame::new(&payload, limits(3)),
            Err(KittyFramingError::ChunkLimitTooSmall { maximum: 3 })
        );
    }

    #[test]
    fn generic_limits_cannot_exceed_the_kitty_chunk_cap() {
        let payload = KittyTransferPayload::rgba(1_000, 1, vec![0; 4_000])
            .unwrap_or_else(|_| panic!("valid RGBA"));
        for max_chunk_bytes in
            [crate::MAX_TRANSFER_CHUNK_BYTES, MAX_KITTY_BASE64_CHUNK_BYTES, 8_192]
        {
            let frame = KittyTransferFrame::new(
                &payload,
                TransferLimits::new(max_chunk_bytes, crate::MAX_TRANSFER_PAYLOAD_BYTES),
            )
            .unwrap_or_else(|_| panic!("frame"));
            let chunks = frame.chunks().collect::<Vec<_>>();
            assert_eq!(chunks.len(), 2);
            let semicolon = chunks[0]
                .iter()
                .position(|byte| *byte == b';')
                .unwrap_or_else(|| panic!("payload separator"));
            let first_payload = chunks[0][semicolon + 1..]
                .strip_suffix(b"\x1b\\")
                .unwrap_or_else(|| panic!("chunk terminator"));
            assert_eq!(first_payload.len(), MAX_KITTY_BASE64_CHUNK_BYTES);
        }
    }

    #[test]
    fn continuation_can_retain_quiet_without_repeating_action() {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"foob").unwrap_or_else(|_| panic!("valid RGBA"));
        let frame = KittyTransferFramer::new(limits(4))
            .with_quiet(KittyQuiet::SuppressSuccess)
            .frame(&payload)
            .unwrap_or_else(|_| panic!("frame"));
        assert_eq!(frame.chunks().nth(1), Some(b"\x1b_Gq=1,m=0;Yg==\x1b\\".as_slice()));
    }

    #[test]
    fn interrupted_serialized_transfer_is_cleaned_before_later_output() {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"foob").unwrap_or_else(|_| panic!("valid RGBA"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(10, crate::TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform)
            .unwrap_or_else(|_| panic!("headless session"));

        frame.write_to(&mut session).unwrap_err();
        assert!(session.io().output().ends_with(b"\x1b\\"));
        session.write_frame(b"later").unwrap_or_else(|_| panic!("cleanup permits output"));
        assert!(session.io().output().ends_with(b"later"));
    }

    #[test]
    fn failure_at_non_final_boundary_fences_the_session() {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"foob").unwrap_or_else(|_| panic!("valid RGBA"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));
        let first_chunk_len = frame.chunks().next().map_or(0, <[u8]>::len);
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(first_chunk_len, crate::TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform)
            .unwrap_or_else(|_| panic!("headless session"));

        frame.write_to(&mut session).unwrap_err();
        assert_eq!(session.write_frame(b"later"), Err(SessionError::OutputFenced));
    }

    #[test]
    fn output_fence_clears_only_after_lifecycle_cleanup() {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"foob").unwrap_or_else(|_| panic!("valid RGBA"));
        let frame =
            KittyTransferFrame::new(&payload, limits(4)).unwrap_or_else(|_| panic!("frame"));
        let first_chunk_len = frame.chunks().next().map_or(0, <[u8]>::len);
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(first_chunk_len, crate::TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform)
            .unwrap_or_else(|_| panic!("headless session"));

        frame.write_to(&mut session).unwrap_err();
        assert!(session.output_is_fenced());
        session
            .clear_output_fence_after_cleanup()
            .unwrap_or_else(|_| panic!("cleanup clears fence"));
        assert!(!session.output_is_fenced());
        session.write_frame(b"later").unwrap_or_else(|_| panic!("post-recovery frame"));
    }

    #[test]
    fn temp_file_frame_names_the_file_and_keeps_pixels_out_of_band() {
        let object = KittyTempFile::create(&[7; 8]).expect("object");
        let frame = KittyTransferFrame::temp_file(&object, 2, 1).expect("frame");
        let mut name = Vec::new();
        encode_base64(object.path_bytes(), &mut name);
        let mut expected = b"\x1b_Ga=t,f=32,t=t,s=2,v=1,m=0;".to_vec();
        expected.extend_from_slice(&name);
        expected.extend_from_slice(b"\x1b\\");
        assert_eq!(frame.as_bytes(), expected.as_slice());
        assert_eq!(frame.chunk_count(), 1);
        let identified = frame.with_image_id(KittyQueryId::new(9).expect("id")).expect("image id");
        assert!(identified.as_bytes().starts_with(b"\x1b_Ga=t,f=32,t=t,s=2,v=1,i=9,m=0;"));
    }

    #[test]
    fn temp_file_frame_rejects_a_file_that_is_not_the_declared_pixels() {
        let object = KittyTempFile::create(&[0; 7]).expect("object");
        assert_eq!(
            KittyTransferFrame::temp_file(&object, 2, 1).err(),
            Some(KittyFramingError::TempFileSizeMismatch { expected: 8, actual: 7 })
        );
        KittyTransferFrame::temp_file(&object, 0, 1).unwrap_err();
    }
}
