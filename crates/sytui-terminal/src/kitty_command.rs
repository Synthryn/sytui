//! Bounded Kitty graphics protocol (KGP) command values.
//!
//! This module owns only the control envelope. Payload bytes supplied to the
//! encoder are already wire-safe (for example, base64 encoded by a transfer
//! layer); chunking and rendering policy live above it.

use core::fmt;
use std::collections::BTreeSet;

use crate::{
    GraphicsCompression, GraphicsEncoding, GraphicsPayloadDeclaration, GraphicsPayloadError,
    KittyQueryId,
};

/// The APC introducer used by the Kitty graphics protocol.
pub const KITTY_APC_PREFIX: &[u8] = b"\x1b_G";
/// The string terminator required by an APC command.
pub const KITTY_APC_TERMINATOR: &[u8] = b"\x1b\\";
/// Maximum number of control fields in one command.
pub const MAX_KITTY_COMMAND_FIELDS: usize = 32;
/// Maximum encoded size of one `key=value` field.
pub const MAX_KITTY_FIELD_BYTES: usize = 64;
/// Maximum bytes in the control portion, including the `a=<action>` field.
pub const MAX_KITTY_CONTROL_BYTES: usize = 1_024;
/// Compatibility spelling for the control-data bound.
pub const MAX_KITTY_CONTROL_DATA_BYTES: usize = MAX_KITTY_CONTROL_BYTES;
/// Maximum payload bytes accepted by one unchunked command.
pub const MAX_KITTY_PAYLOAD_BYTES: usize = 1_048_576;
/// Maximum bytes in a complete APC envelope.
pub const MAX_KITTY_ENVELOPE_BYTES: usize = 1_048_576;
/// Compatibility spelling for the complete-command bound.
pub const MAX_KITTY_COMMAND_BYTES: usize = MAX_KITTY_ENVELOPE_BYTES;
/// Compatibility spelling for the APC envelope bound.
pub const MAX_KITTY_APC_BYTES: usize = MAX_KITTY_ENVELOPE_BYTES;
/// Compatibility spelling for the field value bound.
pub const MAX_KITTY_FIELD_VALUE_BYTES: usize = MAX_KITTY_FIELD_BYTES;

/// A KGP action.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyAction {
    /// Transmit image data without creating a placement.
    #[default]
    Transmit,
    /// Transmit image data and create a placement.
    TransmitAndDisplay,
    /// Query whether the terminal can load the supplied image data.
    Query,
    /// Display a previously transmitted image.
    Put,
    /// Delete images or placements.
    Delete,
    /// Transmit an animation frame.
    TransmitFrame,
    /// Change animation state.
    Animate,
    /// Compose animation frames.
    Compose,
}

impl KittyAction {
    /// Return the protocol action byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Transmit => b't',
            Self::TransmitAndDisplay => b'T',
            Self::Query => b'q',
            Self::Put => b'p',
            Self::Delete => b'd',
            Self::TransmitFrame => b'f',
            Self::Animate => b'a',
            Self::Compose => b'c',
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_byte(self) -> u8 {
        self.wire()
    }

    /// Return the protocol action as a one-character string.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Transmit => "t",
            Self::TransmitAndDisplay => "T",
            Self::Query => "q",
            Self::Put => "p",
            Self::Delete => "d",
            Self::TransmitFrame => "f",
            Self::Animate => "a",
            Self::Compose => "c",
        }
    }
}

/// Reply suppression level carried by the KGP `q` field.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyQuiet {
    /// Do not suppress replies.
    #[default]
    None,
    /// Suppress successful replies but retain failures.
    SuppressSuccess,
    /// Suppress both successful and failure replies for q=2.
    SuppressFailure,
}

/// Reply verbosity policy for a Kitty command.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyReplyPolicy {
    /// Keep both successful and failed replies.
    #[default]
    Normal,
    /// Suppress successful replies while retaining terminal errors.
    Query,
    /// Suppress successful and terminal error replies.
    Quiet,
}

impl KittyReplyPolicy {
    /// Return the KGP quiet value represented by this policy.
    #[must_use]
    pub const fn quiet(self) -> KittyQuiet {
        match self {
            Self::Normal => KittyQuiet::None,
            Self::Query => KittyQuiet::SuppressSuccess,
            Self::Quiet => KittyQuiet::SuppressFailure,
        }
    }

    /// Return whether terminal errors remain visible under this policy.
    #[must_use]
    pub const fn preserves_errors(self) -> bool {
        !matches!(self, Self::Quiet)
    }
}

impl KittyQuiet {
    /// Compatibility spelling for the normal reply mode.
    pub const NORMAL: Self = Self::None;
    /// Suppress successful replies while retaining terminal errors.
    pub const QUERY: Self = Self::SuppressSuccess;
    /// Suppress successful and failure replies.
    pub const QUIET: Self = Self::SuppressFailure;
    /// Compatibility spelling for suppressing successful replies.
    pub const SUCCESS: Self = Self::SuppressSuccess;
    /// Compatibility spelling for fully silent replies.
    pub const FAILURE: Self = Self::SuppressFailure;
    /// Clear spelling for the fully silent q=2 mode.
    pub const SILENT: Self = Self::SuppressFailure;

    /// Convert a wire quiet value to its canonical suppression mode.
    #[must_use]
    pub const fn from_wire(value: u8) -> Option<Self> {
        match value {
            0 => Some(Self::None),
            1 => Some(Self::SuppressSuccess),
            2 => Some(Self::SuppressFailure),
            _ => None,
        }
    }

    /// Return whether successful replies are suppressed.
    #[must_use]
    pub const fn suppresses_success(self) -> bool {
        matches!(self, Self::SuppressSuccess | Self::SuppressFailure)
    }

    /// Return whether failure replies are suppressed.
    #[must_use]
    pub const fn suppresses_failures(self) -> bool {
        matches!(self, Self::SuppressFailure)
    }

    /// Return the protocol integer.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::None => 0,
            Self::SuppressSuccess => 1,
            Self::SuppressFailure => 2,
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        self.wire()
    }
}

/// Image format values accepted by KGP.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyFormat {
    /// 24-bit RGB pixels.
    Rgb,
    /// 32-bit RGBA pixels.
    Rgba,
    /// PNG data.
    Png,
}

impl KittyFormat {
    /// Compatibility spelling for raw RGB.
    pub const RAW_RGB: Self = Self::Rgb;
    /// Compatibility spelling for raw RGBA.
    pub const RAW_RGBA: Self = Self::Rgba;

