//! Bounded `CustomPaint` values carried by retained-scene mutations.

mod decoding;
mod encoding;
mod model;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use decoding::{decode_value, scan_value};
pub(crate) use encoding::encode_value;
pub use model::{
    CURRENT_CUSTOM_PAINT_REVISION, CustomPaintCapability, CustomPaintCellFallback,
    CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintPoint, CustomPaintSemanticRole,
    CustomPaintSemantics, CustomPaintValue, MAX_CUSTOM_PAINT_DIMENSION, MAX_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};

const CUSTOM_PAINT_COLOR_BYTES: usize = 4;
const CUSTOM_PAINT_RECT_BYTES: usize = 16;
const CUSTOM_PAINT_POINT_BYTES: usize = 8;

use crate::{CodecError, ProtocolError};

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn usize_from_u32(value: u32) -> Result<usize, ProtocolError> {
    usize::try_from(value).map_err(|_| CodecError::LengthOverflow.into())
}
