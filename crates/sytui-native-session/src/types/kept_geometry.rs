//! The interaction geometry of a commit as the session keeps it: the boxes as layout keeps them,
//! each in the coordinates of the scroll container around it, and beside them what only a commit
//! knows of a box.
//!
//! A scroll moves the content of a container and changes no box of it, so the geometry after it
//! shares all of them, and the names beside them, with the one before. Rectangles in the viewport
//! are told when they are asked for, and for what shows only wherever a commit needs them.

use std::collections::BTreeMap;
use std::sync::Arc;

use sytui_engine::{
    DrawnHit, HalfRows, InlineFragment, LayoutPlacement, LayoutPlacements, LayoutRect,
    LayoutResult, LayoutScrollMargin, LayoutScrollPadding, LocalPlacement,
};

use super::{
    NativeGeometryAxes, NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryPixelBox,
    NativeGeometryPlacement, NativeGeometryRect, NativeGeometryScroll, NativeGeometrySides,
    NativeGeometrySize, NativeGeometryTarget, NativeGeometryVisibleChildAnchor,
    NativeGeometryWitness, NativeId, NativeInteractionGeometry, NativePointerEvents,
};

mod delta;
mod names;
mod packed;
#[cfg(test)]
mod packed_tests;

pub(crate) use names::Names;
#[cfg(test)]
pub(crate) use packed_tests::Host;

/// How far the rank of a region in the order of painting stands above its position in one number,
/// which a host compares as it is. A layout has far fewer boxes.
const PAINT_RANK_SHIFT: u32 = 20;

/// What a host must be shown the same of for one geometry to follow another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GeometryScope {
    pub(crate) session_generation: u64,
    pub(crate) columns: u32,
    pub(crate) rows: u32,
}

#[derive(Debug, Clone)]
pub(crate) struct KeptGeometry {
    pub(crate) geometry_hash: String,
    pub(crate) active_conditions: Vec<String>,
    pub(crate) scope: GeometryScope,
    placements: LayoutPlacements,
    names: Arc<Names>,
    /// The pixels of a cell, where boxes can be drawn beside their cells.
    cell: Option<(u32, u32)>,
    /// The pixels that boxes of whole cells are drawn below them, by position, of those that show.
    half_rows: Box<[(usize, i32)]>,
    /// Where a pointer finds the boxes that a transform moves, by position. The host is told of
    /// `translate` by the placements, and not of `scale`.
    hits: Box<[DrawnHit]>,
    /// Put on hit regions after the commit, by the position of the placement.
    masks: BTreeMap<usize, NativeGeometryMask>,
}

impl KeptGeometry {
    /// The geometry of `layout`, whose boxes go by `names`.
    pub(crate) fn of(
        layout: &LayoutResult,
        half_rows: Option<&HalfRows<'_>>,
        names: Arc<Names>,
        session_generation: u64,
    ) -> Self {
        let placements = layout.placements.clone();
        let units = placements.units();
        let cell = half_rows.map(|half_rows| (half_rows.cell().width(), half_rows.cell().height()));
        let mut kept = Self {
            geometry_hash: layout.geometry_hash().to_string(),
            active_conditions: layout.active_conditions.clone(),
            scope: GeometryScope {
                session_generation,
                columns: layout.viewport.columns,
                rows: layout.viewport.rows,
            },
            placements,
            names,
            cell: if units.is_cell() { cell } else { Some(units.cell_pixels()) },
            half_rows: Box::default(),
            hits: Box::default(),
            masks: BTreeMap::new(),
        };
        if let Some(half_rows) = half_rows.filter(|_| units.is_cell()) {
            let below = |index| Some((index, half_rows.below(kept.shown_at(index)?)?));
            kept.half_rows = kept.shown().into_iter().filter_map(below).collect();
        }
        kept
    }

    pub(crate) fn with_hits(self, hits: &[DrawnHit]) -> Self {
        Self { hits: hits.into(), ..self }
    }

    /// Where a pointer finds the placement at `index`, when a transform moves it.
    pub(crate) fn drawn_hit(&self, index: usize) -> Option<DrawnHit> {
        let at = self.shown_at(index)?;
        let held = self.hits.binary_search_by_key(&at, |hit| hit.index).ok()?;
        let mut hit = *self.hits.get(held)?;
        if let Some(below) = self.below(index) {
            hit.pixels[1] += below;
            hit.pixels[3] += below;
        }
        Some(hit)
    }

