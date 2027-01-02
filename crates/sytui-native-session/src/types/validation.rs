mod frame;
mod geometry;
mod geometry_keyed;
mod geometry_packed;
mod geometry_parts;
mod geometry_patch;
mod geometry_shift;
mod geometry_tree;

pub(crate) use geometry::presented_at;
pub(crate) use geometry_tree::BindingEdit;
