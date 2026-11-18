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
    /// A field key is not part of the supported KGP control set.
    InvalidField {
        /// Wire key of the field.
        key: u8,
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
    /// Both image id and image number were supplied.
    ConflictingIds,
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
    /// The checked payload declaration requests compression outside this module.
    CompressionUnsupported,
    /// The declaration's encoding is not one of KGP's direct formats.
    UnsupportedEncoding {
        /// Encoding that was declared.
        encoding: GraphicsEncoding,
    },
    /// The requested compression mode cannot be represented by KGP.
    InvalidCompression,
    /// The shared graphics declaration was invalid.
    PayloadDeclaration(GraphicsPayloadError),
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
            Self::InvalidField { key } => write!(f, "Kitty field {key:?} is invalid"),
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
            Self::ConflictingIds => {
                f.write_str("Kitty command cannot contain both image id and image number")
            }
            Self::InvalidPayloadByte { index, byte } => {
                write!(f, "Kitty payload byte {index} is not printable ASCII: {byte}")
            }
            Self::PayloadNotAllowed { action } => {
                write!(f, "Kitty action {} does not accept a payload", action.as_str())
            }
            Self::CompressionUnsupported => {
                f.write_str("Kitty command compression is handled by the transfer layer")
            }
            Self::UnsupportedEncoding { encoding } => {
                write!(f, "graphics encoding {encoding:?} is not supported by KGP")
            }
            Self::InvalidCompression => {
                f.write_str("Kitty command compression mode is invalid")
            }
            Self::PayloadDeclaration(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for KittyCommandError {}
