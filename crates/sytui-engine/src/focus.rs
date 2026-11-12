//! Deterministic focus geometry over a solved native layout.
//!
//! The focus policy remains outside the engine. This module reports visible
//! directional candidates and the bounded scroll adjustments needed to reveal
//! a target; callers decide whether, when, and how to apply a focus action.

use std::collections::BTreeMap;

use crate::{LayoutPlacement, LayoutRect, LayoutScroll};

/// Maximum number of placements and focus metadata admitted by one query.
pub const MAX_FOCUS_TARGETS: usize = 65_536;
/// Maximum owner ancestry traversed while checking focus eligibility.
pub const MAX_FOCUS_DEPTH: usize = 64;

/// A direction used for geometric focus navigation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FocusDirection {
    /// Search above the source rectangle.
    Up,
    /// Search below the source rectangle.
    Down,
    /// Search to the left of the source rectangle.
    Left,
    /// Search to the right of the source rectangle.
    Right,
}

/// Native focus metadata associated with one layout placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FocusTarget {
    /// Stable layout identity, matching [`LayoutPlacement::id`].
    pub id: u64,
    /// Whether the target can receive focus according to the caller's policy.
    pub focusable: bool,
    /// Disabled targets are never reported as candidates.
    pub disabled: bool,
    /// Inert targets and their descendants are never reported as candidates.
    pub inert: bool,
    /// Optional focus owner/scope used to keep navigation within one owner.
    pub owner_id: Option<u64>,
    /// Optional modal scope that contains this target.
    pub modal_scope: Option<u64>,
}

impl FocusTarget {
    /// Creates focus metadata for a target with ordinary enabled defaults.
    pub const fn new(id: u64) -> Self {
        Self {
            id,
            focusable: true,
            disabled: false,
            inert: false,
            owner_id: None,
            modal_scope: None,
        }
    }
}

/// A bounded directional focus query.
#[derive(Clone, Debug)]
pub struct FocusQuery<'placements, 'targets> {
    /// Placements produced by one native layout solve.
    pub placements: &'placements [LayoutPlacement],
    /// Focus metadata supplied by the interaction layer.
    pub targets: &'targets [FocusTarget],
    /// Currently focused layout identity.
    pub source_id: u64,
    /// Direction in which to search.
    pub direction: FocusDirection,
    /// Optional owner override. When absent the source owner is used.
    pub owner_id: Option<u64>,
    /// Active modal scope. Background targets are excluded while set.
    pub modal_scope: Option<u64>,
}

impl<'placements, 'targets> FocusQuery<'placements, 'targets> {
    /// Creates a directional query using the source target's owner scope.
    pub const fn new(
        placements: &'placements [LayoutPlacement],
        targets: &'targets [FocusTarget],
        source_id: u64,
        direction: FocusDirection,
    ) -> Self {
        Self { placements, targets, source_id, direction, owner_id: None, modal_scope: None }
    }
}

/// One visible directional candidate reported by the native geometry layer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FocusCandidate {
    /// Candidate layout identity.
    pub id: u64,
    /// Candidate border-box geometry.
    pub rect: LayoutRect,
    /// Candidate visible geometry after layout clipping.
    pub visible_rect: LayoutRect,
    /// Candidate focus owner/scope.
    pub owner_id: Option<u64>,
    /// Distance along the requested direction from the source center.
    pub primary_distance: u64,
    /// Distance perpendicular to the requested direction, with overlap first.
    pub secondary_distance: u64,
    /// Source traversal order used as a deterministic tie breaker.
    pub source_order: usize,
}

/// Signed scroll movement needed for one scroll container.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FocusScrollDelta {
    /// Horizontal movement in cells. Positive values reveal content to the right.
    pub columns: i64,
    /// Vertical movement in cells. Positive values reveal content below.
    pub rows: i64,
}

/// Geometry needed for a caller to reveal one target through one scroll owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FocusScrollAdjustment {
    /// Scroll-container layout identity.
    pub container_id: u64,
    /// Current clamped offset from the solved layout.
    pub current_offset: LayoutScroll,
    /// Offset after applying [`Self::delta`].
    pub requested_offset: LayoutScroll,
    /// Signed movement that the interaction layer may apply.
    pub delta: FocusScrollDelta,
    /// Visible viewport used for the adjustment.
    pub viewport: LayoutRect,
    /// Target geometry at the time this adjustment was computed.
    pub target_rect: LayoutRect,
}