    /// Return the protocol format integer.
    #[must_use]
    pub const fn wire(self) -> u32 {
        match self {
            Self::Rgb => 24,
            Self::Rgba => 32,
            Self::Png => 100,
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_u32(self) -> u32 {
        self.wire()
    }
}

impl TryFrom<GraphicsEncoding> for KittyFormat {
    type Error = KittyCommandError;

    fn try_from(encoding: GraphicsEncoding) -> Result<Self, Self::Error> {
        match encoding {
            GraphicsEncoding::RawRgb => Ok(Self::Rgb),
            GraphicsEncoding::RawRgba => Ok(Self::Rgba),
            GraphicsEncoding::Png => Ok(Self::Png),
            other => Err(KittyCommandError::UnsupportedEncoding { encoding: other }),
        }
    }
}

/// KGP transmission media. The command encoder does not create or manage
/// files or shared-memory resources; it only emits their typed selector.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyTransmission {
    /// Data is carried in the APC payload.
    Direct,
    /// Data is read from a regular file.
    File,
    /// Data is read from and then removed from a temporary file.
    TemporaryFile,
    /// Data is read from a shared-memory object.
    SharedMemory,
}

impl KittyTransmission {
    /// Compatibility spelling for the direct medium.
    pub const DIRECT: Self = Self::Direct;

    /// Return the protocol selector byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Direct => b'd',
            Self::File => b'f',
            Self::TemporaryFile => b't',
            Self::SharedMemory => b's',
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_byte(self) -> u8 {
        self.wire()
    }
}

/// Cursor movement policy for a placement command.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyCursorMovement {
    /// Move the cursor after a placement (the protocol default).
    #[default]
    Move,
    /// Leave the cursor where it is.
    Stay,
}

impl KittyCursorMovement {
    /// Return the protocol integer.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Move => 0,
            Self::Stay => 1,
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        self.wire()
    }
}

/// Selector used by a KGP delete command.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyDeleteTarget {
    /// Delete visible placements.
    All,
    /// Delete placements for an image id.
    Image,
    /// Delete placements for an image number.
    ImageNumber,
    /// Delete placements at the cursor.
    Cursor,
    /// Delete placements at a specified cell.
    Cell,
    /// Delete placements at a cell and z-index.
    CellAtZ,
    /// Delete placements in an image-id range.
    ImageRange,
    /// Delete placements in a column.
    Column,
    /// Delete placements in a row.
    Row,
    /// Delete placements at a z-index.
    ZIndex,
    /// Delete image data as well as placements.
    FreeAll,
    /// Delete image data for an image id.
    FreeImage,
    /// Delete image data for an image number.
    FreeImageNumber,
    /// Delete image data at the cursor.
    FreeCursor,
    /// Delete image data at a cell.
    FreeCell,
    /// Delete image data at a cell and z-index.
    FreeCellAtZ,
    /// Delete image data in an image-id range.
    FreeImageRange,
    /// Delete image data in a column.
    FreeColumn,
    /// Delete image data in a row.
    FreeRow,
    /// Delete image data at a z-index.
    FreeZIndex,
    /// Delete animation frames.
    Frames,
    /// Delete animation frames and their image data.
    FreeFrames,
}

impl KittyDeleteTarget {
    /// Return the protocol selector byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::All => b'a',
            Self::Image => b'i',
            Self::ImageNumber => b'n',
            Self::Cursor => b'c',
            Self::Cell => b'p',
            Self::CellAtZ => b'q',
            Self::ImageRange => b'r',
            Self::Column => b'x',
            Self::Row => b'y',
            Self::ZIndex => b'z',
            Self::FreeAll => b'A',
            Self::FreeImage => b'I',
            Self::FreeImageNumber => b'N',
            Self::FreeCursor => b'C',
            Self::FreeCell => b'P',
            Self::FreeCellAtZ => b'Q',
            Self::FreeImageRange => b'R',
            Self::FreeColumn => b'X',
            Self::FreeRow => b'Y',
            Self::FreeZIndex => b'Z',
            Self::Frames => b'f',
            Self::FreeFrames => b'F',
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_byte(self) -> u8 {
        self.wire()
    }
}

/// KGP control field. Numeric values use wider Rust integers so the encoder
/// can reject values outside the protocol's 32-bit range before formatting.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyField {
    /// Reply suppression.
    Quiet(KittyQuiet),
    /// Image data format.
    Format(KittyFormat),
    /// Transmission medium.
    Transmission(KittyTransmission),
    /// Indicates that more payload chunks follow this command.
    More(bool),
    /// Payload compression.  Kitty currently defines zlib (`o=z`).
    Compression(GraphicsCompression),
    /// Image width in pixels.
    Width(u64),
    /// Image height in pixels.
    Height(u64),
    /// File payload size.
    DataSize(u64),
    /// File payload offset.
    DataOffset(u64),
    /// Image id.
    ImageId(KittyQueryId),
    /// Image number.
    ImageNumber(KittyQueryId),
    /// Placement id.
    PlacementId(KittyQueryId),
    /// Usage-hint bitmask.
    UsageHint(u64),
    /// Source rectangle left edge.
    SourceX(u64),
    /// Source rectangle top edge.
    SourceY(u64),
    /// Source rectangle width.
    SourceWidth(u64),
    /// Source rectangle height.
    SourceHeight(u64),
    /// Pixel x-offset within the first cell.
    OffsetX(u64),
    /// Pixel y-offset within the first cell.
    OffsetY(u64),
    /// Destination column count.
    Columns(u64),
    /// Destination row count.
    Rows(u64),
    /// Cursor movement policy.
    CursorMovement(KittyCursorMovement),
    /// Unicode-placeholder placement flag.
    VirtualPlacement(bool),
    /// Signed z-index.
    ZIndex(i64),
    /// Parent image id for a relative placement.
    ParentImageId(KittyQueryId),
    /// Parent placement id for a relative placement.
    ParentPlacementId(KittyQueryId),
    /// Signed horizontal relative-placement offset.
    HorizontalOffset(i64),
    /// Signed vertical relative-placement offset.
    VerticalOffset(i64),
    /// Delete selector.
    Delete(KittyDeleteTarget),
    /// A protocol field represented by its checked wire key and bytes.
    ///
    /// This escape hatch remains constrained to known KGP keys and printable
    /// ASCII values; typed variants should be preferred by callers.
    Custom { key: u8, value: Vec<u8> },
}

impl KittyField {
    /// Build a checked-id image field.
    #[must_use]
    pub const fn image_id(id: KittyQueryId) -> Self {
        Self::ImageId(id)
    }

    /// Build a checked-id image-number field.
    #[must_use]
    pub const fn image_number(id: KittyQueryId) -> Self {
        Self::ImageNumber(id)
    }

    /// Build a checked-id placement field.
    #[must_use]
    pub const fn placement_id(id: KittyQueryId) -> Self {
        Self::PlacementId(id)
    }

    /// Build a format field.
    #[must_use]
    pub const fn format(format: KittyFormat) -> Self {
        Self::Format(format)
    }

    /// Build a transmission-medium field.
    #[must_use]
    pub const fn transmission(transmission: KittyTransmission) -> Self {
        Self::Transmission(transmission)
    }

    /// Build a width field.
    #[must_use]
    pub fn width(value: impl Into<u64>) -> Self {
        Self::Width(value.into())
    }

