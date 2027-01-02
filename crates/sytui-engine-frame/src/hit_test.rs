//! Hit-test index: ordered regions with scroll, clip and pointer-event policy, resolved per point.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::HostHandle;

use crate::{EngineError, EngineResult, VisitStage, count_visits};

mod geometry;
mod store;

use crate::{InteractionRect, MAX_HIT_REGIONS};
use geometry::{
    approach, contains, distance_to, has_area, has_queryable_area, in_parts, is_higher,
    keep_nearest, region_allowed, shown_rect, visible_rect, with_slop,
};
use store::RegionStore;

/// A quantized scroll translation applied to a region before clipping.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollOffset {
    /// Horizontal scroll displacement.
    pub column: i64,
    /// Vertical scroll displacement.
    pub row: i64,
}

impl ScrollOffset {
    /// Creates a scroll translation.
    #[must_use]
    pub const fn new(column: i64, row: i64) -> Self {
        Self { column, row }
    }
}

/// The visual layer used to resolve overlapping hit regions.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
pub enum VisualLayer {
    /// Ordinary application content.
    #[default]
    Content,
    /// Persistent chrome above content.
    Chrome,
    /// A transient popover above chrome.
    Popover,
    /// A modal surface above popovers.
    Modal,
    /// System-owned UI above every application layer.
    System,
}

impl VisualLayer {
    /// Returns the stable layer rank used for hit ordering.
    #[must_use]
    pub const fn rank(self) -> u8 {
        match self {
            Self::Content => 0,
            Self::Chrome => 1,
            Self::Popover => 2,
            Self::Modal => 3,
            Self::System => 4,
        }
    }
}

/// Whether a region participates in pointer hit testing.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PointerEvents {
    /// The region can receive pointer input.
    #[default]
    Auto,
    /// The region is transparent to pointer input.
    None,
}

/// Where a region is visible, in 256ths of a cell from the top left corner of the viewport.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ExactArea {
    /// The left edge.
    pub left: i64,
    /// The top edge.
    pub top: i64,
    /// The first point past the right edge.
    pub right: i64,
    /// The first point past the bottom edge.
    pub bottom: i64,
}

impl ExactArea {
    /// Whether the area holds a point: a column and a row, each with the 256ths past its start.
    fn contains(self, column: (i64, u8), row: (i64, u8)) -> bool {
        let at = |(cell, offset): (i64, u8)| cell.saturating_mul(256) + i64::from(offset);
        (self.left..self.right).contains(&at(column)) && (self.top..self.bottom).contains(&at(row))
    }

    /// Whether the area fills less than half of the cell at `column`, `row`, across or down.
    fn is_thin_in(self, column: i64, row: i64) -> bool {
        let filled = |cell: i64, first: i64, end: i64| {
            let start = cell.saturating_mul(256);
            end.min(start.saturating_add(256)) - first.max(start)
        };
        filled(column, self.left, self.right) < 128 || filled(row, self.top, self.bottom) < 128
    }
}

/// One retained region admitted to the native hit map.
#[derive(Clone, Debug, Eq, PartialEq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
pub struct HitRegion {
    /// The generation-checked node that receives the event.
    pub target: HostHandle,
    /// The generation-checked semantic owner for the event route.
    pub owner: HostHandle,
    /// The un-clipped region geometry.
    pub rect: InteractionRect,
    /// An optional clipping rectangle in viewport coordinates.
    pub clip_rect: Option<InteractionRect>,
    /// An optional owner span in viewport coordinates.
    pub owner_span: Option<InteractionRect>,
    /// The rectangles an inline element on several lines covers, relative to `rect`, which spans
    /// them all. A point between them is outside the region.
    pub parts: Option<Vec<InteractionRect>>,
    /// An optional scroll translation applied before clipping.
    pub scroll_offset: Option<ScrollOffset>,
    /// The visual layer used for overlap resolution.
    pub layer: VisualLayer,
    /// Final paint traversal order within a layer.
    pub paint_order: u64,
    /// Whether the region is currently visible.
    pub visible: bool,
    /// Pointer participation for this region.
    pub pointer_events: PointerEvents,
    /// Disabled regions never receive pointer input.
    pub disabled: bool,
    /// The modal scope that owns this region, if any.
    pub modal_scope: Option<HostHandle>,
    /// A backdrop remains eligible while its modal scope is active.
    pub modal_backdrop: bool,
    /// The region belongs to an actionable element: a press there starts no text selection.
    pub actionable: bool,
    /// Optional exact rounded coverage used after the rectangular clip test.
    pub rounded_mask: Option<crate::CrossPlaneClipMask>,
    /// An optional hit area, in viewport coordinates, larger than the visible region. A point
    /// inside it and outside the region hits this region only when no region whose visible
    /// bounds contain the point outranks it.
    pub slop: Option<InteractionRect>,
    /// The visible part of a box that does not start and end at cell edges.
    pub exact: Option<ExactArea>,
}

