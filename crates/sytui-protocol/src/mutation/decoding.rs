use alloc::vec::Vec;

use super::decode_value::{read_property_value, read_style_parameter_value};

use super::model::U64_BYTES;
use super::model::{
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_ATTACH_PROGRAMS,
    MUTATION_TAG_CALLBACK_TOKEN, MUTATION_TAG_COMMIT, MUTATION_TAG_CREATE_ROOT,
    MUTATION_TAG_CREATE_TEXT, MUTATION_TAG_CREATE_VIEW, MUTATION_TAG_DELETE,
    MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_INSERT_TEXT,
    MUTATION_TAG_REGISTER_PROGRAMS, MUTATION_TAG_REMOVE, MUTATION_TAG_REMOVE_PROPERTY,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_REMOVE_THEME_SCOPE, MUTATION_TAG_RETIRE_PROGRAMS,
    MUTATION_TAG_SET_CUSTOM_PAINT, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_STYLE_AUTHORING, MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
    MUTATION_TAG_SET_STYLE_CLASSES, MUTATION_TAG_SET_STYLE_PARAMETER, MUTATION_TAG_SET_TEXT,
    MUTATION_TAG_SET_THEME_SCOPE, Mutation, MutationBatch,
};
use super::validation::{
    require_custom_paint_revision, require_style_authoring_revision,
    require_style_classes_revision, require_style_parameter_revision,
    require_style_program_revision, usize_from_u32, validate_operations,
};
use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, HostHandle, Limits,
    MAX_RECORDS, NodeGeneration, NodeId, ProtocolError, ProtocolRevision, Revision, SessionId,
    StyleParameterId, TransactionId,
};

impl MutationBatch {
    /// Decode a bounded batch without allocating for an untrusted text length.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds the limits.
    pub fn decode(bytes: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_with_limits(bytes, Limits::default())
    }

    /// Decode a bounded batch using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `bytes` is malformed, incompatible, or exceeds `limits`.
    pub fn decode_with_limits(bytes: &[u8], limits: Limits) -> Result<Self, ProtocolError> {
        Self::scan_with_limits(bytes, limits)?.decode()
    }

    /// Validate the complete borrowed frame before reserving owned storage.
    ///
    /// # Errors
    /// Refuses malformed, incompatible, or over-limit frames without decoding them.
    pub fn scan_with_limits(
        bytes: &[u8],
        limits: Limits,
    ) -> Result<ScannedMutationBatch<'_>, ProtocolError> {
        let (revision, count) = scan_mutation_header(bytes, &limits)?;
        let mut scan_cursor = MUTATION_HEADER_BYTES;
        let mut text_bytes = 0_usize;
        let mut media_bytes = 0_usize;
        let mut commit_index = None;
        let mut transaction = None;
        let mut rich_queue_bytes = 0_usize;
        let mut rich_wire_bytes = 0_usize;
        for index in 0..count {
            let tag = scan_operation(bytes, &mut scan_cursor, &limits, revision)?;
            text_bytes =
                text_bytes.checked_add(tag.text_bytes).ok_or(CodecError::LengthOverflow)?;
            media_bytes =
                media_bytes.checked_add(tag.media_bytes).ok_or(CodecError::LengthOverflow)?;
            rich_queue_bytes = rich_queue_bytes
                .checked_add(tag.rich_queue_bytes)
                .ok_or(CodecError::LengthOverflow)?;
            rich_wire_bytes = rich_wire_bytes
                .checked_add(tag.rich_wire_bytes)
                .ok_or(CodecError::LengthOverflow)?;
            if tag.transaction.is_some() {
                if commit_index.is_some() {
                    return Err(CodecError::MultipleCommits { index }.into());
                }
                commit_index = Some(index);
                transaction = tag.transaction;
            }
            if text_bytes > usize_from_u32(limits.max_text_bytes())? {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::TextBytes,
                    actual: u64::try_from(text_bytes).unwrap_or(u64::MAX),
                    maximum: u64::from(limits.max_text_bytes()),
                }
                .into());
            }
            if media_bytes > usize_from_u32(limits.max_media_batch_bytes())? {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::MediaBytes,
                    actual: u64::try_from(media_bytes).unwrap_or(u64::MAX),
                    maximum: u64::from(limits.max_media_batch_bytes()),
                }
                .into());
            }
        }
        if scan_cursor != bytes.len() {
            return Err(CodecError::TrailingBytes {
                offset: scan_cursor,
                remaining: bytes.len() - scan_cursor,
            }
            .into());
        }
        match commit_index {
            None => return Err(CodecError::CommitMissing.into()),
            Some(index) if index + 1 != count => {
                return Err(CodecError::CommitNotLast { index }.into());
            }
            Some(_) => {}
        }
        let legacy_queue_bytes = count
            .checked_mul(core::mem::size_of::<Mutation>())
            .and_then(|size| size.checked_add(bytes.len().checked_sub(rich_wire_bytes)?))
            .ok_or(CodecError::LengthOverflow)?;
        Ok(ScannedMutationBatch {
            bytes,
            limits,
            revision,
            count,
            legacy_queue_bytes,
            rich_queue_bytes,
            transaction: transaction.ok_or(CodecError::CommitMissing)?,
        })
    }
}

