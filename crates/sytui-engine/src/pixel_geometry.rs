//! Checked projection of cell layout geometry into terminal pixels.
//!
//! Layout remains the source of truth. This module only projects its already
//! quantized cell edges through a current, observed terminal witness; it does
//! not solve layout or compose a frame. Alignment evidence is accepted only
//! from a capture correlated with that projection.

mod clipping;
mod conversion;
mod model;
mod validation;

#[cfg(test)]
mod tests;

pub use conversion::map_layout_to_pixels;
pub use model::*;