impl HitRegion {
    /// Creates an enabled, visible content region with no clipping.
    #[must_use]
    pub fn new(target: HostHandle, owner: HostHandle, rect: InteractionRect) -> Self {
        Self {
            target,
            owner,
            rect,
            clip_rect: None,
            owner_span: None,
            parts: None,
            scroll_offset: None,
            layer: VisualLayer::Content,
            paint_order: 0,
            visible: true,
            pointer_events: PointerEvents::Auto,
            disabled: false,
            modal_scope: None,
            modal_backdrop: false,
            actionable: false,
            rounded_mask: None,
            slop: None,
            exact: None,
        }
    }

    /// Returns the visible rectangle: the region translated by its scroll offset and clipped.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge overflows.
    pub fn visible_bounds(&self) -> EngineResult<InteractionRect> {
        visible_rect(self)
    }

    /// Returns the hit area grown to at least `columns` by `rows` cells around the region, split evenly
    /// (the odd cell goes right and down) and clipped to `bounds`, the visible rectangle of the
    /// region's parent; store it in [`HitRegion::slop`].
    ///
    /// # Errors
    ///
    /// Returns an error when an edge overflows.
    pub fn hit_slop_area(
        &self,
        columns: u32,
        rows: u32,
        bounds: InteractionRect,
    ) -> EngineResult<InteractionRect> {
        let extra_columns = columns.saturating_sub(self.rect.width);
        let extra_rows = rows.saturating_sub(self.rect.height);
        let (left, top) = (extra_columns / 2, extra_rows / 2);
        let grown = InteractionRect::new(
            self.rect
                .column
                .checked_sub(i64::from(left))
                .ok_or_else(|| EngineError::invalid_input("hit slop left edge overflows"))?,
            self.rect
                .row
                .checked_sub(i64::from(top))
                .ok_or_else(|| EngineError::invalid_input("hit slop top edge overflows"))?,
            self.rect.width.saturating_add(extra_columns),
            self.rect.height.saturating_add(extra_rows),
        );
        crate::intersect_interaction_rects(grown, bounds)
    }

    fn validate(&self) -> EngineResult<()> {
        self.rect.validate()?;
        if let Some(clip_rect) = self.clip_rect {
            clip_rect.validate()?;
        }
        if let Some(owner_span) = self.owner_span {
            owner_span.validate()?;
        }
        if let Some(slop) = self.slop {
            slop.validate()?;
        }
        for part in self.parts.iter().flatten() {
            part.validate()?;
        }
        if let Some(mask) = &self.rounded_mask {
            mask.bounds().validate().map_err(|error| {
                EngineError::invalid_input(format!("rounded hit mask is invalid: {error}"))
            })?;
        }
        if let Some(offset) = self.scroll_offset {
            self.rect.column.checked_sub(offset.column).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle horizontal scroll overflows")
            })?;
            self.rect.row.checked_sub(offset.row).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle vertical scroll overflows")
            })?;
        }
        Ok(())
    }
}

/// The result of resolving one terminal-cell coordinate.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HitTestResult {
    target: HostHandle,
    owner: HostHandle,
    column: i64,
    /// The column of the text shown there; another one where the terminal shows it turned.
    text_column: i64,
    row: i64,
    visible_rect: InteractionRect,
    layer: VisualLayer,
    paint_order: u64,
    captured: bool,
    actionable: bool,
    /// Whether the cell under the pointer shows selectable text; `true` until a frame says otherwise.
    selectable_text: bool,
}