    /// How many pixels below its cells the placement at `index` is drawn.
    fn below(&self, index: usize) -> Option<i32> {
        let held = self.half_rows.binary_search_by_key(&index, |(index, _)| *index).ok()?;
        Some(self.half_rows.get(held)?.1)
    }

    /// Whether nothing in `other` is placed otherwise or goes by another name, told without a look
    /// at its boxes.
    pub(crate) fn is_the_same_as(&self, other: &Self) -> bool {
        self.placements.shares_array_with(&other.placements)
            && Arc::ptr_eq(&self.names, &other.names)
            && self.scope == other.scope
            && self.active_conditions == other.active_conditions
            && self.cell == other.cell
            && self.half_rows == other.half_rows
            && self.hits == other.hits
            && self.masks == other.masks
    }

    /// The names of the boxes of `placements`, when those place the same nodes as this geometry,
    /// which was made for the same bindings and overlays and the same stacking.
    pub(crate) fn names_for(&self, placements: &LayoutPlacements) -> Option<Arc<Names>> {
        placements.same_nodes(&self.placements).then(|| Arc::clone(&self.names))
    }

    #[cfg(test)]
    pub(crate) fn shares_names_with(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.names, &other.names)
    }

    /// The root of the modal scope on top.
    pub(crate) fn top_scope(&self) -> Option<NativeGeometryTarget> {
        self.target_at(self.names.top_scope()?)
    }

    /// The hit region over the node, wherever an overlay has it, when it is bound.
    pub(crate) fn region_of(&self, node: u64) -> Option<NativeGeometryHitRegion> {
        self.hit_region(self.placements.index_of(node)?)
    }

    /// Where the placement of the node stands, wherever an overlay has it.
    pub(crate) fn position_of(&self, node: u64) -> Option<usize> {
        self.placements.index_of(node)
    }

    pub(crate) fn has_masks(&self) -> bool {
        !self.masks.is_empty()
    }

    /// Puts `mask` on the hit region of the placement at `index`.
    pub(crate) fn set_mask(&mut self, index: usize, mask: NativeGeometryMask) {
        self.masks.insert(index, mask);
    }

    /// The position of the placement that `target` names, when that is bound, so that it has a hit
    /// region.
    pub(crate) fn bound(&self, target: &NativeGeometryTarget) -> Option<usize> {
        let index = self.placements.index_of(target.native_node.get())?;
        (self.is_bound(index) && self.target_at(index)? == *target).then_some(index)
    }

    /// The placement of a node that goes by these names.
    pub(crate) fn placement_named(
        &self,
        target: &NativeGeometryTarget,
    ) -> Option<NativeGeometryPlacement> {
        let index = self.placements.index_of(target.native_node.get())?;
        (self.target_at(index)? == *target).then(|| self.placement(index))?
    }

    /// The cells the node shows in, wherever an overlay has it.
    pub(crate) fn shown_cells(&self, node: u64) -> Option<NativeGeometryRect> {
        let placement = self.placements.at(self.placements.presented(node)?)?;
        placement.clipped_rect.map(native_rect)
    }

    /// The positions, ascending, of the placements that show: those something of is in view, and
    /// those of the nodes that overlays show.
    pub(crate) fn shown(&self) -> Vec<usize> {
        let hit = |index: &usize| {
            self.hits.binary_search_by_key(index, |hit| hit.index).ok().map(|at| &self.hits[at])
        };
        let hides = |index: &usize| hit(index).is_some_and(|hit| hit.clipped_rect.is_none());
        let mut in_view: Vec<usize> = self.placements.in_view().to_vec();
        if !self.hits.is_empty() {
            in_view.retain(|index| !hides(index));
            in_view.extend(
                self.hits.iter().filter(|hit| hit.clipped_rect.is_some()).map(|hit| hit.index),
            );
            in_view.sort_unstable();
            in_view.dedup();
        }
        let mut shown = Vec::with_capacity(in_view.len());
        // Overlays stand behind the boxes of the page.
        let copied = in_view.iter().rev().map_while(|index| {
            let own = self.placements.local_at(*index).filter(|own| own.is_overlay)?;
            Some((own.owner_id, *index))
        });
        shown.extend(copied.filter_map(|(source, index)| {
            let source = source.filter(|source| self.placements.presented(*source) == Some(index));
            self.placements.index_of(source?)
        }));
        shown.append(&mut in_view);
        shown.sort_unstable();
        shown
    }

    /// Where the placement at `index` shows: where its overlay has a node that is shown by one.
    pub(crate) fn shown_at(&self, index: usize) -> Option<usize> {
        let own = self.placements.local_at(index)?;
        if own.is_overlay { Some(index) } else { self.placements.presented(own.id) }
    }

    fn target_at(&self, index: usize) -> Option<NativeGeometryTarget> {
        let own = self.placements.local_at(index)?;
        Some(NativeGeometryTarget {
            node: NativeId(self.names.node(&own)),
            generation: NativeId(own.generation),
            native_node: NativeId(own.id),
        })
    }

    fn target_of(&self, node: u64) -> Option<NativeGeometryTarget> {
        self.target_at(self.placements.index_of(node)?)
    }

    /// What the host calls the node.
    fn name_of(&self, node: u64) -> u64 {
        if !self.names.are_renamed() {
            return node;
        }
        let own = self.placements.index_of(node).and_then(|index| self.placements.local_at(index));
        own.map_or(node, |own| self.names.node(&own))
    }

    fn modal_scope(&self, index: usize) -> Option<NativeGeometryTarget> {
        self.target_at(self.names.modal(index)?)
    }

    /// Whether the host binds the node at `index`.
    fn is_bound(&self, index: usize) -> bool {
        self.placements.local_at(index).is_some_and(|own| self.names.is_bound(&own))
    }

    /// Where the placement at `index` is in the order of painting.
    fn paint_order(&self, index: usize) -> i64 {
        let rank = self.names.paint_rank(&self.placements, index);
        (i64::from(rank) << PAINT_RANK_SHIFT) + i64::try_from(index).unwrap_or(i64::MAX)
    }

    /// The placement at `index` in cells of the viewport.
    pub(crate) fn placement(&self, index: usize) -> Option<NativeGeometryPlacement> {
        let own = self.placements.local_at(index)?;
        let at = self.shown_at(index)?;
        let told = self.placements.at(at)?;
        Some(NativeGeometryPlacement {
            node: NativeId(self.names.node(&own)),
            generation: NativeId(own.generation),
            owner: own.owner_id.map(|owner| NativeId(self.name_of(owner))),
            native_node: NativeId(own.id),
            native_owner: own.owner_id.map(NativeId),
            rect: native_rect(told.rect),
            content_rect: native_rect(told.content_rect),
            clipped_rect: told.clipped_rect.map(native_rect),
            scroll_extent: NativeGeometrySize {
                width: told.scroll_extent.width,
                height: told.scroll_extent.height,
            },
            scroll_offset: NativeGeometryScroll {
                columns: told.scroll_offset.columns,
                rows: told.scroll_offset.rows,
            },
            visible: told.visible,
            is_overlay: own.is_overlay,
            z_index: own.z_index,
            source_order: u32::try_from(index).unwrap_or(u32::MAX),
            backdrop: self.names.is_backdrop(&own),
            modal_scope: self.modal_scope(index),
            visible_child_anchor: if own.is_overlay { None } else { self.anchor(own.id) },
            scroll_margin: scroll_margin(&own),
            scroll_padding: scroll_padding(&own),
            scroll_locked: scroll_locked(&own),
            pixel_box: self.pixel_box(index, at, &told),
        })
    }

    /// The child the scroll container `owner` shows first.
    fn anchor(&self, owner: u64) -> Option<NativeGeometryVisibleChildAnchor> {
        let anchors = self.placements.scroll_anchors();
        let at = anchors.binary_search_by_key(&owner, |anchor| anchor.owner_id).ok()?;
        let anchor = anchors.get(at)?;
        Some(NativeGeometryVisibleChildAnchor {
            child: self.target_of(anchor.child_id)?,
            intra_child_row: anchor.intra_child_row,
            viewport_row: anchor.viewport_row,
        })
    }

    /// Where the placement at `index`, shown at `at`, is drawn, told from its cells; `None` where
    /// it is drawn on them.
    fn pixel_box(
        &self,
        index: usize,
        at: usize,
        told: &LayoutPlacement,
    ) -> Option<NativeGeometryPixelBox> {
        let (cell_width, cell_height) = self.cell?;
        let cells = told.rect;
        let Some(exact) = self.placements.exact_at(at) else {
            return Some(NativeGeometryPixelBox {
                left: 0,
                top: self.below(index)?,
                width: cells.width.saturating_mul(cell_width),
                height: cells.height.saturating_mul(cell_height),
                cell_width,
                cell_height,
            });
        };
        let pixels = self.placements.units().pixel_rect(exact.rect);
        let from = |at: i32, cell: i32, size: u32| {
            at.saturating_sub(cell.saturating_mul(i32::try_from(size).unwrap_or(i32::MAX)))
        };
        Some(NativeGeometryPixelBox {
            left: from(pixels.x, cells.x, cell_width),
            top: from(pixels.y, cells.y, cell_height),
            width: pixels.width,
            height: pixels.height,
            cell_width,
            cell_height,
        })
    }

    /// The hit region over the placement at `index`, when what it stands for is bound.
    pub(crate) fn hit_region(&self, index: usize) -> Option<NativeGeometryHitRegion> {
        let own = self.placements.local_at(index)?;
        let Ends { target: target_index, owner: owner_index } = self.ends(index, &own)?;
        let shown = self.placements.at(self.shown_at(index)?)?;
        let clip_of = |index| self.placements.at(self.shown_at(index)?)?.clipped_rect;
        let target = self.target_at(target_index)?;
        let clip_rect = shown.clipped_rect.map(native_rect);
        let rect = hit_rect(&shown);
        Some(NativeGeometryHitRegion {
            target,
            owner: if self.is_bound(owner_index) { self.target_at(owner_index)? } else { target },
            rect,
            clip_rect,
            owner_span: if owner_index == index {
                clip_rect
            } else {
                clip_of(owner_index).map(native_rect)
            },
            // The place of a box has every scroll around it in it already.
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            parts: self.region_parts(target_index, rect, clip_rect),
            visible: shown.visible,
            paint_order: self.paint_order(index),
            backdrop: self.names.is_backdrop(&own),
            modal_scope: self.modal_scope(index).or_else(|| self.modal_scope(target_index)),
            pointer_events: NativePointerEvents::Auto,
            disabled: false,
            rounded_mask: self.masks.get(&index).cloned(),
        })
    }

    /// The positions of the placements that the hit region over the one at `index`, which is
    /// `own`, hits and belongs to; `None` when it has no region.
    fn ends(&self, index: usize, own: &LocalPlacement) -> Option<Ends> {
        let owner = own.owner_id.and_then(|owner| self.placements.index_of(owner));
        let target = if own.is_overlay { owner? } else { index };
        self.is_bound(target).then(|| Ends { target, owner: owner.unwrap_or(index) })
    }

    /// The parts of the inline element at `target`, relative to its box, when it is on several
    /// lines.
    fn inline_parts(&self, target: usize) -> Option<Arc<[InlineFragment]>> {
        self.placements.parts_at(self.shown_at(target)?).filter(|parts| parts.len() > 1)
    }

    /// The parts of the region over `rect` for the placement at `target`, when that is an inline
    /// element on several lines: those in the rows of its clip.
    fn region_parts(
        &self,
        target: usize,
        rect: NativeGeometryRect,
        clip: Option<NativeGeometryRect>,
    ) -> Option<Vec<NativeGeometryRect>> {
        let parts = self.inline_parts(target)?;
        let top = i64::from(rect.row);
        let clip = clip.unwrap_or(rect);
        let rows = i64::from(clip.row)..i64::from(clip.row) + i64::from(clip.height);
        let shown = |part: &&InlineFragment| {
            let start = top + i64::from(part.y);
            start < rows.end && start + i64::from(part.height) > rows.start
        };
        let mut parts: Vec<_> = parts.iter().filter(shown).filter_map(part_rect).collect();
        if parts.is_empty() {
            // Nothing of the element is in those rows; without parts all of them would be.
            parts.push(NativeGeometryRect { column: 0, row: 0, width: 0, height: 0 });
        }
        Some(parts)
    }

    /// The geometry without its entries, under `witness`.
    pub(crate) fn header(&self, witness: NativeGeometryWitness) -> NativeInteractionGeometry {
        NativeInteractionGeometry {
            geometry_hash: self.geometry_hash.clone(),
            witness,
            active_conditions: self.active_conditions.clone(),
            placements: Vec::new(),
            hit_regions: Vec::new(),
            packed: None,
        }
    }

    /// Every placement and hit region in cells of the viewport.
    pub(crate) fn to_native(&self, witness: NativeGeometryWitness) -> NativeInteractionGeometry {
        let all = 0..self.placements.len();
        NativeInteractionGeometry {
            placements: all.clone().filter_map(|index| self.placement(index)).collect(),
            hit_regions: all.filter_map(|index| self.hit_region(index)).collect(),
            ..self.header(witness)
        }
    }

    /// The object form, for tests that ask for no witness.
    #[cfg(test)]
    pub(crate) fn told(&self) -> NativeInteractionGeometry {
        self.to_native(NativeGeometryWitness {
            transaction: String::new(),
            session_generation: self.scope.session_generation.to_string(),
            scene_revision: String::new(),
            root_epoch: String::new(),
            columns: self.scope.columns,
            rows: self.scope.rows,
        })
    }

    /// The memory of the entries, which other geometries and the engine can share.
    pub(crate) fn entries_resident_bytes(&self) -> usize {
        let masks = self.masks.values().fold(0_usize, |total, mask| {
            total
                .saturating_add(size_of::<NativeGeometryMask>())
                .saturating_add(mask.data.capacity())
                .saturating_add(mask.shape_generation.capacity())
        });
        self.placements
            .resident_bytes()
            .saturating_add(self.names.resident_bytes())
            .saturating_add(size_of_val(&*self.half_rows))
            .saturating_add(size_of_val(&*self.hits))
            .saturating_add(masks)
    }

    /// What `fresh`, a geometry of the same layout put together from nothing, has otherwise.
    pub(crate) fn stale_part(&self, fresh: &Self) -> Option<&'static str> {
        if self.geometry_hash != fresh.geometry_hash {
            Some("geometry hash")
        } else if self.active_conditions != fresh.active_conditions {
            Some("active conditions")
        } else if self.scope != fresh.scope {
            Some("scope")
        } else if self.placements != fresh.placements {
            Some("placements")
        } else if !self.names.are_those_of(&fresh.names) {
            Some("names")
        } else if self.cell != fresh.cell || self.half_rows != fresh.half_rows {
            Some("half rows")
        } else if self.hits != fresh.hits {
            Some("drawn boxes")
        } else {
            None
        }
    }
}