    /// Build a height field.
    #[must_use]
    pub fn height(value: impl Into<u64>) -> Self {
        Self::Height(value.into())
    }

    /// Build a source-x field.
    #[must_use]
    pub fn source_x(value: impl Into<u64>) -> Self {
        Self::SourceX(value.into())
    }

    /// Build a source-y field.
    #[must_use]
    pub fn source_y(value: impl Into<u64>) -> Self {
        Self::SourceY(value.into())
    }

    /// Build a source-width field.
    #[must_use]
    pub fn source_width(value: impl Into<u64>) -> Self {
        Self::SourceWidth(value.into())
    }

    /// Build a source-height field.
    #[must_use]
    pub fn source_height(value: impl Into<u64>) -> Self {
        Self::SourceHeight(value.into())
    }

    /// Build a destination-column field.
    #[must_use]
    pub fn columns(value: impl Into<u64>) -> Self {
        Self::Columns(value.into())
    }

    /// Build a destination-row field.
    #[must_use]
    pub fn rows(value: impl Into<u64>) -> Self {
        Self::Rows(value.into())
    }

    /// Build a custom field that will be validated at command encoding time.
    #[must_use]
    pub fn custom(key: u8, value: impl Into<Vec<u8>>) -> Self {
        Self::Custom { key, value: value.into() }
    }

    /// Return the one-byte protocol key.
    #[must_use]
    pub const fn key(&self) -> u8 {
        match self {
            Self::Quiet(_) => b'q',
            Self::Format(_) => b'f',
            Self::Transmission(_) => b't',
            Self::Compression(_) => b'o',
            Self::More(_) => b'm',
            Self::Width(_) => b's',
            Self::Height(_) => b'v',
            Self::DataSize(_) => b'S',
            Self::DataOffset(_) => b'O',
            Self::ImageId(_) => b'i',
            Self::ImageNumber(_) => b'I',
            Self::PlacementId(_) => b'p',
            Self::UsageHint(_) => b'N',
            Self::SourceX(_) => b'x',
            Self::SourceY(_) => b'y',
            Self::SourceWidth(_) => b'w',
            Self::SourceHeight(_) => b'h',
            Self::OffsetX(_) => b'X',
            Self::OffsetY(_) => b'Y',
            Self::Columns(_) => b'c',
            Self::Rows(_) => b'r',
            Self::CursorMovement(_) => b'C',
            Self::VirtualPlacement(_) => b'U',
            Self::ZIndex(_) => b'z',
            Self::ParentImageId(_) => b'P',
            Self::ParentPlacementId(_) => b'Q',
            Self::HorizontalOffset(_) => b'H',
            Self::VerticalOffset(_) => b'V',
            Self::Delete(_) => b'd',
            Self::Custom { key, .. } => *key,
        }
    }

    fn validate(&self) -> Result<(), KittyCommandError> {
        match self {
            Self::Width(value)
            | Self::Height(value)
            | Self::DataSize(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::Columns(value)
            | Self::Rows(value) => validate_positive(self.key(), *value),
            Self::DataOffset(value)
            | Self::SourceX(value)
            | Self::SourceY(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value) => validate_nonnegative(self.key(), *value),
            Self::UsageHint(value) => validate_u32(self.key(), *value),
            Self::ZIndex(value) | Self::HorizontalOffset(value) | Self::VerticalOffset(value) => {
                validate_i32(self.key(), *value)
            }
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id)
            | Self::ParentImageId(id)
            | Self::ParentPlacementId(id) => {
                if id.get() == 0 {
                    Err(KittyCommandError::InvalidId)
                } else {
                    Ok(())
                }
            }
            Self::Quiet(_)
            | Self::Format(_)
            | Self::Transmission(_)
            | Self::More(_)
            | Self::Compression(GraphicsCompression::Zlib)
            | Self::CursorMovement(_)
            | Self::VirtualPlacement(_)
            | Self::Delete(_) => Ok(()),
            Self::Compression(GraphicsCompression::None | GraphicsCompression::Unknown) => {
                Err(KittyCommandError::InvalidCompression)
            }
            Self::Custom { key, value } => validate_custom(*key, value),
        }
    }

    fn value_len(&self) -> Result<usize, KittyCommandError> {
        self.validate()?;
        let value_len = match self {
            Self::Quiet(quiet) => decimal_len(u64::from(quiet.wire())),
            Self::Format(format) => decimal_len(u64::from(format.wire())),
            Self::Transmission(_) | Self::Delete(_) => 1,
            Self::More(value) | Self::VirtualPlacement(value) => {
                decimal_len(u64::from(u8::from(*value)))
            }
            Self::Compression(compression) => match compression {
                GraphicsCompression::Zlib => 1,
                GraphicsCompression::None | GraphicsCompression::Unknown => 0,
            },
            Self::Width(value)
            | Self::Height(value)
            | Self::DataSize(value)
            | Self::DataOffset(value)
            | Self::UsageHint(value)
            | Self::SourceX(value)
            | Self::SourceY(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value)
            | Self::Columns(value)
            | Self::Rows(value) => decimal_len(*value),
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id)
            | Self::ParentImageId(id)
            | Self::ParentPlacementId(id) => decimal_len(u64::from(id.get())),
            Self::CursorMovement(movement) => decimal_len(u64::from(movement.wire())),
            Self::ZIndex(value) | Self::HorizontalOffset(value) | Self::VerticalOffset(value) => {
                value.to_string().len()
            }
            Self::Custom { value, .. } => value.len(),
        };
        let bytes = 2usize.checked_add(value_len).ok_or(KittyCommandError::FieldTooLarge {
            key: self.key(),
            bytes: usize::MAX,
            maximum: MAX_KITTY_FIELD_BYTES,
        })?;
        if bytes > MAX_KITTY_FIELD_BYTES {
            return Err(KittyCommandError::FieldTooLarge {
                key: self.key(),
                bytes,
                maximum: MAX_KITTY_FIELD_BYTES,
            });
        }
        Ok(bytes)
    }

    fn render(&self, output: &mut Vec<u8>) {
        output.push(self.key());
        output.push(b'=');
        match self {
            Self::Quiet(quiet) => append_u64(output, u64::from(quiet.wire())),
            Self::Format(format) => append_u64(output, u64::from(format.wire())),
            Self::Transmission(transmission) => output.push(transmission.wire()),
            Self::More(value) | Self::VirtualPlacement(value) => {
                output.push(if *value { b'1' } else { b'0' });
            }
            Self::Compression(GraphicsCompression::Zlib) => output.push(b'z'),
            Self::Compression(GraphicsCompression::None | GraphicsCompression::Unknown) => {}
            Self::Width(value)
            | Self::Height(value)
            | Self::DataSize(value)
            | Self::DataOffset(value)
            | Self::UsageHint(value)
            | Self::SourceX(value)
            | Self::SourceY(value)
            | Self::SourceWidth(value)
            | Self::SourceHeight(value)
            | Self::OffsetX(value)
            | Self::OffsetY(value)
            | Self::Columns(value)
            | Self::Rows(value) => append_u64(output, *value),
            Self::ImageId(id)
            | Self::ImageNumber(id)
            | Self::PlacementId(id)
            | Self::ParentImageId(id)
            | Self::ParentPlacementId(id) => append_u64(output, u64::from(id.get())),
            Self::CursorMovement(movement) => append_u64(output, u64::from(movement.wire())),
            Self::ZIndex(value) | Self::HorizontalOffset(value) | Self::VerticalOffset(value) => {
                output.extend_from_slice(value.to_string().as_bytes());
            }
            Self::Delete(target) => output.push(target.wire()),
            Self::Custom { value, .. } => output.extend_from_slice(value),
        }
    }

    const fn order(&self) -> u8 {
        match self.key() {
            b'q' => 0,
            b'f' => 1,
            b't' => 2,
            b'o' => 3,
            b's' => 4,
            b'v' => 5,
            b'S' => 6,
            b'O' => 7,
            b'i' => 8,
            b'I' => 9,
            b'p' => 10,
            b'N' => 11,
            b'x' => 12,
            b'y' => 13,
            b'w' => 14,
            b'h' => 15,
            b'X' => 16,
            b'Y' => 17,
            b'c' => 18,
            b'r' => 19,
            b'C' => 20,
            b'U' => 21,
            b'z' => 22,
            b'P' => 23,
            b'Q' => 24,
            b'H' => 25,
            b'V' => 26,
            b'd' => 27,
            b'm' => 28,
            _ => u8::MAX,
        }
    }
}