impl HitTestResult {
    /// Returns the target node.
    #[must_use]
    pub const fn target(&self) -> HostHandle {
        self.target
    }

    /// Returns the semantic owner node.
    #[must_use]
    pub const fn owner(&self) -> HostHandle {
        self.owner
    }

    /// Returns the queried column.
    #[must_use]
    pub const fn column(&self) -> i64 {
        self.column
    }

    /// Returns the column of the text shown at the queried column.
    #[must_use]
    pub const fn text_column(&self) -> i64 {
        self.text_column
    }

    /// Records that the text the hit was looked up by is shown at `column`.
    #[must_use]
    pub const fn shown_at(mut self, column: i64) -> Self {
        self.column = column;
        self
    }

    /// Returns the queried row.
    #[must_use]
    pub const fn row(&self) -> i64 {
        self.row
    }

    /// Returns the row of the region's cells the queried row stands for: the nearest one, where
    /// the region is drawn a part of a row off its cells.
    #[must_use]
    pub fn cell_row(&self) -> i64 {
        let InteractionRect { row, height, .. } = self.visible_rect;
        self.row.clamp(row, row.saturating_add(i64::from(height.max(1)) - 1))
    }

    /// Returns the visible, clipped region that matched.
    #[must_use]
    pub const fn visible_rect(&self) -> InteractionRect {
        self.visible_rect
    }

    /// Returns the visual layer of the matching region.
    #[must_use]
    pub const fn layer(&self) -> VisualLayer {
        self.layer
    }

    /// Returns the final paint order of the matching region.
    #[must_use]
    pub const fn paint_order(&self) -> u64 {
        self.paint_order
    }

    /// Returns whether pointer capture selected this target instead of the
    /// topmost region at the queried coordinate.
    #[must_use]
    pub const fn captured(&self) -> bool {
        self.captured
    }

    /// Returns whether the matched region belongs to an actionable element
    /// (one that owns a callback, or is inside one that does).
    #[must_use]
    pub const fn actionable(&self) -> bool {
        self.actionable
    }

    /// Returns whether a primary press at this hit may start text selection:
    /// only on selectable text, and never inside an actionable element.
    #[must_use]
    pub const fn selection_start_allowed(&self) -> bool {
        !self.actionable && self.selectable_text
    }

    /// Records whether the cell under the pointer shows selectable text, as the
    /// committed frame reports it.
    #[must_use]
    pub const fn with_selectable_text(mut self, selectable_text: bool) -> Self {
        self.selectable_text = selectable_text;
        self
    }
}

/// A bounded, atomically replaceable retained hit-test index.
#[derive(Clone, Debug)]
pub struct HitTestIndex {
    /// Shared with every clone of the index, so a commit snapshot costs one pointer.
    regions: RegionStore,
    captures: BTreeMap<u64, HostHandle>,
    active_modal_scope: Option<HostHandle>,
    max_regions: usize,
}

impl Default for HitTestIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl HitTestIndex {
    /// Creates an index with the protocol-independent default region bound.
    #[must_use]
    pub fn new() -> Self {
        Self::with_max_regions(MAX_HIT_REGIONS)
    }

    /// Creates an index with an explicit bounded region capacity.
    ///
    /// Capacities are clamped to one and [`MAX_HIT_REGIONS`] so callers cannot
    /// accidentally request an unbounded allocation.
    #[must_use]
    pub fn with_max_regions(max_regions: usize) -> Self {
        Self {
            regions: RegionStore::default(),
            captures: BTreeMap::new(),
            active_modal_scope: None,
            max_regions: max_regions.clamp(1, MAX_HIT_REGIONS),
        }
    }

    /// Returns the number of currently indexed regions.
    #[must_use]
    pub fn region_count(&self) -> usize {
        self.regions.len()
    }

    /// Replaces all regions atomically after validating geometry and bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a region is invalid or the region bound is exceeded.
    pub fn replace(&mut self, regions: &[HitRegion]) -> EngineResult<bool> {
        self.replace_owned(regions.to_vec())
    }

