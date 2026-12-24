use core::fmt;
use std::collections::BTreeSet;

use crate::{GraphicsCompression, KittyQueryId};

/// The APC introducer used by the Kitty graphics protocol.
pub const KITTY_APC_PREFIX: &[u8] = b"\x1b_G";
/// The string terminator required by an APC command.
pub const KITTY_APC_TERMINATOR: &[u8] = b"\x1b\\";
/// A device status report, sent after placements to learn that the terminal got that far.
pub const KITTY_SIGN_OF_LIFE_QUERY: &[u8] = b"\x1b[5n";
/// Maximum number of control fields in one command.
pub const MAX_KITTY_COMMAND_FIELDS: usize = 32;
/// Maximum encoded size of one `key=value` field.
pub const MAX_KITTY_FIELD_BYTES: usize = 64;
/// Maximum bytes in the control portion, including the `a=<action>` field.
pub const MAX_KITTY_CONTROL_BYTES: usize = 1_024;
/// Maximum payload bytes accepted by one unchunked command.
pub const MAX_KITTY_PAYLOAD_BYTES: usize = 1_048_576;
/// Maximum bytes in a complete APC envelope.
pub const MAX_KITTY_ENVELOPE_BYTES: usize = 1_048_576;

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
    /// Replace a rectangle of an image's root frame (`a=f`, `r=1`): the data covers the
    /// rectangle at `x`, `y`, `s` by `v` pixels. The wire keys are the ones animation frames
    /// use, so `Rows` is the frame number and `OffsetX` the composition mode.
    EditFrame,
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
            Self::EditFrame => b'f',
        }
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
            Self::EditFrame => "f",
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
}

impl KittyQuiet {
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
    /// Return the protocol format integer.
    #[must_use]
    pub const fn wire(self) -> u32 {
        match self {
            Self::Rgb => 24,
            Self::Rgba => 32,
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
    /// Return the protocol selector byte.
    #[must_use]
    pub const fn wire(self) -> u8 {
        match self {
            Self::Direct => b'd',
            Self::TemporaryFile => b't',
        }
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
            field.value_len()?;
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