/// Classification for malformed or over-budget focus geometry.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FocusGeometryErrorKind {
    /// Input does not satisfy the native geometry contract.
    InvalidInput,
    /// Input exceeds an explicit native bound.
    LimitExceeded,
    /// Checked coordinate arithmetic could not represent an intermediate.
    ArithmeticOverflow,
}

/// Error returned by focus geometry admission or traversal.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FocusGeometryError {
    kind: FocusGeometryErrorKind,
    message: String,
}

impl FocusGeometryError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: FocusGeometryErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: FocusGeometryErrorKind::LimitExceeded, message: message.into() }
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self { kind: FocusGeometryErrorKind::ArithmeticOverflow, message: message.into() }
    }

    /// Returns the error classification.
    pub const fn kind(&self) -> FocusGeometryErrorKind {
        self.kind
    }

    /// Returns actionable error text.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for FocusGeometryError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for FocusGeometryError {}

/// Stateless native focus geometry operations.
#[derive(Debug, Default)]
pub struct FocusGeometry;

impl FocusGeometry {
    /// Alias for [`Self::candidates`] that names the directional operation.
    ///
    /// # Errors
    ///
    /// Returns an error when the placements or focus source are invalid.
    pub fn directional_candidates(
        query: &FocusQuery<'_, '_>,
    ) -> Result<Vec<FocusCandidate>, FocusGeometryError> {
        Self::candidates(query)
    }

    /// Returns all eligible candidates in deterministic geometry order.
    ///
    /// # Errors
    ///
    /// Returns an error when the query geometry or focus source is invalid.
    pub fn candidates(
        query: &FocusQuery<'_, '_>,
    ) -> Result<Vec<FocusCandidate>, FocusGeometryError> {
        let index = GeometryIndex::admit(query.placements, query.targets)?;
        let source = index.target(query.source_id)?;
        let source_placement = index.placement(query.source_id)?;
        let Some(source_rect) = visible_rect(source_placement)? else {
            return Err(FocusGeometryError::invalid("focus source is not visible"));
        };
        if !source.focusable || source.disabled || index.effectively_inert(source.id)? {
            return Err(FocusGeometryError::invalid("focus source is not eligible"));
        }
        if !index.modal_allowed(source, query.modal_scope)? {
            return Err(FocusGeometryError::invalid(
                "focus source is outside the active modal scope",
            ));
        }
        let owner_id = query.owner_id.or(source.owner_id);
        let mut candidates = Vec::new();
        for target in index.targets.values() {
            if target.id == source.id
                || !target.focusable
                || target.disabled
                || target.owner_id != owner_id
                || index.effectively_inert(target.id)?
                || !index.modal_allowed(target, query.modal_scope)?
            {
                continue;
            }
            let placement = index.placement(target.id)?;
            if !placement.visible {
                continue;
            }
            let Some(candidate_rect) = placement.clipped_rect else {
                continue;
            };
            if candidate_rect.width == 0 || candidate_rect.height == 0 {
                continue;
            }
            let Some((primary, secondary)) = score(source_rect, candidate_rect, query.direction)?
            else {
                continue;
            };
            candidates.push(FocusCandidate {
                id: target.id,
                rect: placement.rect,
                visible_rect: candidate_rect,
                owner_id: target.owner_id,
                primary_distance: primary,
                secondary_distance: secondary,
                source_order: placement.source_order,
            });
        }
        candidates.sort_by_key(|candidate| {
            (
                candidate.primary_distance,
                candidate.secondary_distance,
                candidate.source_order,
                candidate.id,
            )
        });
        Ok(candidates)
    }

