//! Hit-test index: ordered regions with scroll, clip and pointer-event policy, resolved per point.

use std::collections::BTreeMap;

use sytui_protocol::HostHandle;

use crate::{EngineError, EngineResult};

use crate::{InteractionRect, MAX_HIT_REGIONS};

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
    /// The region belongs to an actionable element; it captures the pointer
    /// while decorative regions above it pass the pointer through.
    pub actionable: bool,
    /// Optional exact rounded coverage used after the rectangular clip test.
    pub rounded_mask: Option<crate::CrossPlaneClipMask>,
    /// An optional hit area, in viewport coordinates, larger than the visible region. A point
    /// inside it and outside the region hits this region only when no region whose visible
    /// bounds contain the point outranks it.
    pub slop: Option<InteractionRect>,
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
        }
    }

    /// Restrict this region to one resolved cross-plane visibility result.
    #[must_use]
    pub fn with_cross_plane_visibility(mut self, visibility: crate::CrossPlaneClipResult) -> Self {
        self.clip_rect = visibility.visible_bounds().map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        });
        self.rounded_mask = None;
        self.visible = visibility.is_visible() && !visibility.requires_mask();
        self
    }

    /// Restrict this region to an exact rounded-aware cross-plane token.
    #[must_use]
    pub fn with_cross_plane_clip_visibility(
        mut self,
        visibility: &crate::CrossPlaneClipVisibility,
    ) -> Self {
        self.clip_rect = visibility.hit_bounds();
        self.rounded_mask = visibility.mask().cloned();
        self.visible = visibility.is_visible()
            && self.rounded_mask.as_ref().is_none_or(|mask| {
                Some(mask.bounds()) == visibility.visible_bounds()
                    && (!visibility.requires_mask()
                        || mask.shape_generation() == visibility.shape_generation())
            });
        self
    }

    /// Restrict this region to one typed logical-cell visibility result.
    #[must_use]
    pub fn with_logical_visibility(
        mut self,
        visibility: crate::CrossPlaneLogicalVisibility,
    ) -> Self {
        self.clip_rect = visibility.visible_bounds().map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        });
        self.rounded_mask = None;
        self.visible = visibility.is_visible() && !visibility.requires_mask();
        self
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

    /// Returns the queried row.
    #[must_use]
    pub const fn row(&self) -> i64 {
        self.row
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
    /// (one that owns a callback), which captures the pointer.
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
    regions: Vec<HitRegion>,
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
            regions: Vec::new(),
            captures: BTreeMap::new(),
            active_modal_scope: None,
            max_regions: max_regions.clamp(1, MAX_HIT_REGIONS),
        }
    }

    /// Returns the configured region capacity.
    #[must_use]
    pub const fn max_regions(&self) -> usize {
        self.max_regions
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
        if regions.len() > self.max_regions {
            return Err(EngineError::invalid_input(format!(
                "hit region limit exceeded: at most {} regions",
                self.max_regions
            )));
        }
        let mut checked = Vec::with_capacity(regions.len());
        for region in regions {
            region.validate()?;
            checked.push(region.clone());
        }
        self.regions = checked;
        self.prune_captures();
        Ok(true)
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

        let mut by_region = Vec::with_capacity(masks.len());
        for (index, mask) in masks {
            by_region.push((*index, mask));
        }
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

        let mut regions = self.regions.clone();
        for (index, mask) in by_region {
            let Some(region) = regions.get_mut(index) else {
                return Err(EngineError::invalid_input(
                    "rounded hit mask region is absent from the retained index",
                ));
            };
            region.rounded_mask = Some(mask.clone());
        }
        self.regions = regions;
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
    pub fn remove_nodes(&mut self, node_ids: &[sytui_protocol::NodeId]) {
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
    /// order. Captures are intentionally exposed separately so callers can
    /// apply their own pointer lifecycle policy before dispatch.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates are negative or the index is invalid.
    pub fn hit_test(&self, column: i64, row: i64) -> EngineResult<Option<HitTestResult>> {
        if column < 0 || row < 0 {
            return Err(EngineError::invalid_input(
                "hit-test coordinates must be non-negative integers",
            ));
        }
        let mut selected: Option<HitTestResult> = None;
        let mut selected_actionable: Option<HitTestResult> = None;
        let mut slop: Option<(i64, HitTestResult)> = None;
        let mut slop_actionable: Option<(i64, HitTestResult)> = None;
        for region in &self.regions {
            if !self.region_allowed(region) {
                continue;
            }
            let visible_rect = visible_rect(region)?;
            if !has_area(visible_rect) {
                continue;
            }
            if !contains(visible_rect, column, row) {
                if let Some(area) = region.slop
                    && contains(area, column, row)
                {
                    let candidate = HitTestResult {
                        target: region.target,
                        owner: region.owner,
                        column,
                        row,
                        visible_rect,
                        layer: region.layer,
                        paint_order: region.paint_order,
                        captured: false,
                        actionable: region.actionable,
                        selectable_text: true,
                    };
                    let distance = distance_to(visible_rect, column, row);
                    keep_nearest(&mut slop, distance, &candidate);
                    if region.actionable {
                        keep_nearest(&mut slop_actionable, distance, &candidate);
                    }
                }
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
                row,
                visible_rect,
                layer: region.layer,
                paint_order: region.paint_order,
                captured: false,
                actionable: region.actionable,
                selectable_text: true,
            };
            if region.actionable
                && selected_actionable.as_ref().is_none_or(|current| is_higher(&candidate, current))
            {
                selected_actionable = Some(candidate.clone());
            }
            if selected.as_ref().is_none_or(|current| is_higher(&candidate, current)) {
                selected = Some(candidate);
            }
        }
        // Visible bounds first, slop second: a slop area only takes the point from a region
        // painted behind its control that contains the whole control (its container).
        selected = with_slop(selected, slop.map(|(_, hit)| hit));
        selected_actionable = with_slop(selected_actionable, slop_actionable.map(|(_, hit)| hit));
        // A decorative region passes the pointer through to an actionable
        // region beneath it in the same layer; a higher layer (modal backdrop,
        // popover) still blocks everything below.
        Ok(match (selected, selected_actionable) {
            (Some(top), Some(actionable)) if !top.actionable && top.layer == actionable.layer => {
                Some(actionable)
            }
            (top, _) => top,
        })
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
                let Ok(visible_rect) = visible_rect(region) else {
                    continue;
                };
                if !has_queryable_area(visible_rect) {
                    continue;
                }
                let candidate = HitTestResult {
                    target: region.target,
                    owner: region.owner,
                    column,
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
        self.hit_test(column, row)
    }

    fn region_allowed(&self, region: &HitRegion) -> bool {
        region_allowed(self.active_modal_scope, region)
    }

    fn capture_target_allowed(&self, target: HostHandle) -> bool {
        self.regions.iter().any(|region| {
            region.target == target
                && self.region_allowed(region)
                && visible_rect(region).is_ok_and(has_queryable_area)
        })
    }

    fn prune_captures(&mut self) {
        let active_modal_scope = self.active_modal_scope;
        let regions = &self.regions;
        self.captures.retain(|_, target| {
            regions.iter().any(|region| {
                region.target == *target
                    && region_allowed(active_modal_scope, region)
                    && visible_rect(region).is_ok_and(has_queryable_area)
            })
        });
    }
}

fn region_allowed(active_modal_scope: Option<HostHandle>, region: &HitRegion) -> bool {
    if !region.visible || region.disabled || region.pointer_events == PointerEvents::None {
        return false;
    }
    match (active_modal_scope, region.modal_scope) {
        (None, None) => !region.modal_backdrop,
        (None, Some(_)) => false,
        (Some(active), Some(scope)) => active == scope,
        (Some(_), None) => region.modal_backdrop,
    }
}

fn has_area(rect: InteractionRect) -> bool {
    rect.width > 0 && rect.height > 0
}

/// Squared distance from a cell to a rectangle, with a row counted as two columns.
fn distance_to(rect: InteractionRect, column: i64, row: i64) -> i64 {
    let gap = |start: i64, extent: u32, at: i64| {
        (start - at).max(at - (start + i64::from(extent) - 1)).max(0)
    };
    let dx = gap(rect.column, rect.width, column);
    let dy = 2 * gap(rect.row, rect.height, row);
    dx.saturating_mul(dx).saturating_add(dy.saturating_mul(dy))
}

fn keep_nearest(best: &mut Option<(i64, HitTestResult)>, distance: i64, candidate: &HitTestResult) {
    let better = best.as_ref().is_none_or(|(held, hit)| {
        distance < *held || (distance == *held && is_higher(candidate, hit))
    });
    if better {
        *best = Some((distance, candidate.clone()));
    }
}

fn with_slop(visible: Option<HitTestResult>, slop: Option<HitTestResult>) -> Option<HitTestResult> {
    match (visible, slop) {
        (Some(visible), Some(slop))
            if !(is_higher(&slop, &visible) && covers(visible.visible_rect, slop.visible_rect)) =>
        {
            Some(visible)
        }
        (_, Some(slop)) => Some(slop),
        (visible, None) => visible,
    }
}

fn covers(outer: InteractionRect, inner: InteractionRect) -> bool {
    let (Ok(outer_right), Ok(outer_bottom), Ok(inner_right), Ok(inner_bottom)) =
        (outer.right(), outer.bottom(), inner.right(), inner.bottom())
    else {
        return false;
    };
    outer.column <= inner.column
        && outer.row <= inner.row
        && outer_right >= inner_right
        && outer_bottom >= inner_bottom
}

fn has_queryable_area(rect: InteractionRect) -> bool {
    rect.width > 0
        && rect.height > 0
        && rect.right().is_ok_and(|right| right > 0)
        && rect.bottom().is_ok_and(|bottom| bottom > 0)
}

fn visible_rect(region: &HitRegion) -> EngineResult<InteractionRect> {
    let translated = if let Some(offset) = region.scroll_offset {
        InteractionRect::new(
            region.rect.column.checked_sub(offset.column).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle horizontal scroll overflows")
            })?,
            region.rect.row.checked_sub(offset.row).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle vertical scroll overflows")
            })?,
            region.rect.width,
            region.rect.height,
        )
    } else {
        region.rect
    };
    let clipped = match region.clip_rect {
        Some(clip) => crate::intersect_interaction_rects(translated, clip)?,
        None => translated,
    };
    match region.owner_span {
        Some(owner_span) => crate::intersect_interaction_rects(clipped, owner_span),
        None => Ok(clipped),
    }
}

fn contains(rect: InteractionRect, column: i64, row: i64) -> bool {
    let Ok(right) = rect.right() else {
        return false;
    };
    let Ok(bottom) = rect.bottom() else {
        return false;
    };
    column >= rect.column && column < right && row >= rect.row && row < bottom
}

fn is_higher(candidate: &HitTestResult, current: &HitTestResult) -> bool {
    let layer = candidate.layer.rank().cmp(&current.layer.rank());
    if layer != std::cmp::Ordering::Equal {
        return layer == std::cmp::Ordering::Greater;
    }
    let paint_order = candidate.paint_order.cmp(&current.paint_order);
    if paint_order != std::cmp::Ordering::Equal {
        return paint_order == std::cmp::Ordering::Greater;
    }
    let target = candidate.target.node().cmp(&current.target.node());
    if target != std::cmp::Ordering::Equal {
        return target == std::cmp::Ordering::Greater;
    }
    let generation = candidate.target.generation().cmp(&current.target.generation());
    if generation != std::cmp::Ordering::Equal {
        return generation == std::cmp::Ordering::Greater;
    }
    candidate.owner.node() > current.owner.node()
}
