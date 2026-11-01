//! Retained-scene lowering for the renderer-neutral graphics artifact.
//!
//! The cell compositor and this module consume the same solved placements.
//! Rich retained paint is kept in `PaintIR`; only the bounded pixel surfaces
//! required by the selected styles are copied into the frame plan.

mod damage;
mod lowering;
mod model;
mod planning;
mod rich_nodes;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use planning::derive_graphics_plan_with_budget;
pub(crate) use validation::style_border_widths;