    /// Returns bounded scroll adjustments from a target toward its scrollable
    /// layout owners, nearest owner first.
    ///
    /// # Errors
    ///
    /// Returns an error when `target_id` is not present or the geometry is invalid.
    pub fn scroll_into_view(
        placements: &[LayoutPlacement],
        target_id: u64,
    ) -> Result<Vec<FocusScrollAdjustment>, FocusGeometryError> {
        let index = GeometryIndex::admit(placements, &[])?;
        let target = index.placement(target_id)?;
        let mut target_rect = target.rect;
        let mut owner_id = target.owner_id;
        let mut adjustments = Vec::new();
        let mut visited = Vec::new();
        // The root of a popup keeps its in-flow placement and is drawn through
        // an overlay projection that names it as owner. The popup is placed
        // against the viewport, so scrolling what lies above its root moves
        // the page and reveals nothing: the walk ends at that root.
        let overlay_roots: Vec<u64> = placements
            .iter()
            .filter(|placement| placement.is_overlay)
            .filter_map(|placement| placement.owner_id)
            .collect();
        let mut left_overlay = target.is_overlay || overlay_roots.contains(&target_id);
        while let Some(current_id) = owner_id {
            if left_overlay {
                break;
            }
            left_overlay = overlay_roots.contains(&current_id);
            if visited.contains(&current_id) {
                return Err(FocusGeometryError::invalid("layout owner chain contains a cycle"));
            }
            if visited.len() >= MAX_FOCUS_DEPTH {
                return Err(FocusGeometryError::limit("layout owner chain exceeds focus depth"));
            }
            visited.push(current_id);
            let current = index.placement(current_id)?;
            let Some(viewport) = effective_viewport(current)? else {
                // A fully clipped owner has no actionable viewport in this
                // solve. Propagate its border box instead of a descendant
                // already translated by this owner's scroll offset.
                target_rect = current.rect;
                owner_id = current.owner_id;
                continue;
            };
            let max_columns = if current.scroll_axes.columns {
                current.scroll_extent.width.saturating_sub(current.content_rect.width)
            } else {
                0
            };
            let max_rows = if current.scroll_axes.rows {
                current.scroll_extent.height.saturating_sub(current.content_rect.height)
            } else {
                0
            };
            let delta = reveal_delta(target_rect, viewport)?;
            let next_columns = checked_offset(current.scroll_offset.columns, delta.columns)?
                .min(u64::from(max_columns));
            let next_rows =
                checked_offset(current.scroll_offset.rows, delta.rows)?.min(u64::from(max_rows));
            let requested_offset = LayoutScroll {
                columns: u32::try_from(next_columns).map_err(|_| {
                    FocusGeometryError::overflow("focus horizontal scroll offset overflows")
                })?,
                rows: u32::try_from(next_rows).map_err(|_| {
                    FocusGeometryError::overflow("focus vertical scroll offset overflows")
                })?,
            };
            let applied = FocusScrollDelta {
                columns: i64::from(requested_offset.columns)
                    .checked_sub(i64::from(current.scroll_offset.columns))
                    .ok_or_else(|| {
                        FocusGeometryError::overflow("focus horizontal delta overflows")
                    })?,
                rows: i64::from(requested_offset.rows)
                    .checked_sub(i64::from(current.scroll_offset.rows))
                    .ok_or_else(|| {
                        FocusGeometryError::overflow("focus vertical delta overflows")
                    })?,
            };
            if applied.columns != 0 || applied.rows != 0 {
                adjustments.push(FocusScrollAdjustment {
                    container_id: current.id,
                    current_offset: current.scroll_offset,
                    requested_offset,
                    delta: applied,
                    viewport,
                    target_rect,
                });
                target_rect = translate(target_rect, applied)?;
            }
            owner_id = current.owner_id;
        }
        Ok(adjustments)
    }

    /// Alias for [`Self::scroll_into_view`] for callers that request only the
    /// resulting geometry adjustments.
    ///
    /// # Errors
    ///
    /// Returns an error when `target_id` is not present or the geometry is invalid.
    pub fn scroll_adjustments(
        placements: &[LayoutPlacement],
        target_id: u64,
    ) -> Result<Vec<FocusScrollAdjustment>, FocusGeometryError> {
        Self::scroll_into_view(placements, target_id)
    }
}

/// Allocation-free failures shared by public geometry and modal admission.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GeometryFailure {
    pub(crate) kind: FocusGeometryErrorKind,
    pub(crate) message: &'static str,
}

impl GeometryFailure {
    fn invalid(message: &'static str) -> Self {
        Self { kind: FocusGeometryErrorKind::InvalidInput, message }
    }
    fn limit(message: &'static str) -> Self {
        Self { kind: FocusGeometryErrorKind::LimitExceeded, message }
    }
    fn overflow(message: &'static str) -> Self {
        Self { kind: FocusGeometryErrorKind::ArithmeticOverflow, message }
    }
}

impl From<GeometryFailure> for FocusGeometryError {
    fn from(value: GeometryFailure) -> Self {
        Self { kind: value.kind, message: value.message.into() }
    }
}

