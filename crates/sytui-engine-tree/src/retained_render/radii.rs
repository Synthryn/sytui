//! The retained corner radii: whole logical pixels, or a percentage of the box.

use sytui_protocol::PropertyValue;

use super::validation::{STYLE_CORNER_RADII, STYLE_RADIUS, style_u32};
use crate::FramePipelineError;

/// The radii retained as a percentage of the box, as fractions of it, clockwise from the
/// top-left; a corner's own radius overrides the box's.
pub(super) fn corner_fractions(node: &crate::node::RetainedNode) -> [Option<f64>; 4] {
    STYLE_CORNER_RADII.map(|key| {
        match node.styles.get(key).or_else(|| node.styles.get(STYLE_RADIUS)) {
            Some(PropertyValue::Text(value)) => {
                let percent: f64 = value.as_str().strip_suffix('%')?.parse().ok()?;
                Some(percent.clamp(0.0, 100_000.0) / 100.0)
            }
            _ => None,
        }
    })
}

/// A radius in logical pixels; zero for a percentage, which the lowering resolves on the box.
pub(super) fn style_radius(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<u32, FramePipelineError> {
    match node.styles.get(key) {
        Some(PropertyValue::Text(value)) if value.as_str().ends_with('%') => Ok(0),
        _ => style_u32(node, key),
    }
}

pub(super) fn style_corner_radii(
    node: &crate::node::RetainedNode,
) -> Result<[Option<u32>; 4], FramePipelineError> {
    let mut radii = [None; 4];
    for (radius, key) in radii.iter_mut().zip(STYLE_CORNER_RADII) {
        if node.styles.contains_key(key) {
            *radius = Some(style_radius(node, key)?);
        }
    }
    Ok(radii)
}