    /// [`Self::replace`] taking the regions, so none is copied.
    ///
    /// # Errors
    ///
    /// Returns an error when a region is invalid or the region bound is exceeded.
    pub fn replace_owned(&mut self, regions: Vec<HitRegion>) -> EngineResult<bool> {
        self.ensure_region_limit(regions.len())?;
        for region in &regions {
            region.validate()?;
        }
        self.regions = RegionStore::from_vec(regions);
        self.prune_captures();
        Ok(true)
    }

    /// The region at `index` in retained order.
    #[must_use]
    pub fn region(&self, index: usize) -> Option<&HitRegion> {
        self.regions.get(index)
    }

    /// Whether a region has an [`ExactArea`].
    #[must_use]
    pub fn has_exact(&self) -> bool {
        self.regions.iter().any(|region| region.exact.is_some())
    }

    /// Swaps the regions at the given retained positions, and all from the position of `tail` on,
    /// leaving every other region and its position alone, after validating only the swapped ones.
    ///
    /// # Errors
    ///
    /// Returns an error when a position is absent, a region is invalid or the region bound is
    /// exceeded; nothing changes.
    pub fn edit(
        &mut self,
        updates: Vec<(usize, HitRegion)>,
        tail: Option<(usize, Vec<HitRegion>)>,
    ) -> EngineResult<()> {
        let replaces_tail = tail.is_some();
        let kept = tail.as_ref().map_or(self.regions.len(), |(kept, _)| *kept);
        if kept > self.regions.len() || updates.iter().any(|(index, _)| *index >= kept) {
            return Err(EngineError::invalid_input(
                "hit region replacement is absent from the retained index",
            ));
        }
        for (_, region) in &updates {
            region.validate()?;
        }
        if let Some((kept, tail)) = tail {
            self.ensure_region_limit(kept + tail.len())?;
            for region in &tail {
                region.validate()?;
            }
            self.regions.replace_from(kept, tail);
        }
        self.regions.replace_at(updates);
        if replaces_tail {
            self.prune_captures();
        }
        Ok(())
    }

    fn ensure_region_limit(&self, count: usize) -> EngineResult<()> {
        if count <= self.max_regions {
            return Ok(());
        }
        Err(EngineError::invalid_input(format!(
            "hit region limit exceeded: at most {} regions",
            self.max_regions
        )))
    }

    /// Replaces rounded masks for existing region indices in one bounded pass.
    ///
    /// # Errors
    ///
    /// Returns an error when the replacement exceeds the region bound, a
    /// region is duplicated or absent, or a mask is invalid.
    pub fn replace_rounded_masks(
        &mut self,
        masks: &[(usize, crate::CrossPlaneClipMask)],
    ) -> EngineResult<bool> {
        if masks.len() > self.max_regions {
            return Err(EngineError::invalid_input(format!(
                "rounded hit mask limit exceeded: at most {} replacements",
                self.max_regions
            )));
        }

        let mut by_region: Vec<_> = masks.iter().map(|(index, mask)| (*index, mask)).collect();
        if by_region.is_empty() {
            return Ok(true);
        }

        by_region.sort_unstable_by_key(|(index, _)| *index);
        if by_region.windows(2).any(|pair| pair[0].0 == pair[1].0) {
            return Err(EngineError::invalid_input("rounded hit mask regions must be unique"));
        }
        if by_region.iter().any(|(index, _)| *index >= self.regions.len()) {
            return Err(EngineError::invalid_input(
                "rounded hit mask region is absent from the retained index",
            ));
        }
        for (_, mask) in &by_region {
            mask.bounds().validate().map_err(|error| {
                EngineError::invalid_input(format!("rounded hit mask is invalid: {error}"))
            })?;
        }

        for (index, mask) in by_region {
            let Some(region) = self.regions.region_mut(index) else {
                return Err(EngineError::invalid_input(
                    "rounded hit mask region is absent from the retained index",
                ));
            };
            region.rounded_mask = Some(mask.clone());
        }
        self.prune_captures();
        Ok(true)
    }

    /// Returns the active modal scope, if a modal surface gates background UI.
    #[must_use]
    pub const fn active_modal_scope(&self) -> Option<HostHandle> {
        self.active_modal_scope
    }

    /// Sets the active modal scope. Regions outside this scope are ignored.
    pub fn set_modal_scope(&mut self, scope: Option<HostHandle>) {
        self.active_modal_scope = scope;
        self.prune_captures();
    }

