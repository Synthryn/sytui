//! Directional focus candidates and scroll-into-view geometry over a solved layout.

use std::collections::BTreeMap;

use crate::layout::{DrawnRegion, intersect};
use crate::{LayoutPlacement, LayoutPlacements, LayoutRect, LayoutScroll};

mod owner_validation;
use owner_validation::{GeometryIndex, validate_placement};

/// Maximum number of placements and focus metadata admitted by one query.
pub const MAX_FOCUS_TARGETS: usize = 65_536;
/// Maximum owner ancestry traversed while checking focus eligibility.
pub const MAX_FOCUS_DEPTH: usize = crate::MAX_LAYOUT_DEPTH;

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
    #[must_use]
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
    #[must_use]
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
#[non_exhaustive]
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

    /// Returns the error classification.
    #[must_use]
    pub const fn kind(&self) -> FocusGeometryErrorKind {
        self.kind
    }

    /// Returns actionable error text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for FocusGeometryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for FocusGeometryError {}

/// Stateless native focus geometry operations.
#[derive(Debug, Default)]
pub struct FocusGeometry;

impl FocusGeometry {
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
            let Some((primary, secondary)) = score(source_rect, candidate_rect, query.direction)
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

    /// Returns the scroll adjustments that reveal a target, nearest scrollable owner first.
    /// `overlay` names the root of the overlay that holds it: that is drawn from where it is
    /// placed, so the page neither hides nor clips what is in it, and is not scrolled for it.
    ///
    /// In each direction a container goes to every box around the target that is out of view and has
    /// room in it, from the outside in, and last to the target, which so has the last word. One of
    /// which nothing would show with the target in view is passed by.
    ///
    /// A container shows the target whole, even what the one inside it cuts off but could show. Two
    /// can undo what the other did, for ever: `only_shown` asks for what can be in view together,
    /// which is the part of the target its containers show, past every box that does not scroll. A
    /// container that does not hold the target, as it is placed by a box further out, is always
    /// passed by.
    ///
    /// What counts is where the transforms `placements` was told of draw the target in each
    /// container. Those of the container and of the boxes around it move its view along.
    ///
    /// # Errors
    ///
    /// Returns an error when `target_id` is not present or the geometry of it and the boxes
    /// around it is invalid.
    pub fn scroll_into_view(
        placements: &LayoutPlacements,
        target_id: u64,
        overlay: Option<u64>,
        only_shown: bool,
    ) -> Result<Vec<FocusScrollAdjustment>, FocusGeometryError> {
        let admitted = |id: u64| {
            let mut placement = placements
                .of_node(id)
                .ok_or_else(|| GeometryFailure::invalid("focus geometry ID does not exist"))?;
            if overlay.is_some() {
                placement.visible = placement.rect.width > 0 && placement.rect.height > 0;
                placement.clipped_rect = placement.visible.then_some(placement.rect);
            }
            validate_placement(&placement)?;
            Ok::<_, GeometryFailure>(placement)
        };
        let around = |placement: &LayoutPlacement| {
            placement.owner_id.filter(|_| overlay != Some(placement.id))
        };
        let target = admitted(target_id)?;
        let target_index = target.source_order;
        let mut sought = DrawnRegion::from(target.rect);
        // The boxes around the target that are out of view, from the inside out.
        let mut hidden: Vec<HiddenBox> = Vec::new();
        // Whether `sought` is the inside of a box around the target, and not the target in it.
        let mut stands_in = false;
        let mut inner_id = target_id;
        let mut owner_id = around(&target);
        let mut adjustments = Vec::new();
        let mut depths = 0..MAX_FOCUS_DEPTH;
        while let Some(current_id) = owner_id {
            if depths.next().is_none() {
                return Err(GeometryFailure::limit("layout owner chain exceeds focus depth").into());
            }
            let current = admitted(current_id)?;
            owner_id = around(&current);
            if let Some(by) = placements.index_of(inner_id).and_then(|at| placements.drawn_by(at)) {
                sought = sought.drawn(by);
                move_all(&mut hidden, |region| region.drawn(by));
            }
            let inner_id = std::mem::replace(&mut inner_id, current_id);
            let scrolls = current.scroll_axes.columns || current.scroll_axes.rows;
            let passed_by = if scrolls {
                !placements.scrolled_by(target_index, current_id)
            } else {
                only_shown
            };
            if passed_by {
                continue;
            }
            let viewport = effective_viewport(&current)?;
            // The place for its content, not its border, stands in for the target: where it is out of
            // view and scrolls, as it moves the target yet, and where it cuts all of that off.
            if scrolls && viewport.is_none() || cuts_off(placements, &current, inner_id, sought) {
                sought = inside(&current).into();
                stands_in = true;
            }
            let Some(viewport) = viewport else {
                hidden.push(HiddenBox { region: current.rect.into(), has_room: [true; 2] });
                continue;
            };
            let target_rect = cells(sought)?;
            let goes = goes_to(target_rect, viewport, stands_in);
            if scrolls {
                keep_room(&mut hidden, viewport);
            }
            let is_cut = [target_rect.width > viewport.width, target_rect.height > viewport.height];
            let reachable = (scrolls && overlay.is_none()).then_some(placements);
            let viewport = viewport_for(target_rect, viewport, reachable, &current)?;
            let requested_offset = offset_for(&current, &hidden, (target_rect, goes), viewport)?;
            let applied = FocusScrollDelta {
                columns: i64::from(requested_offset.columns)
                    - i64::from(current.scroll_offset.columns),
                rows: i64::from(requested_offset.rows) - i64::from(current.scroll_offset.rows),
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
                let content = (-applied.columns, -applied.rows);
                sought = sought.moved(content);
                move_all(&mut hidden, |region| region.moved(content));
                // Only a part of it is in view now. Whether the target is in that, and what the
                // containers further out have yet to show of it, the next solve tells.
                if stands_in
                    && (applied.columns != 0 && is_cut[0] || applied.rows != 0 && is_cut[1])
                {
                    break;
                }
            }
            sought = carried(sought, &current, only_shown);
        }
        Ok(adjustments)
    }
}