pub(crate) trait GeometryLookup {
    fn lookup_placement(&self, id: u64) -> Option<&LayoutPlacement>;
    fn lookup_target(&self, id: u64) -> Option<&FocusTarget>;
}

pub(crate) fn validate_owners(
    placements: &[LayoutPlacement],
    index: &impl GeometryLookup,
) -> Result<(), GeometryFailure> {
    for placement in placements {
        if let Some(owner_id) = placement.owner_id {
            if owner_id == placement.id {
                return Err(GeometryFailure::invalid("layout placement owns itself"));
            }
            if index.lookup_placement(owner_id).is_none() {
                return Err(GeometryFailure::invalid(
                    "layout placement owner does not name a placement",
                ));
            }
        }
    }
    for placement in placements {
        let mut current = placement.owner_id;
        let mut visited = [0; MAX_FOCUS_DEPTH];
        let mut len = 0;
        while let Some(owner_id) = current {
            if visited[..len].contains(&owner_id) {
                return Err(GeometryFailure::invalid("layout owner chain contains a cycle"));
            }
            if len == MAX_FOCUS_DEPTH {
                return Err(GeometryFailure::limit("layout owner chain exceeds focus depth"));
            }
            visited[len] = owner_id;
            len += 1;
            current = index.lookup_placement(owner_id).and_then(|owner| owner.owner_id);
        }
    }
    Ok(())
}

pub(crate) fn validate_target(
    target: &FocusTarget,
    index: &impl GeometryLookup,
) -> Result<(), GeometryFailure> {
    for (id, message) in [
        (Some(target.id), "focus target does not name a layout placement"),
        (target.owner_id, "focus target owner does not name a layout placement"),
        (target.modal_scope, "focus modal scope does not name a layout placement"),
    ] {
        if id.is_some_and(|id| index.lookup_placement(id).is_none()) {
            return Err(GeometryFailure::invalid(message));
        }
    }
    Ok(())
}

fn effectively_inert(index: &impl GeometryLookup, id: u64) -> Result<bool, GeometryFailure> {
    let mut current = Some(id);
    let mut visited = [0; MAX_FOCUS_DEPTH];
    let mut len = 0;
    while let Some(current_id) = current {
        if visited[..len].contains(&current_id) {
            return Err(GeometryFailure::invalid("layout owner chain contains a cycle"));
        }
        if len == MAX_FOCUS_DEPTH {
            return Err(GeometryFailure::limit("layout owner chain exceeds focus depth"));
        }
        visited[len] = current_id;
        len += 1;
        if index.lookup_target(current_id).is_some_and(|target| target.inert) {
            return Ok(true);
        }
        if index.lookup_placement(current_id).is_some_and(|placement| placement.cell_fallback) {
            return Ok(true);
        }
        current = index
            .lookup_placement(current_id)
            .ok_or_else(|| GeometryFailure::invalid("focus geometry ID does not exist"))?
            .owner_id;
    }
    Ok(false)
}

pub(crate) fn geometry_eligible(
    index: &impl GeometryLookup,
    id: u64,
) -> Result<bool, GeometryFailure> {
    let target = index
        .lookup_target(id)
        .ok_or_else(|| GeometryFailure::invalid("focus source metadata does not exist"))?;
    Ok(target.focusable
        && !target.disabled
        && !effectively_inert(index, id)?
        && visible_rect(
            index
                .lookup_placement(id)
                .ok_or_else(|| GeometryFailure::invalid("focus geometry ID does not exist"))?,
        )?
        .is_some())
}

#[derive(Debug)]
struct GeometryIndex<'placements, 'targets> {
    placements: BTreeMap<u64, &'placements LayoutPlacement>,
    targets: BTreeMap<u64, &'targets FocusTarget>,
}

impl<'placements, 'targets> GeometryIndex<'placements, 'targets> {
    fn admit(
        placements: &'placements [LayoutPlacement],
        targets: &'targets [FocusTarget],
    ) -> Result<Self, FocusGeometryError> {
        if placements.len() > MAX_FOCUS_TARGETS || targets.len() > MAX_FOCUS_TARGETS {
            return Err(FocusGeometryError::limit(
                "focus geometry target count exceeds native maximum",
            ));
        }
        let mut placement_map = BTreeMap::new();
        for placement in placements {
            validate_placement(placement)?;
            if placement_map.insert(placement.id, placement).is_some() {
                return Err(FocusGeometryError::invalid("layout placements contain duplicate IDs"));
            }
        }
        let mut index = Self { placements: placement_map, targets: BTreeMap::new() };
        validate_owners(placements, &index)?;
        let mut target_map = BTreeMap::new();
        for target in targets {
            validate_target(target, &index)?;
            if target_map.insert(target.id, target).is_some() {
                return Err(FocusGeometryError::invalid("focus targets contain duplicate IDs"));
            }
        }
        index.targets = target_map;
        Ok(index)
    }

