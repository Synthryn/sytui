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
