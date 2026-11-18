/// Errors returned by query construction and strict reply parsing.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KittyProbeError {
    /// The wire id was zero or otherwise invalid.
    InvalidId,
    /// The finite wire-id namespace was exhausted.
    IdExhausted,
    /// The generated query exceeded the local hard bound.
    QueryTooLarge {
        /// Size of the generated query.
        bytes: usize,
    },
    /// The bounded probe supports only raw RGB and raw RGBA payloads.
    UnsupportedEncoding {
        /// Encoding that was requested.
        encoding: GraphicsEncoding,
    },
    /// A second one-shot query was requested while the first is pending.
    AlreadyPending,
    /// No prepared request is available to bind to a dispatcher token.
    NotPrepared,
    /// The dispatcher token did not match the prepared query.
    InvalidStart,
    /// The input record was not an exact APC KGP response.
    MalformedReply,
    /// The input record was not a bounded DA1 response.
    MalformedDeviceAttributes,
    /// The shared coordinator rejected a matcher or specification.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for KittyProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId => f.write_str("Kitty graphics id is invalid"),
            Self::IdExhausted => f.write_str("Kitty graphics id namespace is exhausted"),
            Self::QueryTooLarge { bytes } => {
                write!(f, "Kitty graphics query is too large: {bytes} bytes")
            }
            Self::UnsupportedEncoding { encoding } => {
                write!(f, "Kitty graphics probe encoding is unsupported: {encoding:?}")
            }
            Self::AlreadyPending => f.write_str("Kitty graphics probe is already pending"),
            Self::NotPrepared => f.write_str("Kitty graphics probe is not prepared"),
            Self::InvalidStart => f.write_str("Kitty graphics probe start is invalid"),
            Self::MalformedReply => f.write_str("Kitty graphics reply is malformed"),
            Self::MalformedDeviceAttributes => {
                f.write_str("primary device-attributes reply is malformed")
            }
            Self::Coordination(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for KittyProbeError {}

impl From<ProbeCoordinationError> for KittyProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}