    fn placement(&self, id: u64) -> Result<&LayoutPlacement, FocusGeometryError> {
        self.placements
            .get(&id)
            .copied()
            .ok_or_else(|| FocusGeometryError::invalid("focus geometry ID does not exist"))
    }

    fn target(&self, id: u64) -> Result<&FocusTarget, FocusGeometryError> {
        self.targets
            .get(&id)
            .copied()
            .ok_or_else(|| FocusGeometryError::invalid("focus source metadata does not exist"))
    }

    fn effectively_inert(&self, id: u64) -> Result<bool, FocusGeometryError> {
        Ok(effectively_inert(self, id)?)
    }

    fn modal_allowed(
        &self,
        target: &FocusTarget,
        active_scope: Option<u64>,
    ) -> Result<bool, FocusGeometryError> {
        match active_scope {
            None => Ok(target.modal_scope.is_none()),
            Some(active_scope) => {
                if target.modal_scope.is_some_and(|scope| scope != active_scope) {
                    return Ok(false);
                }
                if target.modal_scope == Some(active_scope) || target.id == active_scope {
                    return Ok(true);
                }
                let mut current = self.placement(target.id)?.owner_id;
                let mut visited = Vec::new();
                while let Some(current_id) = current {
                    if visited.contains(&current_id) {
                        return Err(FocusGeometryError::invalid(
                            "layout owner chain contains a cycle",
                        ));
                    }
                    if visited.len() >= MAX_FOCUS_DEPTH {
                        return Err(FocusGeometryError::limit(
                            "layout owner chain exceeds focus depth",
                        ));
                    }
                    visited.push(current_id);
                    if current_id == active_scope {
                        return Ok(true);
                    }
                    current = self.placement(current_id)?.owner_id;
                }
                Ok(false)
            }
        }
    }
}

impl GeometryLookup for GeometryIndex<'_, '_> {
    fn lookup_placement(&self, id: u64) -> Option<&LayoutPlacement> {
        self.placements.get(&id).copied()
    }
    fn lookup_target(&self, id: u64) -> Option<&FocusTarget> {
        self.targets.get(&id).copied()
    }
}

pub(crate) fn validate_placement(placement: &LayoutPlacement) -> Result<(), GeometryFailure> {
    validate_rect(placement.rect)?;
    validate_rect(placement.content_rect)?;
    if let Some(clipped_rect) = placement.clipped_rect {
        validate_rect(clipped_rect)?;
        if clipped_rect.width == 0 || clipped_rect.height == 0 {
            return Err(GeometryFailure::invalid(
                "focus placement clipped rectangle must be non-empty",
            ));
        }
        if !contains_rect(placement.rect, clipped_rect) {
            return Err(GeometryFailure::invalid(
                "focus placement clipped rectangle exceeds its border box",
            ));
        }
    }
    if placement.visible != placement.clipped_rect.is_some() {
        return Err(GeometryFailure::invalid(
            "focus placement visibility disagrees with clipped geometry",
        ));
    }
    if !placement.scroll_axes.columns && placement.scroll_offset.columns != 0 {
        return Err(GeometryFailure::invalid(
            "focus horizontal scroll offset is disabled by overflow policy",
        ));
    }
    if placement.scroll_axes.columns
        && placement.scroll_offset.columns
            > placement.scroll_extent.width.saturating_sub(placement.content_rect.width)
    {
        return Err(GeometryFailure::invalid("focus horizontal scroll offset exceeds extent"));
    }
    if !placement.scroll_axes.rows && placement.scroll_offset.rows != 0 {
        return Err(GeometryFailure::invalid(
            "focus vertical scroll offset is disabled by overflow policy",
        ));
    }
    if placement.scroll_axes.rows
        && placement.scroll_offset.rows
            > placement.scroll_extent.height.saturating_sub(placement.content_rect.height)
    {
        return Err(GeometryFailure::invalid("focus vertical scroll offset exceeds extent"));
    }
    Ok(())
}