/// Checked KGP APC command.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct KittyCommand {
    /// Overall KGP action.
    pub action: KittyAction,
    /// Control fields, serialized in canonical protocol order.
    pub fields: Vec<KittyField>,
    /// Already encoded payload bytes. Chunking and compression are outside this
    /// type; an empty payload omits the control-data semicolon.
    pub payload: Vec<u8>,
}

impl KittyCommand {
    /// Construct an empty command for `action`.
    #[must_use]
    pub const fn new(action: KittyAction) -> Self {
        Self { action, fields: Vec::new(), payload: Vec::new() }
    }

    /// Construct a command from fields and an already encoded payload.
    ///
    /// # Errors
    ///
    /// Returns an error as soon as the field iterator exceeds the bound, when
    /// a field is invalid, or when the payload/envelope is oversized.
    pub fn from_parts(
        action: KittyAction,
        fields: impl IntoIterator<Item = KittyField>,
        payload: impl AsRef<[u8]>,
    ) -> Result<Self, KittyCommandError> {
        let fields = collect_fields(fields)?;
        let payload = payload.as_ref();
        validate_complete(action, &fields, payload)?;
        Ok(Self { action, fields, payload: payload.to_vec() })
    }

    /// Add one field. Duplicate or invalid fields are rejected by [`Self::encode`].
    #[must_use]
    pub fn with_field(mut self, field: KittyField) -> Self {
        self.fields.push(field);
        self
    }

    /// Add several fields without changing their caller order.
    ///
    /// The iterator is consumed only through the first item beyond the field
    /// cap. No unbounded collection is created.
    ///
    /// # Errors
    ///
    /// Returns an error when the iterator exceeds the field cap or yields an
    /// invalid field.
    pub fn with_fields(
        mut self,
        fields: impl IntoIterator<Item = KittyField>,
    ) -> Result<Self, KittyCommandError> {
        for field in fields {
            if self.fields.len() >= MAX_KITTY_COMMAND_FIELDS {
                return Err(KittyCommandError::TooManyFields {
                    fields: self.fields.len().saturating_add(1),
                    maximum: MAX_KITTY_COMMAND_FIELDS,
                });
            }
            validate_field(&field)?;
            self.fields.push(field);
        }
        Ok(self)
    }

    /// Set the already encoded payload.
    ///
    /// # Errors
    ///
    /// Returns an error before copying when the payload or resulting envelope
    /// exceeds its bound or contains a non-printable byte.
    pub fn with_payload(mut self, payload: impl AsRef<[u8]>) -> Result<Self, KittyCommandError> {
        let payload = payload.as_ref();
        validate_complete(self.action, &self.fields, payload)?;
        self.payload = payload.to_vec();
        Ok(self)
    }

    /// Add or replace the quiet field.
    #[must_use]
    pub fn with_quiet(mut self, quiet: KittyQuiet) -> Self {
        self.fields.retain(|field| field.key() != b'q');
        self.fields.push(KittyField::Quiet(quiet));
        self
    }

    /// Set the reply verbosity policy, replacing any existing `q` field.
    #[must_use]
    pub fn with_reply_policy(self, policy: KittyReplyPolicy) -> Self {
        self.with_quiet(policy.quiet())
    }

    /// Add or replace a zlib compression field.
    ///
    /// `None` removes compression. PNG callers should leave compression off;
    /// the payload policy rejects attempts to wrap an already-compressed PNG.
    ///
    /// # Errors
    ///
    /// Returns [`KittyCommandError::InvalidCompression`] for unknown modes.
    pub fn with_compression(
        mut self,
        compression: GraphicsCompression,
    ) -> Result<Self, KittyCommandError> {
        self.fields.retain(|field| field.key() != b'o');
        if matches!(compression, GraphicsCompression::Zlib) {
            self.fields.push(KittyField::Compression(compression));
        } else if matches!(compression, GraphicsCompression::Unknown) {
            return Err(KittyCommandError::InvalidCompression);
        }
        Ok(self)
    }

    /// Add an image id field.
    #[must_use]
    pub fn with_image_id(self, id: KittyQueryId) -> Self {
        self.with_field(KittyField::ImageId(id))
    }

    /// Add an image number field.
    #[must_use]
    pub fn with_image_number(self, id: KittyQueryId) -> Self {
        self.with_field(KittyField::ImageNumber(id))
    }

    /// Add a placement id field.
    #[must_use]
    pub fn with_placement_id(self, id: KittyQueryId) -> Self {
        self.with_field(KittyField::PlacementId(id))
    }

    /// Add a format field.
    #[must_use]
    pub fn with_format(self, format: KittyFormat) -> Self {
        self.with_field(KittyField::Format(format))
    }

    /// Add a transmission-medium field.
    #[must_use]
    pub fn with_transmission(self, transmission: KittyTransmission) -> Self {
        self.with_field(KittyField::Transmission(transmission))
    }

    /// Add the KGP continuation marker.
    #[must_use]
    pub fn with_more(self, more: bool) -> Self {
        self.with_field(KittyField::More(more))
    }

    /// Add a width field.
    #[must_use]
    pub fn with_width(self, value: impl Into<u64>) -> Self {
        self.with_field(KittyField::width(value))
    }