fn scan_mutation_header(
    bytes: &[u8],
    limits: &Limits,
) -> Result<(ProtocolRevision, usize), ProtocolError> {
    limits.validate()?;
    if bytes.len() > usize_from_u32(limits.max_batch_bytes())? {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::BatchBytes,
            actual: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
            maximum: u64::from(limits.max_batch_bytes()),
        }
        .into());
    }
    if bytes.len() < MUTATION_HEADER_BYTES {
        return Err(CodecError::Truncated {
            offset: 0,
            needed: MUTATION_HEADER_BYTES,
            remaining: bytes.len(),
        }
        .into());
    }
    if bytes[..4] != MUTATION_MAGIC {
        return Err(CodecError::InvalidMagic.into());
    }
    let mut cursor = MUTATION_MAGIC.len();
    let revision = Revision::new(read_u16(bytes, &mut cursor)?, read_u16(bytes, &mut cursor)?);
    CURRENT_PROTOCOL_REVISION.require_compatible(revision)?;
    let count = usize::from(read_u16(bytes, &mut cursor)?);
    limits.validate_batch(bytes.len(), count, 1, 0, 0)?;
    if count > usize_from_u32(MAX_RECORDS)? {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::Records,
            actual: u64::try_from(count).unwrap_or(u64::MAX),
            maximum: u64::from(MAX_RECORDS),
        }
        .into());
    }
    if count == 0 {
        return Err(CodecError::EmptyBatch.into());
    }
    let minimum_records = count
        .checked_mul(1)
        .and_then(|value| MUTATION_HEADER_BYTES.checked_add(value))
        .ok_or(CodecError::LengthOverflow)?;
    if bytes.len() < minimum_records {
        return Err(CodecError::Truncated {
            offset: cursor,
            needed: minimum_records - cursor,
            remaining: bytes.len() - cursor,
        }
        .into());
    }
    Ok((revision, count))
}

/// A completely validated frame borrowing the exact bytes used for admission.
#[derive(Debug)]
pub struct ScannedMutationBatch<'a> {
    bytes: &'a [u8],
    limits: Limits,
    revision: ProtocolRevision,
    count: usize,
    legacy_queue_bytes: usize,
    rich_queue_bytes: usize,
    transaction: TransactionId,
}

