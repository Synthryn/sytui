//! Backend-neutral input consumed by the Kitty frame envelope.
//!
//! The engine owns the renderer-neutral frame artifact. This adapter owns the
//! final Kitty ids and commands, and only runs when a current geometry and
//! Kitty-media proof are supplied.

mod bridge;
mod model;
mod validation;

#[cfg(test)]
use bridge::KittyUploadSlots;
#[cfg(test)]
use model::{KITTY_CURSOR_RESTORE, KITTY_CURSOR_SAVE};

pub use bridge::{KittyFrameBridge, KittyImagesAhead, KittyPreparedUploads, KittyScrollGuard};
pub use model::{
    DEFAULT_KITTY_NEAR_VISIBLE_CELLS, KittyFrameGeometry, KittyFramePlacement, KittyFramePlan,
    KittyFrameResource, KittyPictureFacts, MAX_KITTY_ENCODED_BYTES, MAX_KITTY_FRAME_OUTPUT_BYTES,
    MAX_KITTY_IN_FLIGHT_UPLOADS,
};
pub use validation::{KittyFramePlanError, KittyFramePlanErrorKind};

#[cfg(test)]
mod tests;