fn validate_rect(rect: LayoutRect) -> Result<(), GeometryFailure> {
    let _ = rect
        .x
        .checked_add(i32::try_from(rect.width).map_err(|_| {
            GeometryFailure::overflow("focus rectangle width exceeds coordinate range")
        })?)
        .ok_or_else(|| GeometryFailure::overflow("focus rectangle right edge overflows"))?;
    let _ = rect
        .y
        .checked_add(i32::try_from(rect.height).map_err(|_| {
            GeometryFailure::overflow("focus rectangle height exceeds coordinate range")
        })?)
        .ok_or_else(|| GeometryFailure::overflow("focus rectangle bottom edge overflows"))?;
    Ok(())
}

fn contains_rect(outer: LayoutRect, inner: LayoutRect) -> bool {
    let outer_right = i64::from(outer.x) + i64::from(outer.width);
    let outer_bottom = i64::from(outer.y) + i64::from(outer.height);
    let inner_right = i64::from(inner.x) + i64::from(inner.width);
    let inner_bottom = i64::from(inner.y) + i64::from(inner.height);
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner_right <= outer_right
        && inner_bottom <= outer_bottom
}

fn visible_rect(placement: &LayoutPlacement) -> Result<Option<LayoutRect>, GeometryFailure> {
    if !placement.visible {
        return Ok(None);
    }
    placement
        .clipped_rect
        .ok_or_else(|| GeometryFailure::invalid("visible placement is missing clipped geometry"))
        .map(Some)
}

fn effective_viewport(
    placement: &LayoutPlacement,
) -> Result<Option<LayoutRect>, FocusGeometryError> {
    let Some(visible) = visible_rect(placement)? else {
        return Ok(None);
    };
    intersect_rect(placement.content_rect, visible)
        .map(|viewport| viewport.filter(|rect| rect.width > 0 && rect.height > 0))
}

fn intersect_rect(
    left: LayoutRect,
    right: LayoutRect,
) -> Result<Option<LayoutRect>, FocusGeometryError> {
    let left_right = i64::from(left.x)
        .checked_add(i64::from(left.width))
        .ok_or_else(|| FocusGeometryError::overflow("focus content right edge overflows"))?;
    let right_right = i64::from(right.x)
        .checked_add(i64::from(right.width))
        .ok_or_else(|| FocusGeometryError::overflow("focus clipped right edge overflows"))?;
    let left_bottom = i64::from(left.y)
        .checked_add(i64::from(left.height))
        .ok_or_else(|| FocusGeometryError::overflow("focus content bottom edge overflows"))?;
    let right_bottom = i64::from(right.y)
        .checked_add(i64::from(right.height))
        .ok_or_else(|| FocusGeometryError::overflow("focus clipped bottom edge overflows"))?;
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_right.min(right_right);
    let end_y = left_bottom.min(right_bottom);
    if end_x <= x || end_y <= y {
        return Ok(None);
    }
    Ok(Some(LayoutRect {
        x: i32::try_from(x)
            .map_err(|_| FocusGeometryError::overflow("focus viewport x exceeds range"))?,
        y: i32::try_from(y)
            .map_err(|_| FocusGeometryError::overflow("focus viewport y exceeds range"))?,
        width: u32::try_from(end_x - x)
            .map_err(|_| FocusGeometryError::overflow("focus viewport width exceeds range"))?,
        height: u32::try_from(end_y - y)
            .map_err(|_| FocusGeometryError::overflow("focus viewport height exceeds range"))?,
    }))
}

fn score(
    source: LayoutRect,
    candidate: LayoutRect,
    direction: FocusDirection,
) -> Result<Option<(u64, u64)>, FocusGeometryError> {
    let source_center_x = center(source.x, source.width)?;
    let source_center_y = center(source.y, source.height)?;
    let candidate_center_x = center(candidate.x, candidate.width)?;
    let candidate_center_y = center(candidate.y, candidate.height)?;
    let (primary, secondary) = match direction {
        FocusDirection::Up if candidate_center_y < source_center_y => (
            source_center_y.saturating_sub(candidate_center_y),
            axis_gap(source.x, source.width, candidate.x, candidate.width)?,
        ),
        FocusDirection::Down if candidate_center_y > source_center_y => (
            candidate_center_y.saturating_sub(source_center_y),
            axis_gap(source.x, source.width, candidate.x, candidate.width)?,
        ),
        FocusDirection::Left if candidate_center_x < source_center_x => (
            source_center_x.saturating_sub(candidate_center_x),
            axis_gap(source.y, source.height, candidate.y, candidate.height)?,
        ),
        FocusDirection::Right if candidate_center_x > source_center_x => (
            candidate_center_x.saturating_sub(source_center_x),
            axis_gap(source.y, source.height, candidate.y, candidate.height)?,
        ),
        _ => return Ok(None),
    };
    Ok(Some((
        u64::try_from(primary)
            .map_err(|_| FocusGeometryError::overflow("focus primary distance overflows"))?,
        secondary,
    )))
}