    /// Captures one pointer/contact to a generation-checked target.
    ///
    /// # Errors
    ///
    /// Returns an error when `pointer_id` is zero or `target` is not a visible,
    /// enabled hit target in the active modal scope.
    pub fn capture(&mut self, pointer_id: u64, target: HostHandle) -> EngineResult<()> {
        if pointer_id == 0 {
            return Err(EngineError::invalid_input("pointer capture identifier must be non-zero"));
        }
        if !self.capture_target_allowed(target) {
            return Err(EngineError::invalid_input("pointer capture target is not eligible"));
        }
        if !self.captures.contains_key(&pointer_id) && self.captures.len() >= self.max_regions {
            return Err(EngineError::invalid_input("pointer capture limit exceeded"));
        }
        self.captures.insert(pointer_id, target);
        Ok(())
    }

    /// Returns a captured target without making it eligible by itself.
    #[must_use]
    pub fn captured(&self, pointer_id: u64) -> Option<HostHandle> {
        self.captures.get(&pointer_id).copied()
    }

    /// Releases one pointer/contact capture and returns the previous target.
    pub fn release_capture(&mut self, pointer_id: u64) -> Option<HostHandle> {
        self.captures.remove(&pointer_id)
    }

    /// Releases every capture held by one generation-checked target.
    pub fn release_target(&mut self, target: HostHandle) {
        self.captures.retain(|_, captured| *captured != target);
    }

    /// Removes regions, modal scope and captures owned by any listed node ID.
    pub fn remove_nodes(&mut self, node_ids: &BTreeSet<sytui_protocol::NodeId>) {
        count_visits(VisitStage::HitRegions, self.regions.len());
        self.regions.retain(|region| {
            !node_ids.contains(&region.target.node())
                && !node_ids.contains(&region.owner.node())
                && !region.modal_scope.is_some_and(|scope| node_ids.contains(&scope.node()))
        });
        self.captures.retain(|_, target| !node_ids.contains(&target.node()));
        if self.active_modal_scope.is_some_and(|scope| node_ids.contains(&scope.node())) {
            self.active_modal_scope = None;
        }
    }

    /// Resolves a terminal-cell coordinate using clipping, scope and paint
    /// order: as in a browser, the topmost region takes the point, whether or not it or anything
    /// around it handles it. Captures are intentionally exposed separately so callers can
    /// apply their own pointer lifecycle policy before dispatch.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates are negative or the index is invalid.
    pub fn hit_test(&self, column: i64, row: i64) -> EngineResult<Option<HitTestResult>> {
        self.hit_test_within(column, row, (0, 0))
    }