    /// Add a height field.
    #[must_use]
    pub fn with_height(self, value: impl Into<u64>) -> Self {
        self.with_field(KittyField::height(value))
    }

    /// Add format and raw-image dimensions from a checked graphics declaration.
    ///
    /// PNG dimensions remain terminal-owned and are intentionally not emitted;
    /// KGP reads them from the PNG bytes.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration is malformed, too large for a
    /// KGP integer, or uses a format outside KGP's direct formats.
    pub fn with_payload_declaration(
        mut self,
        declaration: GraphicsPayloadDeclaration,
    ) -> Result<Self, KittyCommandError> {
        declaration.validate().map_err(KittyCommandError::PayloadDeclaration)?;
        if declaration.payload_bytes > u64::from(u32::MAX) {
            return Err(KittyCommandError::IntegerOverflow {
                key: b'S',
                value: declaration.payload_bytes,
            });
        }
        let format = KittyFormat::try_from(declaration.encoding)?;
        self.fields.retain(|field| !matches!(field.key(), b'f' | b's' | b'v'));
        if matches!(format, KittyFormat::Rgb | KittyFormat::Rgba) {
            self = self.with_fields([
                KittyField::Format(format),
                KittyField::Width(u64::from(declaration.dimensions.width)),
                KittyField::Height(u64::from(declaration.dimensions.height)),
            ])?;
        } else {
            self = self.with_fields([KittyField::Format(format)])?;
        }
        self.with_compression(declaration.compression)
    }

    /// Compatibility spelling for [`Self::with_payload_declaration`].
    ///
    /// # Errors
    ///
    /// Returns the declaration validation error from
    /// [`Self::with_payload_declaration`].
    pub fn with_graphics_payload(
        self,
        declaration: GraphicsPayloadDeclaration,
        payload: impl AsRef<[u8]>,
    ) -> Result<Self, KittyCommandError> {
        self.with_payload_declaration(declaration)?.with_payload(payload)
    }

    /// Validate all fields and the complete envelope without allocating output bytes.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid, duplicate, oversized, or conflicting
    /// fields, invalid payload bytes, or an envelope beyond the hard bound.
    pub fn validate(&self) -> Result<(), KittyCommandError> {
        validate_complete(self.action, &self.fields, &self.payload)
    }

    /// Return the exact encoded envelope length after validation.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::validate`].
    pub fn encoded_len(&self) -> Result<usize, KittyCommandError> {
        self.validate()?;
        let mut control_bytes = 3usize;
        for field in &self.fields {
            control_bytes += 1 + field.value_len()?;
        }
        Ok(KITTY_APC_PREFIX.len()
            + control_bytes
            + usize::from(!self.payload.is_empty())
            + self.payload.len()
            + KITTY_APC_TERMINATOR.len())
    }

    /// Encode the complete APC envelope atomically.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::validate`].
    pub fn encode(&self) -> Result<Vec<u8>, KittyCommandError> {
        self.validate()?;
        let mut output = Vec::with_capacity(self.encoded_len()?);
        self.write_validated(&mut output);
        Ok(output)
    }

    /// Append the complete APC envelope atomically. Validation happens before
    /// the destination is touched.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::validate`].
    pub fn write_to(&self, destination: &mut Vec<u8>) -> Result<(), KittyCommandError> {
        self.validate()?;
        self.write_validated(destination);
        Ok(())
    }

