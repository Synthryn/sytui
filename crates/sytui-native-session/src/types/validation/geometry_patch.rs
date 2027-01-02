//! Interaction geometry rebuilt as a patch of the previous commit's, for layouts that moved few placements.

use sytui_engine::{HalfRows, LayoutPlacement, LayoutResult, LayoutVisibleChildAnchor};

use super::super::{
    NativeGeometryHitRegion, NativeGeometryPlacement, NativeGeometryRect, NativeGeometryTarget,
    NativeGeometryVisibleChildAnchor, NativeGeometryWitness, NativeId, NativeInteractionGeometry,
};
use super::geometry::{
    native_geometry_rect, native_pixel_box, native_scroll_extent, native_scroll_locked,
    native_scroll_margin, native_scroll_offset, native_scroll_padding,
};
use super::geometry_parts::region_parts;
use super::geometry_shift::{optional_shifted_by, rect_shift};

/// What the scroll owners at these positions are anchored to now; `None` for one out of view.
type ChangedAnchors = Vec<(usize, Option<NativeGeometryVisibleChildAnchor>)>;

/// A patched geometry and the hit regions whose geometry differs from the previous one.
pub(crate) struct GeometryPatch {
    pub(crate) geometry: NativeInteractionGeometry,
    /// Positions into `geometry.hit_regions`, ascending.
    pub(crate) moved_regions: Vec<usize>,
    /// Where the region at each position stood in the previous geometry, `None` for a new one;
    /// absent when each stands where it did.
    pub(crate) origins: Option<Vec<Option<usize>>>,
}

