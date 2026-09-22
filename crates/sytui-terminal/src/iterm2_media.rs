//! Bounded static iTerm2 inline-image output.
//!
//! iTerm2's OSC 1337 image is a one-shot display operation.  This adapter
//! therefore owns only the serialized request; it deliberately has no image
//! ids, placements, residency, or compositor state to retain.

mod encoding;
mod model;
#[cfg(test)]
include!("iterm2_media/tests.rs");
mod transfer;
mod validation;

pub use model::{
    DEFAULT_ITERM2_PLACEHOLDER, ITERM2_OSC_PREFIX, ITERM2_OSC_TERMINATOR, Iterm2CellFallback,
    Iterm2InlineFrame, Iterm2MediaError, Iterm2MediaErrorKind, Iterm2MediaFrame, Iterm2MediaRender,
    Iterm2PngErrorKind, Iterm2PngMetadata, MAX_ITERM2_DECODED_BYTES, MAX_ITERM2_DIMENSION,
    MAX_ITERM2_METADATA_BYTES, MAX_ITERM2_NAME_BYTES, MAX_ITERM2_OUTPUT_BYTES,
    MAX_ITERM2_PAYLOAD_BYTES, MAX_ITERM2_PLACEHOLDER_BYTES, MAX_ITERM2_PNG_CHUNKS,
    MAX_ITERM2_PNG_METADATA_BYTES,
};
pub use transfer::{Iterm2MediaBackend, encode_iterm2_media, write_iterm2_media};

#[cfg(test)]
use crate::{
    CapabilityEvidenceRecord, GraphicsCapabilityProfile, GraphicsDimensions, GraphicsEncoding,
    GraphicsResourceKey, GraphicsResourceLedger, TerminalSession, TransferCapabilities,
    TransferMedia, TransferRoute,
};
#[cfg(test)]
use transfer::resource_image;
#[cfg(test)]
use validation::{crc32, validate_scanline_filters};