impl ScannedMutationBatch<'_> {
    /// Typed rich and original-source backing, separate from the legacy wire proxy.
    #[must_use]
    pub const fn rich_queue_bytes(&self) -> usize {
        self.rich_queue_bytes
    }
    #[must_use]
    pub const fn transaction(&self) -> TransactionId {
        self.transaction
    }
    /// Existing conservative operation-storage plus encoded-payload charge.
    #[must_use]
    pub const fn legacy_queue_bytes(&self) -> usize {
        self.legacy_queue_bytes
    }

    /// Construct owned mutations only after the caller has admitted their charge.
    ///
    /// # Errors
    /// Returns any value-level error encountered by the shared decoder.
    pub fn decode(self) -> Result<MutationBatch, ProtocolError> {
        let mut cursor = MUTATION_HEADER_BYTES;
        let mut operations = Vec::with_capacity(self.count);
        for _ in 0..self.count {
            operations.push(decode_operation(
                self.bytes,
                &mut cursor,
                self.limits.max_text_bytes(),
                self.limits.max_media_bytes(),
            )?);
        }
        validate_operations(self.revision, &operations)?;
        Ok(MutationBatch { revision: self.revision, operations })
    }
}

fn decode_operation(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    maximum_media_bytes: u32,
) -> Result<Mutation, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    match tag {
        MUTATION_TAG_CREATE_ROOT => {
            Ok(Mutation::CreateRoot { handle: read_handle(bytes, cursor)? })
        }
        MUTATION_TAG_CREATE_VIEW => Ok(Mutation::CreateView {
            handle: read_handle(bytes, cursor)?,
            parent: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_CREATE_TEXT => Ok(Mutation::CreateText {
            handle: read_handle(bytes, cursor)?,
            parent: read_handle(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_TEXT => Ok(Mutation::SetText {
            handle: read_handle(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_APPEND => Ok(Mutation::Append {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_CALLBACK_TOKEN => Ok(Mutation::CallbackToken {
            handle: read_handle(bytes, cursor)?,
            token: CallbackToken::new(read_u64(bytes, cursor)?)?,
        }),
        MUTATION_TAG_REMOVE => Ok(Mutation::Remove {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_DELETE => Ok(Mutation::Delete { handle: read_handle(bytes, cursor)? }),
        MUTATION_TAG_INSERT_BEFORE => Ok(Mutation::InsertBefore {
            parent: read_handle(bytes, cursor)?,
            child: read_handle(bytes, cursor)?,
            before: read_handle(bytes, cursor)?,
        }),
        MUTATION_TAG_SET_PROPERTY => Ok(Mutation::SetProperty {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
            value: read_property_value(bytes, cursor, maximum_text_bytes, maximum_media_bytes)?,
        }),
        MUTATION_TAG_REMOVE_PROPERTY => Ok(Mutation::RemoveProperty {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_STYLE => Ok(Mutation::SetStyle {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
            value: read_property_value(bytes, cursor, maximum_text_bytes, maximum_media_bytes)?,
        }),
        MUTATION_TAG_REMOVE_STYLE => Ok(Mutation::RemoveStyle {
            handle: read_handle(bytes, cursor)?,
            name: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_INSERT_TEXT => Ok(Mutation::InsertText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            text: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_DELETE_TEXT => Ok(Mutation::DeleteText {
            handle: read_handle(bytes, cursor)?,
            offset: read_u32(bytes, cursor)?,
            length: read_u32(bytes, cursor)?,
        }),
        MUTATION_TAG_SET_STYLE_PARAMETER => Ok(Mutation::SetStyleParameter {
            parameter: read_style_parameter_id(bytes, cursor)?,
            value: read_style_parameter_value(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_STYLE_CLASSES => Ok(Mutation::SetStyleClasses {
            handle: read_handle(bytes, cursor)?,
            source: read_text(bytes, cursor, maximum_text_bytes)?,
        }),
        MUTATION_TAG_SET_STYLE_AUTHORING => Ok(Mutation::SetStyleAuthoring {
            handle: read_handle(bytes, cursor)?,
            source: super::authoring::decode(bytes, cursor, tag)?,
        }),
        MUTATION_TAG_SET_STYLE_AUTHORING_THEME => {
            super::authoring::decode_theme(bytes, cursor, tag)
        }
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            let handle = read_handle(bytes, cursor)?;
            let value = match take(bytes, cursor, 1)?[0] {
                0 => None,
                1 => Some(crate::custom_paint::decode_value(bytes, cursor, maximum_text_bytes)?),
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            Ok(Mutation::SetCustomPaint { handle, value })
        }
        MUTATION_TAG_REGISTER_PROGRAMS
        | MUTATION_TAG_ATTACH_PROGRAMS
        | MUTATION_TAG_RETIRE_PROGRAMS
        | MUTATION_TAG_SET_THEME_SCOPE
        | MUTATION_TAG_REMOVE_THEME_SCOPE => {
            super::programs::decode(bytes, cursor, maximum_text_bytes, tag)
        }
        MUTATION_TAG_COMMIT => {
            Ok(Mutation::Commit { transaction: TransactionId::new(read_u64(bytes, cursor)?)? })
        }
        _ => Err(CodecError::UnknownOperation { tag }.into()),
    }
}

pub(super) struct ScannedOperation {
    text_bytes: usize,
    media_bytes: usize,
    rich_queue_bytes: usize,
    rich_wire_bytes: usize,
    transaction: Option<TransactionId>,
}

fn is_program_tag(tag: u8) -> bool {
    matches!(
        tag,
        MUTATION_TAG_REGISTER_PROGRAMS
            | MUTATION_TAG_ATTACH_PROGRAMS
            | MUTATION_TAG_RETIRE_PROGRAMS
            | MUTATION_TAG_SET_THEME_SCOPE
            | MUTATION_TAG_REMOVE_THEME_SCOPE
    )
}

/// Validate one encoded operation without creating any owned values.
///
/// The decoder runs this pass before reserving the operation vector. Besides
/// making malformed frames fail atomically, it keeps attacker-controlled
/// length prefixes away from `Vec` and `String` allocation.
#[expect(
    clippy::too_many_lines,
    reason = "The scanner mirrors the closed mutation operation grammar before allocation."
)]
pub(super) fn scan_operation(
    bytes: &[u8],
    cursor: &mut usize,
    limits: &Limits,
    revision: ProtocolRevision,
) -> Result<ScannedOperation, ProtocolError> {
    let maximum_text_bytes = limits.max_text_bytes();
    let tag = take(bytes, cursor, 1)?[0];
    if tag == MUTATION_TAG_SET_STYLE_PARAMETER {
        require_style_parameter_revision(revision)?;
    }
    if tag == MUTATION_TAG_SET_STYLE_CLASSES {
        require_style_classes_revision(revision)?;
    }
    if tag == MUTATION_TAG_SET_CUSTOM_PAINT {
        require_custom_paint_revision(revision)?;
    }
    if matches!(tag, MUTATION_TAG_SET_STYLE_AUTHORING | MUTATION_TAG_SET_STYLE_AUTHORING_THEME) {
        require_style_authoring_revision(revision)?;
    }
    if is_program_tag(tag) {
        require_style_program_revision(revision)?;
    }
    let mut transaction = None;
    let mut rich_queue_bytes = 0;
    let mut rich_wire_bytes = 0;
    let mut media_bytes = 0;
    let text_bytes = match tag {
        MUTATION_TAG_CREATE_ROOT => {
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_CREATE_VIEW => {
            scan_handle(bytes, cursor)?;
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_APPEND | MUTATION_TAG_REMOVE => {
            let parent = read_handle(bytes, cursor)?;
            let child = read_handle(bytes, cursor)?;
            if parent == child {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_CREATE_TEXT => {
            scan_handle(bytes, cursor)?;
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_SET_TEXT => {
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_CALLBACK_TOKEN => {
            scan_handle(bytes, cursor)?;
            CallbackToken::new(read_u64(bytes, cursor)?)?;
            0
        }
        MUTATION_TAG_DELETE => {
            scan_handle(bytes, cursor)?;
            0
        }
        MUTATION_TAG_INSERT_BEFORE => {
            let parent = read_handle(bytes, cursor)?;
            let child = read_handle(bytes, cursor)?;
            let before = read_handle(bytes, cursor)?;
            if parent == child || parent == before || child == before {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_SET_PROPERTY | MUTATION_TAG_SET_STYLE => {
            scan_handle(bytes, cursor)?;
            let name_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if name_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            let (value_bytes, value_media_bytes, rich_bytes, wire_bytes) =
                scan_property_value(bytes, cursor, limits, tag, revision)?;
            media_bytes = value_media_bytes;
            rich_queue_bytes = rich_bytes;
            rich_wire_bytes = wire_bytes;
            name_bytes.checked_add(value_bytes).ok_or(CodecError::LengthOverflow)?
        }
        MUTATION_TAG_REMOVE_PROPERTY | MUTATION_TAG_REMOVE_STYLE => {
            scan_handle(bytes, cursor)?;
            let name_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if name_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            name_bytes
        }
        MUTATION_TAG_INSERT_TEXT => {
            scan_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            let text_bytes = scan_text(bytes, cursor, maximum_text_bytes)?;
            if text_bytes == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            text_bytes
        }
        MUTATION_TAG_DELETE_TEXT => {
            scan_handle(bytes, cursor)?;
            read_u32(bytes, cursor)?;
            if read_u32(bytes, cursor)? == 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_SET_STYLE_PARAMETER => {
            let parameter = read_style_parameter_id(bytes, cursor)?;
            parameter.validate()?;
            scan_style_parameter_value(bytes, cursor, maximum_text_bytes, revision)?
        }
        MUTATION_TAG_SET_STYLE_CLASSES => {
            scan_handle(bytes, cursor)?;
            scan_text(bytes, cursor, maximum_text_bytes)?
        }
        MUTATION_TAG_SET_STYLE_AUTHORING => {
            scan_handle(bytes, cursor)?;
            (rich_queue_bytes, rich_wire_bytes) =
                super::authoring::scan(bytes, cursor, crate::StyleAuthoringKind::Node, tag)?;
            0
        }
        MUTATION_TAG_SET_STYLE_AUTHORING_THEME => {
            SessionId::new(read_u64(bytes, cursor)?)?;
            let flags = take(bytes, cursor, 1)?[0];
            if flags > 3 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            (rich_queue_bytes, rich_wire_bytes) =
                super::authoring::scan(bytes, cursor, crate::StyleAuthoringKind::Theme, tag)?;
            if rich_wire_bytes == 0 && flags != 0 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        MUTATION_TAG_SET_CUSTOM_PAINT => {
            scan_handle(bytes, cursor)?;
            match take(bytes, cursor, 1)?[0] {
                0 => 0,
                1 => crate::custom_paint::scan_value(bytes, cursor, maximum_text_bytes)?,
                tag => return Err(CodecError::InvalidOperation { tag }.into()),
            }
        }
        MUTATION_TAG_REGISTER_PROGRAMS
        | MUTATION_TAG_ATTACH_PROGRAMS
        | MUTATION_TAG_RETIRE_PROGRAMS
        | MUTATION_TAG_SET_THEME_SCOPE
        | MUTATION_TAG_REMOVE_THEME_SCOPE => {
            super::programs::scan(bytes, cursor, maximum_text_bytes, tag)?
        }
        MUTATION_TAG_COMMIT => {
            transaction = Some(TransactionId::new(read_u64(bytes, cursor)?)?);
            0
        }
        _ => return Err(CodecError::UnknownOperation { tag }.into()),
    };
    Ok(ScannedOperation { text_bytes, media_bytes, rich_queue_bytes, rich_wire_bytes, transaction })
}

fn scan_handle(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    read_handle(bytes, cursor).map(|_| ())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn scan_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<usize, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
    let text_bytes = take(bytes, cursor, length)?;
    core::str::from_utf8(text_bytes).map_err(|_| crate::ValueError::InvalidUtf8)?;
    Ok(length)
}

fn scan_nonempty_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
    kind: crate::ValueKind,
) -> Result<usize, ProtocolError> {
    let length = scan_text(bytes, cursor, maximum)?;
    if length == 0 {
        return Err(crate::ValueError::Empty { kind }.into());
    }
    Ok(length)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn scan_property_value(
    bytes: &[u8],
    cursor: &mut usize,
    limits: &Limits,
    tag: u8,
    revision: ProtocolRevision,
) -> Result<(usize, usize, usize, usize), ProtocolError> {
    let start = *cursor;
    let kind = take(bytes, cursor, 1)?[0];
    match kind {
        0 => match take(bytes, cursor, 1)?[0] {
            0 | 1 => Ok((0, 0, 0, 0)),
            _ => Err(CodecError::InvalidOperation { tag }.into()),
        },
        1 => {
            read_i64(bytes, cursor)?;
            Ok((0, 0, 0, 0))
        }
        2 => Ok((scan_text(bytes, cursor, limits.max_text_bytes())?, 0, 0, 0)),
        3 => {
            let length = read_u32(bytes, cursor)?;
            if length > limits.max_media_bytes() {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::Bytes,
                    actual: u64::from(length),
                    maximum: u64::from(limits.max_media_bytes()),
                }
                .into());
            }
            let length = usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?;
            take(bytes, cursor, length)?;
            Ok((0, length, 0, 0))
        }
        4 | 5 => {
            if tag != MUTATION_TAG_SET_STYLE {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            super::validation::require_rich_style_revision(revision)?;
            let rich_bytes = if kind == 4 {
                super::paint_value::scan_gradient(bytes, cursor)?
            } else {
                super::paint_value::read_shadow(bytes, cursor)?;
                0
            };
            Ok((0, 0, rich_bytes, *cursor - start))
        }
        _ => Err(CodecError::InvalidOperation { tag }.into()),
    }
}

pub(super) fn scan_style_parameter_value(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    revision: ProtocolRevision,
) -> Result<usize, ProtocolError> {
    let tag = take(bytes, cursor, 1)?[0];
    let text_limit = maximum_text_bytes.min(crate::MAX_STYLE_PARAMETER_VALUE_BYTES);
    let text_bytes = match tag {
        crate::STYLE_PARAMETER_VALUE_TAG_BOOL => {
            let value = take(bytes, cursor, 1)?[0];
            if value > 1 {
                return Err(CodecError::InvalidOperation { tag }.into());
            }
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_INTEGER => {
            read_i64(bytes, cursor)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_FIXED_POINT => {
            read_i64(bytes, cursor)?;
            take(bytes, cursor, 1)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_FRACTION => {
            read_i64(bytes, cursor)?;
            let denominator = read_u64(bytes, cursor)?;
            if denominator == 0 {
                return Err(crate::ValueError::Zero {
                    kind: crate::ValueKind::StyleParameterDenominator,
                }
                .into());
            }
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_LENGTH => {
            let kind = take(bytes, cursor, 1)?[0];
            let length = match kind {
                crate::STYLE_PARAMETER_LENGTH_TAG_AUTO => crate::StyleParameterLength::Auto,
                crate::STYLE_PARAMETER_LENGTH_TAG_FIXED => {
                    crate::StyleParameterLength::Fixed(read_u32(bytes, cursor)?)
                }
                crate::STYLE_PARAMETER_LENGTH_TAG_PERCENT => {
                    crate::StyleParameterLength::Percent(read_u32(bytes, cursor)?)
                }
                crate::STYLE_PARAMETER_LENGTH_TAG_FLEX => crate::StyleParameterLength::Flex {
                    grow: read_u32(bytes, cursor)?,
                    shrink: read_u32(bytes, cursor)?,
                },
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            };
            crate::StyleParameterValue::Length(length).validate()?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_COLOR => {
            take(bytes, cursor, 4)?;
            0
        }
        crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR => {
            let kind = take(bytes, cursor, 1)?[0];
            match kind {
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT => 0,
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16
                | crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256 => {
                    super::validation::require_rich_style_revision(revision)?;
                    let index = take(bytes, cursor, 1)?[0];
                    let color = if kind == crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16 {
                        crate::StyleParameterSemanticColor::Ansi16(index)
                    } else {
                        crate::StyleParameterSemanticColor::Ansi256(index)
                    };
                    crate::StyleParameterValue::SemanticColor(color).validate()?;
                    0
                }
                crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN => scan_nonempty_text(
                    bytes,
                    cursor,
                    text_limit,
                    crate::ValueKind::StyleParameterToken,
                )?,
                _ => return Err(CodecError::InvalidOperation { tag }.into()),
            }
        }
        crate::STYLE_PARAMETER_VALUE_TAG_TEXT => scan_text(bytes, cursor, text_limit)?,
        crate::STYLE_PARAMETER_VALUE_TAG_ENUM => {
            scan_nonempty_text(bytes, cursor, text_limit, crate::ValueKind::Text)?
        }
        crate::STYLE_PARAMETER_VALUE_TAG_BYTES => {
            let length = read_u32(bytes, cursor)?;
            if length > crate::MAX_STYLE_PARAMETER_VALUE_BYTES {
                return Err(crate::LimitError::Exceeded {
                    kind: crate::LimitKind::StyleParameter,
                    actual: u64::from(length),
                    maximum: u64::from(crate::MAX_STYLE_PARAMETER_VALUE_BYTES),
                }
                .into());
            }
            let length = usize_from_u32(length)?;
            take(bytes, cursor, length)?;
            length
        }
        _ => return Err(CodecError::InvalidOperation { tag }.into()),
    };
    Ok(text_bytes)
}

fn read_style_parameter_id(
    bytes: &[u8],
    cursor: &mut usize,
) -> Result<StyleParameterId, ProtocolError> {
    StyleParameterId::new(
        read_u64(bytes, cursor)?,
        read_u64(bytes, cursor)?,
        read_u32(bytes, cursor)?,
        read_u32(bytes, cursor)?,
    )
}

pub(super) fn read_handle(bytes: &[u8], cursor: &mut usize) -> Result<HostHandle, ProtocolError> {
    let session = SessionId::new(read_u64(bytes, cursor)?)?;
    let node = NodeId::new(read_u64(bytes, cursor)?)?;
    let generation = NodeGeneration::new(read_u64(bytes, cursor)?)?;
    Ok(HostHandle::new(session, node, generation))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn read_text(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: u32,
) -> Result<BoundedText, ProtocolError> {
    let length = read_u32(bytes, cursor)?;
    if length > maximum {
        return Err(crate::LimitError::Exceeded {
            kind: crate::LimitKind::TextBytes,
            actual: u64::from(length),
            maximum: u64::from(maximum),
        }
        .into());
    }
    let text_bytes =
        take(bytes, cursor, usize::try_from(length).map_err(|_| CodecError::LengthOverflow)?)?;
    BoundedText::try_from_bytes(text_bytes, maximum)
}

pub(super) fn read_u16(bytes: &[u8], cursor: &mut usize) -> Result<u16, ProtocolError> {
    let value = take(bytes, cursor, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

pub(super) fn read_u32(bytes: &[u8], cursor: &mut usize) -> Result<u32, ProtocolError> {
    let value = take(bytes, cursor, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

pub(super) fn read_u64(bytes: &[u8], cursor: &mut usize) -> Result<u64, ProtocolError> {
    let value = take(bytes, cursor, U64_BYTES)?;
    Ok(u64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

pub(super) fn read_i64(bytes: &[u8], cursor: &mut usize) -> Result<i64, ProtocolError> {
    let value = take(bytes, cursor, U64_BYTES)?;
    Ok(i64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

pub(super) fn take<'a>(
    bytes: &'a [u8],
    cursor: &mut usize,
    count: usize,
) -> Result<&'a [u8], ProtocolError> {
    let remaining = bytes.len().saturating_sub(*cursor);
    if remaining < count {
        return Err(CodecError::Truncated { offset: *cursor, needed: count, remaining }.into());
    }
    let start = *cursor;
    *cursor += count;
    Ok(&bytes[start..*cursor])
}