impl NativeInteractionGeometry {
    /// The geometry of `layout` as this one with the moved placements and the hit regions they
    /// move rewritten, or `None` when the layout is not a pure move of this one's placements: a
    /// node came, went or changed identity or stacking, or more than a small share of placements changed other than by moving whole by some offset
    /// (the full assembly is then as cheap; a shifted placement costs the host nothing to follow).
    ///
    /// The caller guarantees what the placements alone do not show: the bindings, overlays and
    /// the hit-relevant state of every node (callbacks, `disabled`, `pointer-events`) are those
    /// this geometry was assembled under, and no hit region carries a rounded mask.
    pub(crate) fn patched(
        &self,
        drawn: (&LayoutResult, Option<&HalfRows<'_>>),
        scroll_anchors: &[LayoutVisibleChildAnchor],
        witness: NativeGeometryWitness,
    ) -> Option<GeometryPatch> {
        let reported = &drawn.0.placements;
        let count = self.placements.len();
        if reported.len() != count || self.packed.is_some() {
            return None;
        }
        let budget = count / 8 + 16;
        let mut moved = Vec::new();
        let mut changed_anchors = ChangedAnchors::new();
        let mut anchored = 0_usize;
        let mut explicit = 0_usize;
        for (index, (new, old)) in reported.iter().zip(&self.placements).enumerate() {
            if !same_identity(new, old) {
                return None;
            }
            let mut anchor_moved = false;
            match (anchor_of(scroll_anchors, new), old.visible_child_anchor) {
                (None, None) => {}
                (Some(expected), held) => {
                    anchored += 1;
                    if !held.is_some_and(|held| is_anchor(&held, expected)) {
                        changed_anchors.push((index, Some(self.anchor_for(expected)?)));
                        anchor_moved = true;
                    }
                }
                (None, Some(_)) => {
                    changed_anchors.push((index, None));
                    anchor_moved = true;
                }
            }
            let resized = native_pixel_box(drawn, index, new.rect) != old.pixel_box;
            if anchor_moved || resized || !same_geometry(new, old) {
                moved.push(index);
                // A whole-entry shift costs the host nothing to follow, so it is not budgeted.
                if !is_shift(new, old) || anchor_moved || resized {
                    explicit += 1;
                    if explicit > budget {
                        return None;
                    }
                }
            }
        }
        if anchored != scroll_anchors.len() {
            return None;
        }
        self.moved_by(reported, witness, (&moved, changed_anchors), drawn)
    }

    /// `None` when the hit regions do not follow the placements in order, a region for each
    /// bound one, or a node does not follow the one it is in.
    fn moved_by(
        &self,
        reported: &[LayoutPlacement],
        witness: NativeGeometryWitness,
        (moved, changed_anchors): (&[usize], ChangedAnchors),
        drawn: (&LayoutResult, Option<&HalfRows<'_>>),
    ) -> Option<GeometryPatch> {
        let layout = drawn.0;
        let mut placements = self.placements.clone();
        let mut hit_regions = self.hit_regions.clone();
        let mut moved_regions = Vec::new();
        let mut pending = moved.iter().copied().peekable();
        let mut anchors = changed_anchors.into_iter().peekable();
        let mut next_region = 0;
        // The nodes around each one, which it follows, with the visible part of those that moved: a
        // region spans its owner's, so the owner moving moves the span.
        let mut around: Vec<(NativeId, Option<Option<NativeGeometryRect>>)> = Vec::new();
        // Only entries that change are written, so a chunk no change reaches stays shared with
        // the previous geometry.
        for (index, held) in self.placements.iter().enumerate() {
            let this_moved = pending.next_if_eq(&index).is_some();
            if this_moved {
                let new = &reported[index];
                let anchor = anchors.next_if(|(at, _)| *at == index).map(|(_, anchor)| anchor);
                let placement = placements.get_mut(index)?;
                placement.rect = native_geometry_rect(new.rect);
                placement.content_rect = native_geometry_rect(new.content_rect);
                placement.clipped_rect = new.clipped_rect.map(native_geometry_rect);
                placement.scroll_extent = native_scroll_extent(new);
                placement.scroll_offset = native_scroll_offset(new);
                placement.visible = new.visible;
                placement.scroll_margin = native_scroll_margin(new);
                placement.scroll_padding = native_scroll_padding(new);
                placement.scroll_locked = native_scroll_locked(new);
                placement.pixel_box = native_pixel_box(drawn, index, new.rect);
                if let Some(anchor) = anchor {
                    placement.visible_child_anchor = anchor;
                }
            }
            let own = this_moved.then(|| reported[index].clipped_rect.map(native_geometry_rect));
            let span = match held.native_owner {
                Some(owner) => {
                    while around.last()?.0 != owner {
                        around.pop();
                    }
                    around.last()?.1
                }
                None => own,
            };
            around.push((held.native_node, own));
            let Some(region) = self
                .hit_regions
                .get(next_region)
                .filter(|region| region.target.native_node == held.native_node)
            else {
                continue;
            };
            let placement = if this_moved { placements.get(index)? } else { held };
            let (rect, clip_rect, visible) = if this_moved {
                (placement.hit_rect(), placement.clipped_rect, placement.visible)
            } else {
                (region.rect, region.clip_rect, region.visible)
            };
            let mut moved = NativeGeometryHitRegion {
                rect,
                clip_rect,
                visible,
                owner_span: span.unwrap_or(region.owner_span),
                ..region.clone()
            };
            // Words can change lines inside a rectangle that stays where it is.
            if this_moved || region.parts.is_some() {
                moved.parts = region_parts(&layout.placements, &moved);
            }
            if moved != *region {
                *hit_regions.get_mut(next_region)? = moved;
                moved_regions.push(next_region);
            }
            next_region += 1;
        }
        (next_region == hit_regions.len()).then(|| GeometryPatch {
            geometry: Self {
                geometry_hash: layout.geometry_hash().to_string(),
                witness,
                active_conditions: layout.active_conditions.clone(),
                placements,
                hit_regions,
                packed: None,
            },
            moved_regions,
            origins: None,
        })
    }
}

/// Whether `held` records the anchor `expected` the layout reports.
fn is_anchor(held: &NativeGeometryVisibleChildAnchor, expected: &LayoutVisibleChildAnchor) -> bool {
    held.child.native_node.get() == expected.child_id
        && held.child.generation.get() == expected.child_generation
        && held.intra_child_row == expected.intra_child_row
        && held.viewport_row == expected.viewport_row
}

impl NativeInteractionGeometry {
    /// The anchor record for `expected`, its child named as this geometry names that placement;
    /// `None` when no such placement is held.
    fn anchor_for(
        &self,
        expected: &LayoutVisibleChildAnchor,
    ) -> Option<NativeGeometryVisibleChildAnchor> {
        let child = self.placements.iter().find(|placement| {
            placement.native_node.get() == expected.child_id
                && placement.generation.get() == expected.child_generation
        })?;
        anchor_for(
            expected,
            NativeGeometryTarget {
                node: child.node,
                generation: child.generation,
                native_node: child.native_node,
            },
        )
    }
}

/// The anchor record for `expected` at `child`, `None` when that is another generation.
pub(super) fn anchor_for(
    expected: &LayoutVisibleChildAnchor,
    child: NativeGeometryTarget,
) -> Option<NativeGeometryVisibleChildAnchor> {
    (child.generation.get() == expected.child_generation).then_some(
        NativeGeometryVisibleChildAnchor {
            child,
            intra_child_row: expected.intra_child_row,
            viewport_row: expected.viewport_row,
        },
    )
}

/// The anchor the layout reports for `placement`, when it owns one.
pub(super) fn anchor_of<'a>(
    anchors: &'a [LayoutVisibleChildAnchor],
    placement: &LayoutPlacement,
) -> Option<&'a LayoutVisibleChildAnchor> {
    anchors.iter().find(|anchor| {
        anchor.owner_id == placement.id && anchor.owner_generation == placement.generation
    })
}