fn center(origin: i32, extent: u32) -> Result<i64, FocusGeometryError> {
    i64::from(origin)
        .checked_add(i64::from(extent / 2))
        .ok_or_else(|| FocusGeometryError::overflow("focus rectangle center overflows"))
}

fn axis_gap(
    first_origin: i32,
    first_extent: u32,
    second_origin: i32,
    second_extent: u32,
) -> Result<u64, FocusGeometryError> {
    let first_end = i64::from(first_origin)
        .checked_add(i64::from(first_extent))
        .ok_or_else(|| FocusGeometryError::overflow("focus rectangle edge overflows"))?;
    let second_end = i64::from(second_origin)
        .checked_add(i64::from(second_extent))
        .ok_or_else(|| FocusGeometryError::overflow("focus rectangle edge overflows"))?;
    let gap = if first_end < i64::from(second_origin) {
        i64::from(second_origin) - first_end
    } else if second_end < i64::from(first_origin) {
        i64::from(first_origin) - second_end
    } else {
        0
    };
    u64::try_from(gap)
        .map_err(|_| FocusGeometryError::overflow("focus secondary distance overflows"))
}

fn reveal_delta(
    target: LayoutRect,
    viewport: LayoutRect,
) -> Result<FocusScrollDelta, FocusGeometryError> {
    let target_right = i64::from(target.x)
        .checked_add(i64::from(target.width))
        .ok_or_else(|| FocusGeometryError::overflow("focus target right edge overflows"))?;
    let viewport_right = i64::from(viewport.x)
        .checked_add(i64::from(viewport.width))
        .ok_or_else(|| FocusGeometryError::overflow("focus viewport right edge overflows"))?;
    let target_bottom = i64::from(target.y)
        .checked_add(i64::from(target.height))
        .ok_or_else(|| FocusGeometryError::overflow("focus target bottom edge overflows"))?;
    let viewport_bottom = i64::from(viewport.y)
        .checked_add(i64::from(viewport.height))
        .ok_or_else(|| FocusGeometryError::overflow("focus viewport bottom edge overflows"))?;
    Ok(FocusScrollDelta {
        columns: if target.x < viewport.x {
            i64::from(target.x) - i64::from(viewport.x)
        } else if target_right > viewport_right {
            target_right - viewport_right
        } else {
            0
        },
        rows: if target.y < viewport.y {
            i64::from(target.y) - i64::from(viewport.y)
        } else if target_bottom > viewport_bottom {
            target_bottom - viewport_bottom
        } else {
            0
        },
    })
}

fn checked_offset(current: u32, delta: i64) -> Result<u64, FocusGeometryError> {
    let value = i64::from(current)
        .checked_add(delta)
        .ok_or_else(|| FocusGeometryError::overflow("focus scroll offset overflows"))?
        .max(0);
    u64::try_from(value).map_err(|_| FocusGeometryError::overflow("focus scroll offset overflows"))
}

fn translate(rect: LayoutRect, delta: FocusScrollDelta) -> Result<LayoutRect, FocusGeometryError> {
    let x = i64::from(rect.x)
        .checked_sub(delta.columns)
        .ok_or_else(|| FocusGeometryError::overflow("focus target translation overflows"))?;
    let y = i64::from(rect.y)
        .checked_sub(delta.rows)
        .ok_or_else(|| FocusGeometryError::overflow("focus target translation overflows"))?;
    Ok(LayoutRect {
        x: i32::try_from(x)
            .map_err(|_| FocusGeometryError::overflow("focus target translation exceeds range"))?,
        y: i32::try_from(y)
            .map_err(|_| FocusGeometryError::overflow("focus target translation exceeds range"))?,
        width: rect.width,
        height: rect.height,
    })
}