/// The placements a hit region stands between, by position.
#[derive(Clone, Copy)]
struct Ends {
    target: usize,
    owner: usize,
}

const fn native_rect(rect: LayoutRect) -> NativeGeometryRect {
    NativeGeometryRect { column: rect.x, row: rect.y, width: rect.width, height: rect.height }
}

/// The cells a pointer finds a node in before clipping: its box, and its text past the right and
/// the bottom edge of that.
fn hit_rect(placement: &LayoutPlacement) -> NativeGeometryRect {
    let (rect, content) = (placement.rect, placement.content_rect);
    if content.width == 0 || content.height == 0 {
        return native_rect(rect);
    }
    let reaching = |start: i32, size: u32, content: i32, content_size: u32| {
        let past =
            i64::from(content) + i64::from(content_size) - i64::from(start) - i64::from(size);
        size.saturating_add(u32::try_from(past.max(0)).unwrap_or(u32::MAX))
    };
    NativeGeometryRect {
        width: reaching(rect.x, rect.width, content.x, content.width),
        height: reaching(rect.y, rect.height, content.y, content.height),
        ..native_rect(rect)
    }
}

fn part_rect(part: &InlineFragment) -> Option<NativeGeometryRect> {
    Some(NativeGeometryRect {
        column: i32::try_from(part.x).ok()?,
        row: i32::try_from(part.y).ok()?,
        width: part.width,
        height: part.height,
    })
}

fn scroll_margin(placement: &LocalPlacement) -> Option<NativeGeometrySides> {
    let margin = placement.scroll_style.margin;
    (margin != LayoutScrollMargin::default()).then(|| NativeGeometrySides {
        top: margin.top.into(),
        right: margin.right.into(),
        bottom: margin.bottom.into(),
        left: margin.left.into(),
    })
}

fn scroll_padding(placement: &LocalPlacement) -> Option<NativeGeometrySides> {
    let padding = placement.scroll_style.padding;
    (padding != LayoutScrollPadding::default()).then(|| NativeGeometrySides {
        top: padding.top.into(),
        right: padding.right.into(),
        bottom: padding.bottom.into(),
        left: padding.left.into(),
    })
}

fn scroll_locked(placement: &LocalPlacement) -> Option<NativeGeometryAxes> {
    let (axes, user) = (placement.scroll_axes, placement.user_scroll_axes);
    let (extent, port) = (placement.scroll_extent, placement.content_rect);
    let locked = NativeGeometryAxes {
        columns: axes.columns && !user.columns && extent.width > port.width,
        rows: axes.rows && !user.rows && extent.height > port.height,
    };
    (locked.columns || locked.rows).then_some(locked)
}
