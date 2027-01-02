//! The parts of hit regions whose inline element is on several lines.

use sytui_engine::{InlineFragment, LayoutPlacements};

use super::super::{NativeGeometryHitRegion, NativeGeometryRect, NativeInteractionGeometry};

/// The parts of `region`, which covers its whole rectangle without them, in the rows of its clip.
pub(super) fn region_parts(
    placements: &LayoutPlacements,
    region: &NativeGeometryHitRegion,
) -> Option<Vec<NativeGeometryRect>> {
    let fragments = placements
        .fragments(region.target.native_node.get())
        .filter(|fragments| fragments.len() > 1)?;
    let top = i64::from(region.rect.row);
    let clip = region.clip_rect.unwrap_or(region.rect);
    let rows = i64::from(clip.row)..i64::from(clip.row) + i64::from(clip.height);
    let shown = |part: &&InlineFragment| {
        let start = top + i64::from(part.y);
        start < rows.end && start + i64::from(part.height) > rows.start
    };
    let mut parts: Vec<_> = fragments.iter().filter(shown).filter_map(part_rect).collect();
    if parts.is_empty() {
        // Nothing of the element is in those rows; without parts all of them would be.
        parts.push(NativeGeometryRect { column: 0, row: 0, width: 0, height: 0 });
    }
    Some(parts)
}

fn part_rect(part: &InlineFragment) -> Option<NativeGeometryRect> {
    Some(NativeGeometryRect {
        column: i32::try_from(part.x).ok()?,
        row: i32::try_from(part.y).ok()?,
        width: part.width,
        height: part.height,
    })
}

impl NativeInteractionGeometry {
    /// This geometry with the parts `placements` gives its hit regions.
    pub(crate) fn with_parts(mut self, placements: &LayoutPlacements) -> Self {
        for index in 0..self.hit_regions.len() {
            let parts = region_parts(placements, &self.hit_regions[index]);
            if parts.is_some() {
                self.hit_regions[index].parts = parts;
            }
        }
        self
    }
}