/// Whether `new` is the placement `old` records, ignoring where it sits and how it scrolls.
fn same_identity(new: &LayoutPlacement, old: &NativeGeometryPlacement) -> bool {
    new.id == old.native_node.get()
        && new.generation == old.generation.get()
        && new.owner_id == old.native_owner.map(NativeId::get)
        && new.is_overlay == old.is_overlay
        && !new.is_overlay
        && new.z_index == old.z_index
        && u32::try_from(new.source_order) == Ok(old.source_order)
        && old.modal_scope.is_none()
        && !old.backdrop
}

/// Whether `new` is `old` moved whole: both rectangles shifted by one offset, nothing else changed.
fn is_shift(new: &LayoutPlacement, old: &NativeGeometryPlacement) -> bool {
    let Some(by) = rect_shift(&old.rect, &native_geometry_rect(new.rect)) else {
        return false;
    };
    let clipped = new.clipped_rect.map(native_geometry_rect);
    optional_shifted_by(Some(&old.content_rect), Some(&native_geometry_rect(new.content_rect)), by)
        && optional_shifted_by(old.clipped_rect.as_ref(), clipped.as_ref(), by)
        && same_scroll(new, old)
        && new.visible == old.visible
}

/// Whether `new` scrolls, and is scrolled to, as `old` records.
fn same_scroll(new: &LayoutPlacement, old: &NativeGeometryPlacement) -> bool {
    native_scroll_extent(new) == old.scroll_extent
        && native_scroll_offset(new) == old.scroll_offset
        && native_scroll_margin(new) == old.scroll_margin
        && native_scroll_padding(new) == old.scroll_padding
        && native_scroll_locked(new) == old.scroll_locked
}

fn same_geometry(new: &LayoutPlacement, old: &NativeGeometryPlacement) -> bool {
    native_geometry_rect(new.rect) == old.rect
        && native_geometry_rect(new.content_rect) == old.content_rect
        && new.clipped_rect.map(native_geometry_rect) == old.clipped_rect
        && same_scroll(new, old)
        && new.visible == old.visible
}

#[cfg(test)]
mod tests;