    /// [`Self::hit_test`] for a pointer whose position inside the cell is known, in 256ths from
    /// its left and top edges, zero meaning unknown. It decides between equally near slop areas,
    /// and whether the point is on a region with an [`ExactArea`].
    ///
    /// A pointer known only to the cell cannot tell a hairline from what is around it, so a region
    /// that is not actionable and fills less than half of the cell across or down takes it only
    /// where nothing fills it.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates are negative or the index is invalid.
    pub fn hit_test_within(
        &self,
        column: i64,
        row: i64,
        (offset_column, offset_row): (u8, u8),
    ) -> EngineResult<Option<HitTestResult>> {
        if column < 0 || row < 0 {
            return Err(EngineError::invalid_input(
                "hit-test coordinates must be non-negative integers",
            ));
        }
        let mut selected: Option<HitTestResult> = None;
        let mut sliver: Option<HitTestResult> = None;
        let mut slop: Option<((i64, i64), HitTestResult)> = None;
        let in_cell = (offset_column, offset_row) != (0, 0);
        for region in self.regions.iter() {
            if !self.region_allowed(region) {
                continue;
            }
            // A pointer known only to the cell takes no cell from the neighbour that fills it.
            let visible_rect = if in_cell { shown_rect(region) } else { visible_rect(region) }?;
            if !has_area(visible_rect) {
                continue;
            }
            // A box that ends inside a cell is hit where it is drawn, when the pointer says so.
            let inside = match region.exact.filter(|_| in_cell) {
                Some(exact) => exact.contains((column, offset_column), (row, offset_row)),
                None if sytui_engine_core::has_fault(8) && visible_rect != region.rect => {
                    contains(visible_rect, column, row + 1)
                }
                None => contains(visible_rect, column, row),
            };
            if !inside {
                if let Some(area) = region.slop
                    && contains(area, column, row)
                {
                    let candidate = HitTestResult {
                        target: region.target,
                        owner: region.owner,
                        column,
                        text_column: column,
                        row,
                        visible_rect,
                        layer: region.layer,
                        paint_order: region.paint_order,
                        captured: false,
                        actionable: region.actionable,
                        selectable_text: true,
                    };
                    let distance = (
                        distance_to(visible_rect, column, row),
                        approach(visible_rect, column, row, offset_column, offset_row),
                    );
                    keep_nearest(&mut slop, distance, &candidate);
                }
                continue;
            }
            if !in_parts(region, column, row) {
                continue;
            }
            if let Some(mask) = &region.rounded_mask {
                let (Ok(column), Ok(row)) = (i32::try_from(column), i32::try_from(row)) else {
                    continue;
                };
                if !mask.contains_at(column, row) {
                    continue;
                }
            }
            let candidate = HitTestResult {
                target: region.target,
                owner: region.owner,
                column,
                text_column: column,
                row,
                visible_rect,
                layer: region.layer,
                paint_order: region.paint_order,
                captured: false,
                actionable: region.actionable,
                selectable_text: true,
            };
            let thin = !in_cell
                && !region.actionable
                && region.exact.is_some_and(|exact| exact.is_thin_in(column, row));
            let best = if thin { &mut sliver } else { &mut selected };
            if best.as_ref().is_none_or(|current| is_higher(&candidate, current)) {
                *best = Some(candidate);
            }
        }
        // Visible bounds first, slop second: a slop area only takes the point from a region
        // painted behind its control that contains the whole control (its container).
        Ok(with_slop(selected, slop.map(|(_, hit)| hit)).or(sliver))
    }

    /// Resolves a pointer coordinate, honoring an eligible capture before
    /// applying modal scope, clipping, masks, and paint order.
    ///
    /// # Errors
    ///
    /// Returns an error when an uncaptured query uses negative coordinates or
    /// retained geometry cannot be resolved.
    pub fn resolve_pointer_hit(
        &self,
        pointer_id: u64,
        column: i64,
        row: i64,
        offset: (u8, u8),
    ) -> EngineResult<Option<HitTestResult>> {
        if pointer_id != 0
            && let Some(target) = self.captured(pointer_id)
        {
            let mut selected = None;
            for region in self
                .regions
                .iter()
                .filter(|region| region.target == target && self.region_allowed(region))
            {
                let Ok(visible_rect) = shown_rect(region) else {
                    continue;
                };
                if !has_queryable_area(visible_rect) {
                    continue;
                }
                let candidate = HitTestResult {
                    target: region.target,
                    owner: region.owner,
                    column,
                    text_column: column,
                    row,
                    visible_rect,
                    layer: region.layer,
                    paint_order: region.paint_order,
                    captured: true,
                    actionable: region.actionable,
                    selectable_text: true,
                };
                if selected.as_ref().is_none_or(|current| is_higher(&candidate, current)) {
                    selected = Some(candidate);
                }
            }
            if selected.is_some() {
                return Ok(selected);
            }
        }
        self.hit_test_within(column, row, offset)
    }

    fn region_allowed(&self, region: &HitRegion) -> bool {
        region_allowed(self.active_modal_scope, region)
    }

    fn capture_target_allowed(&self, target: HostHandle) -> bool {
        self.regions.iter().any(|region| {
            region.target == target
                && self.region_allowed(region)
                && shown_rect(region).is_ok_and(has_queryable_area)
        })
    }

    fn prune_captures(&mut self) {
        let active_modal_scope = self.active_modal_scope;
        let regions = &self.regions;
        self.captures.retain(|_, target| {
            regions.iter().any(|region| {
                region.target == *target
                    && region_allowed(active_modal_scope, region)
                    && shown_rect(region).is_ok_and(has_queryable_area)
            })
        });
    }
}