/// Allocation-free failures shared by public geometry and modal admission.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct GeometryFailure {
    /// Failure classification.
    pub kind: FocusGeometryErrorKind,
    /// Static description of the failure.
    pub message: &'static str,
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

/// Read access to placements and focus targets by node identifier.
trait GeometryLookup {
    /// Return the placement of a node, if it has one.
    fn lookup_placement(&self, id: u64) -> Option<&LayoutPlacement>;
    /// Return the focus target of a node, if it is one.
    fn lookup_target(&self, id: u64) -> Option<&FocusTarget>;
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

fn effective_viewport(placement: &LayoutPlacement) -> Result<Option<LayoutRect>, GeometryFailure> {
    Ok(visible_rect(placement)?.and_then(|visible| intersect(inside(placement), visible)))
}

/// Where the content of a box is to show: its content box, and where the padding leaves nothing of
/// that in a direction, the padding itself, which shows the content there.
const fn inside(placement: &LayoutPlacement) -> LayoutRect {
    let (mut inside, padded) = (placement.content_rect, padding_box(placement));
    if inside.width == 0 {
        (inside.x, inside.width) = (padded.x, padded.width);
    }
    if inside.height == 0 {
        (inside.y, inside.height) = (padded.y, padded.height);
    }
    inside
}

/// What the boxes around `container` are to show of `target`: the part that is in `container` where
/// that is `only_shown`, and else along an axis on which the container scrolls and the target is
/// longer than it.
fn carried(target: DrawnRegion, container: &LayoutPlacement, only_shown: bool) -> DrawnRegion {
    let room = DrawnRegion::from(padding_box(container));
    let (left, right) = (target.left.max(room.left), target.right.min(room.right));
    let (top, bottom) = (target.top.max(room.top), target.bottom.min(room.bottom));
    if left >= right || top >= bottom {
        return target;
    }
    let axes = container.scroll_axes;
    let mut carried = target;
    if only_shown || axes.columns && target.right - target.left > room.right - room.left {
        (carried.left, carried.right) = (left, right);
    }
    if only_shown || axes.rows && target.bottom - target.top > room.bottom - room.top {
        (carried.top, carried.bottom) = (top, bottom);
    }
    carried
}

/// The cells that `region` touches by more than is lost when it is drawn in pixels.
#[expect(clippy::cast_possible_truncation, reason = "checked against the range first")]
fn cells(region: DrawnRegion) -> Result<LayoutRect, GeometryFailure> {
    const TRACE: f64 = 1.0 / 64.0;
    let along = |start: f64, end: f64| {
        let start = (start + TRACE).floor();
        let end = (end - TRACE).ceil().max(start);
        let within = start >= f64::from(i32::MIN) && end <= f64::from(i32::MAX);
        let (start, end) = (start as i64, end as i64);
        let cells = i32::try_from(start).ok().zip(u32::try_from(end - start).ok());
        cells
            .filter(|_| within)
            .ok_or_else(|| GeometryFailure::overflow("focus target exceeds the range of cells"))
    };
    let (x, width) = along(region.left, region.right)?;
    let (y, height) = along(region.top, region.bottom)?;
    Ok(LayoutRect { x, y, width, height })
}

/// The most columns and rows a box can be scrolled by.
const fn farthest_offset(placement: &LayoutPlacement) -> (u32, u32) {
    let (extent, content) = (placement.scroll_extent, placement.content_rect);
    let axes = placement.scroll_axes;
    (
        if axes.columns { extent.width.saturating_sub(content.width) } else { 0 },
        if axes.rows { extent.height.saturating_sub(content.height) } else { 0 },
    )
}

/// The part of a box in view in which its content shows as it scrolls.
fn padded_viewport(placement: &LayoutPlacement) -> Result<Option<LayoutRect>, GeometryFailure> {
    Ok(visible_rect(placement)?.and_then(|visible| intersect(padding_box(placement), visible)))
}

/// The same with all that the scroll containers around it in `reachable` can bring into view.
fn whole_viewport(
    reachable: Option<&LayoutPlacements>,
    container: &LayoutPlacement,
) -> Result<Option<LayoutRect>, GeometryFailure> {
    let whole = reachable.and_then(|all| all.reachable_at(all.index_of(container.id)?));
    let whole = whole.as_ref().map(padded_viewport).transpose()?.flatten();
    Ok(whole.or(padded_viewport(container)?))
}

/// `viewport`, the part of `container` in view, where it can hold `target`. Else all that can show
/// of it: the padding shows more, and the ones around it can bring more of it into view.
fn viewport_for(
    target: LayoutRect,
    mut viewport: LayoutRect,
    reachable: Option<&LayoutPlacements>,
    container: &LayoutPlacement,
) -> Result<LayoutRect, GeometryFailure> {
    let (is_wider, is_taller) = (target.width > viewport.width, target.height > viewport.height);
    if is_wider || is_taller {
        let whole = whole_viewport(reachable, container)?.unwrap_or(viewport);
        if is_wider {
            (viewport.x, viewport.width) = (whole.x, whole.width);
        }
        if is_taller {
            (viewport.y, viewport.height) = (whole.y, whole.height);
        }
    }
    Ok(viewport)
}

const fn padding_box(placement: &LayoutPlacement) -> LayoutRect {
    let (content, padding) = (placement.content_rect, placement.padding);
    LayoutRect {
        x: content.x.saturating_sub_unsigned(padding.left),
        y: content.y.saturating_sub_unsigned(padding.top),
        width: content.width.saturating_add(padding.left).saturating_add(padding.right),
        height: content.height.saturating_add(padding.top).saturating_add(padding.bottom),
    }
}

/// Primary and secondary distance to `candidate`, or `None` when it does not lie in `direction`.
fn score(
    source: LayoutRect,
    candidate: LayoutRect,
    direction: FocusDirection,
) -> Option<(u64, u64)> {
    let source_x = center(source.x, source.width);
    let source_y = center(source.y, source.height);
    let candidate_x = center(candidate.x, candidate.width);
    let candidate_y = center(candidate.y, candidate.height);
    let columns_gap = || axis_gap(source.x, source.width, candidate.x, candidate.width);
    let rows_gap = || axis_gap(source.y, source.height, candidate.y, candidate.height);
    match direction {
        FocusDirection::Up if candidate_y < source_y => {
            Some((source_y.abs_diff(candidate_y), columns_gap()))
        }
        FocusDirection::Down if candidate_y > source_y => {
            Some((candidate_y.abs_diff(source_y), columns_gap()))
        }
        FocusDirection::Left if candidate_x < source_x => {
            Some((source_x.abs_diff(candidate_x), rows_gap()))
        }
        FocusDirection::Right if candidate_x > source_x => {
            Some((candidate_x.abs_diff(source_x), rows_gap()))
        }
        _ => None,
    }
}

fn center(origin: i32, extent: u32) -> i64 {
    i64::from(origin) + i64::from(extent / 2)
}

fn axis_gap(first_origin: i32, first_extent: u32, second_origin: i32, second_extent: u32) -> u64 {
    let first_end = i64::from(first_origin) + i64::from(first_extent);
    let second_end = i64::from(second_origin) + i64::from(second_extent);
    // Negative when the spans overlap.
    let gap = (i64::from(second_origin) - first_end).max(i64::from(first_origin) - second_end);
    u64::try_from(gap).unwrap_or(0)
}

/// How far content scrolls in one direction to bring what is at `start` into the view, as `nearest`
/// does in a browser: by the nearer edge, and not at all where it is in view or covers the view.
fn nearest((start, extent): (i64, u32), (view_start, view_extent): (i64, u32)) -> i64 {
    let to_start = start - view_start;
    let to_end = to_start + i64::from(extent) - i64::from(view_extent);
    let (nearer, farther) = (to_start.min(to_end), to_start.max(to_end));
    // Both edges lie on one side of the view; else it holds the target or is covered by it.
    if nearer > 0 { nearer } else { farther.min(0) }
}

/// Whether `current` does not scroll and shows nothing of `target`, which is in its child `inner_id`,
/// wherever the containers around it are scrolled to: a box with `overflow: clip` beside which the
/// target stands.
fn cuts_off(
    placements: &LayoutPlacements,
    current: &LayoutPlacement,
    inner_id: u64,
    target: DrawnRegion,
) -> bool {
    if current.scroll_axes.columns || current.scroll_axes.rows {
        return false;
    }
    let clip_in = |id| placements.reachable_at(placements.index_of(id)?)?.inherited_clip;
    let clip = clip_in(inner_id).filter(|clip| clip_in(current.id) != Some(*clip));
    clip.map(DrawnRegion::from).is_some_and(|clip| {
        target.right <= clip.left
            || target.left >= clip.right
            || target.bottom <= clip.top
            || target.top >= clip.bottom
    })
}

/// A box around the target of a reveal that is out of view.
struct HiddenBox {
    region: DrawnRegion,
    /// Whether the containers so far can show it whole, across and down.
    has_room: [bool; 2],
}

fn move_all(hidden: &mut [HiddenBox], to: impl Fn(DrawnRegion) -> DrawnRegion) {
    for held in hidden {
        held.region = to(held.region);
    }
}

/// One with no room in `viewport` stays hidden in part, whatever the containers further out do.
fn keep_room(hidden: &mut [HiddenBox], viewport: LayoutRect) {
    for HiddenBox { region, has_room } in hidden {
        has_room[0] &= region.right - region.left <= f64::from(viewport.width);
        has_room[1] &= region.bottom - region.top <= f64::from(viewport.height);
    }
}

/// Whether to scroll for `target` across and down. Not for a part of a box that only stands in for
/// it, where another part is in view and not all can be: the target may be in either.
fn goes_to(target: LayoutRect, viewport: LayoutRect, stands_in: bool) -> [bool; 2] {
    let goes = |start: i32, extent: u32, view_start: i32, view_extent: u32| {
        !stands_in
            || extent <= view_extent
            || start >= view_start.saturating_add_unsigned(view_extent)
            || start.saturating_add_unsigned(extent) <= view_start
    };
    [
        goes(target.x, target.width, viewport.x, viewport.width),
        goes(target.y, target.height, viewport.y, viewport.height),
    ]
}

/// Where `container` is scrolled to: in each direction to what is out of view around the target, from
/// the outside in, and last to the target. So as much shows around that as leaves it in view.
fn offset_for(
    container: &LayoutPlacement,
    hidden: &[HiddenBox],
    (target, goes): (LayoutRect, [bool; 2]),
    viewport: LayoutRect,
) -> Result<LayoutScroll, GeometryFailure> {
    let (max_columns, max_rows) = farthest_offset(container);
    let from = container.scroll_offset;
    let around = hidden.iter().rev().map(|held| Ok((cells(held.region)?, held.has_room)));
    let around = around.collect::<Result<Vec<_>, GeometryFailure>>()?;
    let across = around.iter().filter(|(_, [has_room, _])| *has_room);
    let down = around.iter().filter(|(_, [_, has_room])| *has_room);
    Ok(LayoutScroll {
        columns: offset_along(
            (from.columns, max_columns),
            (viewport.x, viewport.width),
            across.map(|(held, _)| (held.x, held.width)),
            goes[0].then_some((target.x, target.width)),
        ),
        rows: offset_along(
            (from.rows, max_rows),
            (viewport.y, viewport.height),
            down.map(|(held, _)| (held.y, held.height)),
            goes[1].then_some((target.y, target.height)),
        ),
    })
}

/// The same in one direction. A box of which nothing shows once the target is in view is passed by.
fn offset_along(
    (from, max): (u32, u32),
    (view_start, view_extent): (i32, u32),
    hidden: impl Iterator<Item = (i32, u32)>,
    target: Option<(i32, u32)>,
) -> u32 {
    let view = (i64::from(view_start), view_extent);
    let at = |start: i32, offset: u32| i64::from(start) + i64::from(from) - i64::from(offset);
    let to = |offset: u32, (start, extent): (i32, u32)| {
        let next = i64::from(offset) + nearest((at(start, offset), extent), view);
        u32::try_from(next.max(0)).map_or(max, |next| next.min(max))
    };
    let at_last = |offset| target.map_or(offset, |target| to(offset, target));
    let gone_to = hidden.fold(from, |offset, (start, extent)| {
        let next = to(offset, (start, extent));
        let shown_from = at(start, at_last(next));
        let shows =
            shown_from < view.0 + i64::from(view_extent) && shown_from + i64::from(extent) > view.0;
        if shows { next } else { offset }
    });
    at_last(gone_to)
}
