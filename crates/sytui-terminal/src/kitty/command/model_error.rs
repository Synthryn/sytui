/// Errors returned before a Kitty command writes any bytes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KittyCommandError {
    /// More fields were supplied than the command bound permits.
    TooManyFields {
        /// Fields supplied.
        fields: usize,
        /// Field bound.
        maximum: usize,
    },
    /// One field exceeded the encoded field bound.
    FieldTooLarge {
        /// Wire key of the field.
        key: u8,
        /// Encoded field size.
        bytes: usize,
        /// Field bound.
        maximum: usize,
    },
    /// A control section exceeded its bound.
    ControlTooLarge {
        /// Control section size.
        bytes: usize,
        /// Control bound.
        maximum: usize,
    },
    /// A complete APC envelope exceeded its bound.
    EnvelopeTooLarge {
        /// Envelope size.
        bytes: usize,
        /// Envelope bound.
        maximum: usize,
    },
    /// A payload exceeded its unchunked bound.
    PayloadTooLarge {
        /// Payload size.
        bytes: usize,
        /// Payload bound.
        maximum: usize,
    },
    /// A field key appeared more than once.
    DuplicateField {
        /// Wire key of the field.
        key: u8,
    },
    /// An integer that must fit the protocol's unsigned 32-bit range did not.
    IntegerOverflow {
        /// Wire key of the field.
        key: u8,
        /// Value supplied.
        value: u64,
    },
    /// A positive integer was zero.
    ZeroInteger {
        /// Wire key of the field.
        key: u8,
    },
    /// A signed integer did not fit the protocol's signed 32-bit range.
    SignedIntegerOverflow {
        /// Wire key of the field.
        key: u8,
        /// Value supplied.
        value: i64,
    },
    /// An image or placement id was zero.
    InvalidId,
    /// A payload byte was not printable ASCII.
    InvalidPayloadByte {
        /// Offset of the byte in the payload.
        index: usize,
        /// The offending byte.
        byte: u8,
    },
    /// A delete command cannot carry a payload.
    PayloadNotAllowed {
        /// Action that cannot carry a payload.
        action: KittyAction,
    },
    /// The requested compression mode cannot be represented by KGP.
    InvalidCompression,
}

impl fmt::Display for KittyCommandError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooManyFields { fields, maximum } => {
                write!(f, "Kitty command has too many fields: {fields} > {maximum}")
            }
            Self::FieldTooLarge { key, bytes, maximum } => {
                write!(f, "Kitty field {key:?} is too large: {bytes} > {maximum}")
            }
            Self::ControlTooLarge { bytes, maximum } => {
                write!(f, "Kitty control data is too large: {bytes} > {maximum}")
            }
            Self::EnvelopeTooLarge { bytes, maximum } => {
                write!(f, "Kitty APC envelope is too large: {bytes} > {maximum}")
            }
            Self::PayloadTooLarge { bytes, maximum } => {
                write!(f, "Kitty payload is too large: {bytes} > {maximum}")
            }
            Self::DuplicateField { key } => write!(f, "Kitty field {key:?} is duplicated"),
            Self::IntegerOverflow { key, value } => {
                write!(f, "Kitty field {key:?} integer is too large: {value}")
            }
            Self::ZeroInteger { key } => {
                write!(f, "Kitty field {key:?} integer must be positive")
            }
            Self::SignedIntegerOverflow { key, value } => {
                write!(f, "Kitty field {key:?} signed integer is out of range: {value}")
            }
            Self::InvalidId => f.write_str("Kitty image or placement id is invalid"),
            Self::InvalidPayloadByte { index, byte } => {
                write!(f, "Kitty payload byte {index} is not printable ASCII: {byte}")
            }
            Self::PayloadNotAllowed { action } => {
                write!(f, "Kitty action {} does not accept a payload", action.as_str())
            }
            Self::InvalidCompression => f.write_str("Kitty command compression mode is invalid"),
        }
    }
}

impl std::error::Error for KittyCommandError {}