    /// Compatibility spelling for [`Self::write_to`].
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::write_to`].
    pub fn append_to(&self, destination: &mut Vec<u8>) -> Result<(), KittyCommandError> {
        self.write_to(destination)
    }

    fn write_validated(&self, output: &mut Vec<u8>) {
        output.extend_from_slice(KITTY_APC_PREFIX);
        output.extend_from_slice(b"a=");
        output.push(self.action.wire());

        let mut ordered = self.fields.iter().collect::<Vec<_>>();
        ordered.sort_by_key(|field| field.order());
        for field in ordered {
            output.push(b',');
            field.render(output);
        }
        if !self.payload.is_empty() {
            output.push(b';');
            output.extend_from_slice(&self.payload);
        }
        output.extend_from_slice(KITTY_APC_TERMINATOR);
    }
}

/// Errors returned before a Kitty command writes any bytes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCommandError {
    /// More fields were supplied than the command bound permits.
    TooManyFields { fields: usize, maximum: usize },
    /// One field exceeded the encoded field bound.
    FieldTooLarge { key: u8, bytes: usize, maximum: usize },
    /// A control section exceeded its bound.
    ControlTooLarge { bytes: usize, maximum: usize },
    /// A complete APC envelope exceeded its bound.
    EnvelopeTooLarge { bytes: usize, maximum: usize },
    /// A payload exceeded its unchunked bound.
    PayloadTooLarge { bytes: usize, maximum: usize },
    /// A field key is not part of the supported KGP control set.
    InvalidField { key: u8 },
    /// A field key appeared more than once.
    DuplicateField { key: u8 },
    /// An integer that must fit the protocol's unsigned 32-bit range did not.
    IntegerOverflow { key: u8, value: u64 },
    /// A positive integer was zero.
    ZeroInteger { key: u8 },
    /// A signed integer did not fit the protocol's signed 32-bit range.
    SignedIntegerOverflow { key: u8, value: i64 },
    /// An image or placement id was zero.
    InvalidId,
    /// Both image id and image number were supplied.
    ConflictingIds,
    /// A payload byte was not printable ASCII.
    InvalidPayloadByte { index: usize, byte: u8 },
    /// A delete command cannot carry a payload.
    PayloadNotAllowed { action: KittyAction },
    /// The checked payload declaration requests compression outside this module.
    CompressionUnsupported,
    /// The declaration's encoding is not one of KGP's direct formats.
    UnsupportedEncoding { encoding: GraphicsEncoding },
    /// The requested compression mode cannot be represented by KGP.
    InvalidCompression,
    /// The shared graphics declaration was invalid.
    PayloadDeclaration(GraphicsPayloadError),
}

impl fmt::Display for KittyCommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooManyFields { fields, maximum } => {
                write!(formatter, "Kitty command has too many fields: {fields} > {maximum}")
            }
            Self::FieldTooLarge { key, bytes, maximum } => {
                write!(formatter, "Kitty field {key:?} is too large: {bytes} > {maximum}")
            }
            Self::ControlTooLarge { bytes, maximum } => {
                write!(formatter, "Kitty control data is too large: {bytes} > {maximum}")
            }
            Self::EnvelopeTooLarge { bytes, maximum } => {
                write!(formatter, "Kitty APC envelope is too large: {bytes} > {maximum}")
            }
            Self::PayloadTooLarge { bytes, maximum } => {
                write!(formatter, "Kitty payload is too large: {bytes} > {maximum}")
            }
            Self::InvalidField { key } => write!(formatter, "Kitty field {key:?} is invalid"),
            Self::DuplicateField { key } => write!(formatter, "Kitty field {key:?} is duplicated"),
            Self::IntegerOverflow { key, value } => {
                write!(formatter, "Kitty field {key:?} integer is too large: {value}")
            }
            Self::ZeroInteger { key } => {
                write!(formatter, "Kitty field {key:?} integer must be positive")
            }
            Self::SignedIntegerOverflow { key, value } => {
                write!(formatter, "Kitty field {key:?} signed integer is out of range: {value}")
            }
            Self::InvalidId => formatter.write_str("Kitty image or placement id is invalid"),
            Self::ConflictingIds => {
                formatter.write_str("Kitty command cannot contain both image id and image number")
            }
            Self::InvalidPayloadByte { index, byte } => {
                write!(formatter, "Kitty payload byte {index} is not printable ASCII: {byte}")
            }
            Self::PayloadNotAllowed { action } => {
                write!(formatter, "Kitty action {} does not accept a payload", action.as_str())
            }
            Self::CompressionUnsupported => {
                formatter.write_str("Kitty command compression is handled by the transfer layer")
            }
            Self::UnsupportedEncoding { encoding } => {
                write!(formatter, "graphics encoding {encoding:?} is not supported by KGP")
            }
            Self::InvalidCompression => {
                formatter.write_str("Kitty command compression mode is invalid")
            }
            Self::PayloadDeclaration(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for KittyCommandError {}

/// Compatibility aliases for callers that include the KGP domain in names.
pub type KittyGraphicsCommand = KittyCommand;
/// Alias for callers that name the builder explicitly.
pub type KittyCommandBuilder = KittyCommand;
/// Alias for callers that name the serializer explicitly.
pub type KittyGraphicsCommandEncoder = KittyCommand;
/// Alias for the action type.
pub type KittyCommandAction = KittyAction;
/// Alias for the field type.
pub type KittyCommandField = KittyField;
/// Alias for a positive KGP id. Query ids and image/placement ids share the
/// same protocol representation.
pub type KittyId = KittyQueryId;
/// Alias for a graphics id.
pub type KittyGraphicsId = KittyQueryId;
/// Alias for image ids.
pub type KittyImageId = KittyQueryId;
/// Alias for image numbers.
pub type KittyImageNumber = KittyQueryId;
/// Alias for placement ids.
pub type KittyPlacementId = KittyQueryId;
/// Alias for declarations shared with graphics capability admission.
pub type KittyPayloadDeclaration = GraphicsPayloadDeclaration;
/// Alias for a KGP payload declaration in graphics terminology.
pub type KittyGraphicsPayloadDeclaration = GraphicsPayloadDeclaration;
/// Alias for the quiet value type.
pub type KittyCommandQuiet = KittyQuiet;

/// Encode one checked KGP command into a complete APC envelope.
///
/// # Errors
///
/// Returns the command's validation error before any bytes are allocated for
/// the envelope.
pub fn encode_kitty_command(command: &KittyCommand) -> Result<Vec<u8>, KittyCommandError> {
    command.encode()
}

fn collect_fields(
    fields: impl IntoIterator<Item = KittyField>,
) -> Result<Vec<KittyField>, KittyCommandError> {
    let mut collected = Vec::new();
    for field in fields {
        if collected.len() >= MAX_KITTY_COMMAND_FIELDS {
            return Err(KittyCommandError::TooManyFields {
                fields: collected.len().saturating_add(1),
                maximum: MAX_KITTY_COMMAND_FIELDS,
            });
        }
        validate_field(&field)?;
        collected.push(field);
    }
    Ok(collected)
}

fn validate_field(field: &KittyField) -> Result<(), KittyCommandError> {
    let key = field.key();
    if key == b'a' || !is_known_key(key) {
        return Err(KittyCommandError::InvalidField { key });
    }
    field.value_len().map(|_| ())
}

fn control_bytes(fields: &[KittyField]) -> Result<usize, KittyCommandError> {
    if fields.len() > MAX_KITTY_COMMAND_FIELDS {
        return Err(KittyCommandError::TooManyFields {
            fields: fields.len(),
            maximum: MAX_KITTY_COMMAND_FIELDS,
        });
    }
    let mut keys = BTreeSet::new();
    let mut bytes = 3usize;
    for field in fields {
        validate_field(field)?;
        let key = field.key();
        if !keys.insert(key) {
            return Err(KittyCommandError::DuplicateField { key });
        }
        let field_bytes = field.value_len()?;
        bytes = bytes.checked_add(1).and_then(|length| length.checked_add(field_bytes)).ok_or(
            KittyCommandError::ControlTooLarge {
                bytes: usize::MAX,
                maximum: MAX_KITTY_CONTROL_BYTES,
            },
        )?;
    }
    if keys.contains(&b'i') && keys.contains(&b'I') {
        return Err(KittyCommandError::ConflictingIds);
    }
    if bytes > MAX_KITTY_CONTROL_BYTES {
        return Err(KittyCommandError::ControlTooLarge { bytes, maximum: MAX_KITTY_CONTROL_BYTES });
    }
    Ok(bytes)
}

fn validate_complete(
    action: KittyAction,
    fields: &[KittyField],
    payload: &[u8],
) -> Result<(), KittyCommandError> {
    let control_bytes = control_bytes(fields)?;
    let format = fields.iter().find_map(|field| match field {
        KittyField::Format(format) => Some(*format),
        _ => None,
    });
    if fields
        .iter()
        .any(|field| matches!(field, KittyField::Compression(GraphicsCompression::Zlib)))
        && matches!(format, Some(KittyFormat::Png))
    {
        return Err(KittyCommandError::InvalidCompression);
    }
    if payload.len() > MAX_KITTY_PAYLOAD_BYTES {
        return Err(KittyCommandError::PayloadTooLarge {
            bytes: payload.len(),
            maximum: MAX_KITTY_PAYLOAD_BYTES,
        });
    }
    if let Some((index, byte)) =
        payload.iter().copied().enumerate().find(|(_, byte)| !(0x20..=0x7e).contains(byte))
    {
        return Err(KittyCommandError::InvalidPayloadByte { index, byte });
    }
    if action == KittyAction::Delete && !payload.is_empty() {
        return Err(KittyCommandError::PayloadNotAllowed { action });
    }

    let payload_bytes = usize::from(!payload.is_empty()).checked_add(payload.len()).ok_or(
        KittyCommandError::EnvelopeTooLarge {
            bytes: usize::MAX,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        },
    )?;
    let envelope_bytes = KITTY_APC_PREFIX
        .len()
        .checked_add(control_bytes)
        .and_then(|bytes| bytes.checked_add(payload_bytes))
        .and_then(|bytes| bytes.checked_add(KITTY_APC_TERMINATOR.len()))
        .ok_or(KittyCommandError::EnvelopeTooLarge {
            bytes: usize::MAX,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        })?;
    if envelope_bytes > MAX_KITTY_ENVELOPE_BYTES {
        return Err(KittyCommandError::EnvelopeTooLarge {
            bytes: envelope_bytes,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        });
    }
    Ok(())
}

fn validate_positive(key: u8, value: u64) -> Result<(), KittyCommandError> {
    if value == 0 {
        return Err(KittyCommandError::ZeroInteger { key });
    }
    validate_u32(key, value)
}

fn validate_u32(key: u8, value: u64) -> Result<(), KittyCommandError> {
    if value > u64::from(u32::MAX) {
        Err(KittyCommandError::IntegerOverflow { key, value })
    } else {
        Ok(())
    }
}

fn validate_nonnegative(key: u8, value: u64) -> Result<(), KittyCommandError> {
    validate_u32(key, value)
}

fn validate_i32(key: u8, value: i64) -> Result<(), KittyCommandError> {
    if i32::try_from(value).is_ok() {
        Ok(())
    } else {
        Err(KittyCommandError::SignedIntegerOverflow { key, value })
    }
}

fn is_known_key(key: u8) -> bool {
    matches!(
        key,
        b'q' | b'f'
            | b't'
            | b'o'
            | b'm'
            | b's'
            | b'v'
            | b'S'
            | b'O'
            | b'i'
            | b'I'
            | b'p'
            | b'N'
            | b'x'
            | b'y'
            | b'w'
            | b'h'
            | b'X'
            | b'Y'
            | b'c'
            | b'r'
            | b'C'
            | b'U'
            | b'z'
            | b'P'
            | b'Q'
            | b'H'
            | b'V'
            | b'd'
    )
}

fn validate_custom(key: u8, value: &[u8]) -> Result<(), KittyCommandError> {
    // Format and compression are typed fields.  Keeping their custom spellings
    // out prevents typed/custom mixtures from bypassing cross-field checks.
    if matches!(key, b'f' | b'o')
        || !is_known_key(key)
        || value.is_empty()
        || !value
            .iter()
            .all(|byte| (0x20..=0x7e).contains(byte) && !matches!(*byte, b',' | b'=' | b';'))
    {
        return Err(KittyCommandError::InvalidField { key });
    }
    let text = core::str::from_utf8(value).map_err(|_| KittyCommandError::InvalidField { key })?;
    match key {
        b'q' => match text {
            "0" | "1" | "2" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'o' if text == "z" => Ok(()),
        b'f' => match text {
            "24" | "32" | "100" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b't' => match text {
            "d" | "f" | "t" | "s" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'm' => match text {
            "0" | "1" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'i' | b'I' | b'p' | b'P' | b'Q' => validate_custom_id(key, text),
        b's' | b'v' | b'S' | b'w' | b'h' | b'c' | b'r' => text
            .parse::<u64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_positive(key, number)),
        b'O' | b'x' | b'y' | b'X' | b'Y' | b'N' => text
            .parse::<u64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_u32(key, number)),
        b'C' | b'U' => match text {
            "0" | "1" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'z' | b'H' | b'V' => text
            .parse::<i64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_i32(key, number)),
        b'd' if text.len() == 1 && b"aAcCinNpPqQrRfFxXyYzZ".contains(&text.as_bytes()[0]) => Ok(()),
        _ => Err(KittyCommandError::InvalidField { key }),
    }
}

fn validate_custom_id(key: u8, text: &str) -> Result<(), KittyCommandError> {
    let value = text.parse::<u64>().map_err(|_| KittyCommandError::InvalidField { key })?;
    if value == 0 {
        return Err(KittyCommandError::InvalidId);
    }
    validate_u32(key, value)
}

fn decimal_len(value: u64) -> usize {
    value.to_string().len()
}

fn append_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(value.to_string().as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: u32) -> KittyQueryId {
        KittyQueryId::new(value).unwrap_or_default()
    }

    #[test]
    fn query_vector_has_canonical_fields_and_terminator() {
        let command = KittyCommand::new(KittyAction::Query)
            .with_field(KittyField::Format(KittyFormat::Rgb))
            .with_field(KittyField::Height(1))
            .with_field(KittyField::ImageId(id(31)))
            .with_field(KittyField::Transmission(KittyTransmission::Direct))
            .with_field(KittyField::Width(1))
            .with_payload(b"AAAA")
            .unwrap_or_default();
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=q,f=24,t=d,s=1,v=1,i=31;AAAA\x1b\\".to_vec()));
    }

    #[test]
    fn field_order_is_independent_of_insertion_order() {
        let fields = [
            KittyField::ImageId(id(7)),
            KittyField::Rows(3),
            KittyField::Quiet(KittyQuiet::SuppressSuccess),
            KittyField::Columns(4),
            KittyField::Format(KittyFormat::Png),
        ];
        let first = KittyCommand::from_parts(KittyAction::Put, fields.to_vec(), Vec::new())
            .unwrap_or_default()
            .encode()
            .unwrap_or_default();
        let second =
            KittyCommand::from_parts(KittyAction::Put, fields.into_iter().rev(), Vec::new())
                .unwrap_or_default()
                .encode()
                .unwrap_or_default();
        assert_eq!(first, second);
        assert_eq!(first, b"\x1b_Ga=p,q=1,f=100,i=7,c=4,r=3\x1b\\");
    }

    #[test]
    fn delete_vector_omits_payload_separator() {
        let command = KittyCommand::new(KittyAction::Delete)
            .with_field(KittyField::Delete(KittyDeleteTarget::Image))
            .with_field(KittyField::ImageId(id(9)))
            .with_field(KittyField::PlacementId(id(2)));
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=d,i=9,p=2,d=i\x1b\\".to_vec()));
    }

    #[test]
    fn virtual_placement_vectors_use_printable_ascii_values() {
        let absent =
            KittyCommand::new(KittyAction::Put).with_field(KittyField::VirtualPlacement(false));
        let present =
            KittyCommand::new(KittyAction::Put).with_field(KittyField::VirtualPlacement(true));
        assert_eq!(absent.encode(), Ok(b"\x1b_Ga=p,U=0\x1b\\".to_vec()));
        assert_eq!(present.encode(), Ok(b"\x1b_Ga=p,U=1\x1b\\".to_vec()));
    }

    #[test]
    fn invalid_input_is_atomic() {
        let command = KittyCommand::new(KittyAction::Transmit)
            .with_field(KittyField::ImageId(id(1)))
            .with_field(KittyField::Width(0));
        let mut destination = b"prefix".to_vec();
        assert!(matches!(
            command.write_to(&mut destination),
            Err(KittyCommandError::ZeroInteger { key: b's' })
        ));
        assert_eq!(destination, b"prefix");
    }

    #[test]
    fn integer_and_id_bounds_fail_before_encoding() {
        let overflow = KittyCommand::new(KittyAction::Put)
            .with_field(KittyField::Columns(u64::from(u32::MAX) + 1));
        assert!(matches!(
            overflow.encode(),
            Err(KittyCommandError::IntegerOverflow { key: b'c', .. })
        ));
        assert!(KittyQueryId::new(0).is_err());
    }

    #[test]
    fn envelope_and_payload_bounds_are_checked() {
        let payload = vec![b'x'; MAX_KITTY_PAYLOAD_BYTES + 1];
        let result = KittyCommand::new(KittyAction::Transmit).with_payload(payload);
        assert!(matches!(result, Err(KittyCommandError::PayloadTooLarge { .. })));
    }

    struct EndlessFields {
        yielded: usize,
    }

    impl Iterator for EndlessFields {
        type Item = KittyField;

        fn next(&mut self) -> Option<Self::Item> {
            assert!(self.yielded <= MAX_KITTY_COMMAND_FIELDS);
            self.yielded += 1;
            Some(KittyField::Width(1))
        }
    }

    #[test]
    fn field_iterators_stop_at_the_bound() {
        let result =
            KittyCommand::from_parts(KittyAction::Transmit, EndlessFields { yielded: 0 }, b"");
        assert!(matches!(
            result,
            Err(KittyCommandError::TooManyFields {
                fields,
                maximum: MAX_KITTY_COMMAND_FIELDS,
            }) if fields == MAX_KITTY_COMMAND_FIELDS + 1
        ));

        let result =
            KittyCommand::new(KittyAction::Transmit).with_fields(EndlessFields { yielded: 0 });
        assert!(matches!(
            result,
            Err(KittyCommandError::TooManyFields {
                fields,
                maximum: MAX_KITTY_COMMAND_FIELDS,
            }) if fields == MAX_KITTY_COMMAND_FIELDS + 1
        ));
    }

    #[test]
    fn oversized_payload_is_rejected_before_copying() {
        let payload = vec![b'x'; MAX_KITTY_PAYLOAD_BYTES + 1];
        let result = KittyCommand::new(KittyAction::Transmit).with_payload(&payload);
        assert!(matches!(result, Err(KittyCommandError::PayloadTooLarge { .. })));
    }

    #[test]
    fn declaration_maps_only_supported_uncompressed_formats() {
        let declaration = GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            crate::GraphicsCompression::None,
            2,
            1,
            6,
        )
        .unwrap_or(GraphicsPayloadDeclaration {
            encoding: GraphicsEncoding::RawRgb,
            compression: crate::GraphicsCompression::None,
            dimensions: crate::GraphicsDimensions { width: 2, height: 1 },
            payload_bytes: 6,
        });
        let command = KittyCommand::new(KittyAction::Transmit)
            .with_payload_declaration(declaration)
            .unwrap_or_default();
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,f=24,s=2,v=1\x1b\\".to_vec()));
    }

    #[test]
    fn declaration_emits_zlib_only_for_raw_payloads() {
        let declaration = GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::Zlib,
            2,
            1,
            5,
        )
        .expect("valid compressed declaration");
        let command = KittyCommand::new(KittyAction::Transmit)
            .with_payload_declaration(declaration)
            .expect("declaration fields");
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,f=24,o=z,s=2,v=1\x1b\\".to_vec()));

        assert!(
            GraphicsPayloadDeclaration::new(
                GraphicsEncoding::Png,
                GraphicsCompression::Zlib,
                1,
                1,
                5,
            )
            .is_err()
        );
    }

    #[test]
    fn custom_unknown_and_non_printable_fields_fail_closed() {
        let unknown =
            KittyCommand::new(KittyAction::Put).with_field(KittyField::custom(b'!', b"1".to_vec()));
        assert!(matches!(unknown.encode(), Err(KittyCommandError::InvalidField { key: b'!' })));
        let control =
            KittyCommand::new(KittyAction::Put).with_field(KittyField::custom(b'x', vec![0]));
        assert!(matches!(control.encode(), Err(KittyCommandError::InvalidField { key: b'x' })));
    }

    #[test]
    fn compression_and_reply_policy_have_canonical_wire_fields() {
        let command = KittyCommand::new(KittyAction::Transmit)
            .with_format(KittyFormat::Rgb)
            .with_compression(GraphicsCompression::Zlib)
            .expect("zlib field")
            .with_reply_policy(KittyReplyPolicy::Query);
        assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,q=1,f=24,o=z\x1b\\".to_vec()));
        assert!(KittyReplyPolicy::Query.preserves_errors());
        assert!(!KittyReplyPolicy::Quiet.preserves_errors());
        assert_eq!(KittyQuiet::from_wire(0), Some(KittyQuiet::None));
        assert_eq!(KittyQuiet::from_wire(1), Some(KittyQuiet::SuppressSuccess));
        assert!(!KittyQuiet::None.suppresses_success());
        assert!(!KittyQuiet::None.suppresses_failures());
        assert!(KittyQuiet::SuppressSuccess.suppresses_success());
        assert!(!KittyQuiet::SuppressSuccess.suppresses_failures());
        assert_eq!(KittyReplyPolicy::Quiet.quiet(), KittyQuiet::SuppressFailure);
        assert_eq!(KittyQuiet::SILENT, KittyQuiet::SuppressFailure);
        assert_eq!(KittyQuiet::from_wire(2), Some(KittyQuiet::SuppressFailure));
        assert!(KittyQuiet::SuppressFailure.suppresses_success());
        assert!(KittyQuiet::SuppressFailure.suppresses_failures());
    }

    #[test]
    fn png_compression_is_rejected_at_the_command_boundary() {
        let command = KittyCommand::new(KittyAction::Transmit)
            .with_format(KittyFormat::Png)
            .with_compression(GraphicsCompression::Zlib)
            .expect("zlib field");
        assert_eq!(command.encode(), Err(KittyCommandError::InvalidCompression));
        assert_eq!(
            KittyCommand::new(KittyAction::Transmit).with_compression(GraphicsCompression::Unknown),
            Err(KittyCommandError::InvalidCompression)
        );
    }

    #[test]
    fn custom_format_and_compression_fields_cannot_bypass_png_policy() {
        let cases = [
            KittyCommand::new(KittyAction::Transmit)
                .with_field(KittyField::Format(KittyFormat::Png))
                .with_field(KittyField::custom(b'o', b"z".to_vec())),
            KittyCommand::new(KittyAction::Transmit)
                .with_field(KittyField::custom(b'f', b"100".to_vec()))
                .with_field(KittyField::Compression(GraphicsCompression::Zlib)),
            KittyCommand::new(KittyAction::Transmit)
                .with_field(KittyField::custom(b'f', b"100".to_vec()))
                .with_field(KittyField::custom(b'o', b"z".to_vec())),
            KittyCommand::new(KittyAction::Transmit)
                .with_field(KittyField::Format(KittyFormat::Rgb))
                .with_field(KittyField::custom(b'o', b"z".to_vec())),
        ];
        for command in cases {
            assert!(matches!(
                command.encode(),
                Err(KittyCommandError::InvalidField { key: b'f' | b'o' })
            ));
        }
    }
}
