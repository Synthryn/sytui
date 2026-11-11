//! Renderer-neutral graphics work retained beside one committed cell frame.
//!
//! The plan contains only bounded pixel data, geometry, and paint identities.
//! Terminal resource ids and protocol bytes are deliberately introduced by a
//! backend adapter after the frame is committed.

mod encoding;
mod model;
mod planning;
#[cfg(test)]
mod tests;
mod validation;

pub(crate) use model::CellInterior;
pub use model::{
    GraphicsDeferral, GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, GraphicsFramePlanErrorKind, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_BYTES, MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, MAX_GRAPHICS_FRAME_PLACEMENTS,
    MAX_GRAPHICS_FRAME_RESOURCES, MAX_GRAPHICS_FRAME_SURFACES, NoGraphicsDeferral,
};
