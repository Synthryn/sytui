//! Stable identity and digest metadata for the catalogue wire projection.

/// Stable identity of the component catalogue contract.
pub const COMPONENT_CATALOGUE_CONTRACT_ID: &str = "sytui.component-catalogue";
/// Immutable major.minor component catalogue revision.
pub const COMPONENT_CATALOGUE_REVISION: &str = "0.34";
/// Digest algorithm used by the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_HASH_ALGORITHM: &str = "sha256";
/// Digest scope used by the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_DIGEST_SCOPE: &str = "canonical-json-with-hash-omitted";
/// SHA-256 digest of the canonical component catalogue bytes.
pub const COMPONENT_CATALOGUE_HASH: &str =
    "ed197331cff835149309f4272ffb7c1da28cf1ac5f7391df93d6e33c42855825";
