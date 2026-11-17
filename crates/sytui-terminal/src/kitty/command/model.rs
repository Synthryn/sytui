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
            other @ GraphicsEncoding::Unknown => Err(KittyCommandError::UnsupportedEncoding { encoding: other }),
        }
    }
}

/// KGP transmission medium. Payloads are carried in the APC command, or named
/// there as a temporary file.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyTransmission {
    /// Data is carried in the APC payload.
    Direct,
    /// The payload names a temporary file the terminal reads and deletes.
    TemporaryFile,
}

impl KittyTransmission {
    /// Compatibility spelling for the direct medium.
    pub const DIRECT: Self = Self::Direct;

    /// Return the protocol selector byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Direct => b'd',
            Self::TemporaryFile => b't',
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
    /// Delete placements for an image id.
    Image,
    /// Delete image data for an image id.
    FreeImage,
}

impl KittyDeleteTarget {
    /// Return the protocol selector byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Image => b'i',
            Self::FreeImage => b'I',
        }
    }

    /// Compatibility spelling for [`Self::wire`].
    #[must_use]
    pub const fn as_byte(self) -> u8 {
        self.wire()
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
        self = self.with_fields([
            KittyField::Format(format),
            KittyField::Width(u64::from(declaration.dimensions.width)),
            KittyField::Height(u64::from(declaration.dimensions.height)),
        ])?;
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
