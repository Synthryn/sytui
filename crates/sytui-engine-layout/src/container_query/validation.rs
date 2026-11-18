//! Validation of container query inputs against solved layout, overlays and retained nodes.

use std::collections::BTreeSet;
use std::fmt;

use crate::{
    LayoutError, LayoutErrorKind, LayoutPlacement, LayoutResult, LayoutSize, MAX_LAYOUT_DIMENSION,
};

use super::model::{MAX_CONTAINER_QUERY_CONTAINERS, MAX_CONTAINER_QUERY_NAME_BYTES};

pub(super) fn validate_layout(layout: &LayoutResult) -> Result<(), ContainerQueryError> {
    if layout.viewport.columns > MAX_LAYOUT_DIMENSION || layout.viewport.rows > MAX_LAYOUT_DIMENSION
    {
        return Err(ContainerQueryError::limit(
            "solved layout viewport exceeds the maximum layout dimension",
        ));
    }
    let maximum = MAX_CONTAINER_QUERY_CONTAINERS.saturating_mul(2);
    if layout.placements.len() > maximum {
        return Err(ContainerQueryError::limit(format!(
            "solved layout placement count {} exceeds maximum {maximum}",
            layout.placements.len()
        )));
    }
    if layout.placements.is_empty() {
        return Err(ContainerQueryError::invalid(
            "solved layout must contain one retained root placement",
        ));
    }
    let viewport = crate::LayoutRect {
        x: 0,
        y: 0,
        width: layout.viewport.columns,
        height: layout.viewport.rows,
    };
    let mut ids = BTreeSet::new();
    let mut retained = BTreeSet::new();
    let mut ancestors = Vec::new();
    let mut retained_count = 0_usize;
    let mut overlay_count = 0_usize;
    let mut overlay_started = false;
    for (source_order, placement) in layout.placements.iter().enumerate() {
        validate_placement_fields(placement)?;
        if placement.clipped_rect.is_some_and(|clipped| !contains_rect(viewport, clipped)) {
            return Err(ContainerQueryError::invalid(
                "solved layout clipped rectangle exceeds its viewport",
            ));
        }
        if !ids.insert(placement.id) {
            return Err(ContainerQueryError::invalid(format!(
                "solved layout placement ID {} is duplicated",
                placement.id
            )));
        }
        if placement.source_order != source_order {
            return Err(ContainerQueryError::invalid(
                "solved layout source order must match placement order",
            ));
        }
        if placement.is_overlay {
            overlay_started = true;
            overlay_count = overlay_count.saturating_add(1);
            if overlay_count > MAX_CONTAINER_QUERY_CONTAINERS {
                return Err(ContainerQueryError::limit(format!(
                    "solved layout overlay count {overlay_count} exceeds maximum {MAX_CONTAINER_QUERY_CONTAINERS}"
                )));
            }
            validate_overlay(placement, &retained)?;
        } else {
            retained_count = retained_count.saturating_add(1);
            if retained_count > MAX_CONTAINER_QUERY_CONTAINERS {
                return Err(ContainerQueryError::limit(format!(
                    "solved layout retained count {retained_count} exceeds maximum {MAX_CONTAINER_QUERY_CONTAINERS}"
                )));
            }
            if overlay_started {
                return Err(ContainerQueryError::invalid(
                    "retained placements must precede overlay placements",
                ));
            }
            validate_retained(placement, source_order, &mut ancestors)?;
            retained.insert(placement.id);
        }
    }
    Ok(())
}

fn validate_overlay(
    placement: &LayoutPlacement,
    retained: &BTreeSet<u64>,
) -> Result<(), ContainerQueryError> {
    if placement.generation != 1
        || placement.owner_id.is_none()
        || placement.content_rect != placement.rect
        || placement.scroll_extent
            != (LayoutSize { width: placement.rect.width, height: placement.rect.height })
        || placement.scroll_offset != crate::LayoutScroll::default()
        || placement.scroll_axes != crate::LayoutScrollAxes::default()
    {
        return Err(ContainerQueryError::invalid(
            "overlay placement fields disagree with the solved overlay contract",
        ));
    }
    let owner_id = placement.owner_id.unwrap_or_default();
    if !retained.contains(&owner_id) {
        return Err(ContainerQueryError::invalid(format!(
            "overlay owner {owner_id} is absent from retained placements"
        )));
    }
    Ok(())
}

fn validate_retained(
    placement: &LayoutPlacement,
    source_order: usize,
    ancestors: &mut Vec<u64>,
) -> Result<(), ContainerQueryError> {
    if source_order == 0 {
        ancestors.push(placement.id);
        return Ok(());
    }
    let Some(owner_id) = placement.owner_id else {
        return Err(ContainerQueryError::invalid("non-root retained placements require an owner"));
    };
    let Some(owner_index) = ancestors.iter().rposition(|candidate| *candidate == owner_id) else {
        return Err(ContainerQueryError::invalid(format!(
            "retained owner {owner_id} is absent from the current preorder ancestry"
        )));
    };
    ancestors.truncate(owner_index.saturating_add(1));
    if ancestors.len() >= crate::MAX_LAYOUT_DEPTH {
        return Err(ContainerQueryError::limit(format!(
            "solved layout owner depth {} exceeds maximum {}",
            ancestors.len().saturating_add(1),
            crate::MAX_LAYOUT_DEPTH
        )));
    }
    ancestors.push(placement.id);
    Ok(())
}

pub(super) fn validate_placement_fields(
    placement: &LayoutPlacement,
) -> Result<(), ContainerQueryError> {
    if placement.id == 0 || placement.generation == 0 {
        return Err(ContainerQueryError::invalid(
            "solved layout IDs and generations must be non-zero",
        ));
    }
    if !placement.is_overlay
        && (placement.z_index != 0 || (placement.source_order == 0) != placement.owner_id.is_none())
    {
        return Err(ContainerQueryError::invalid(
            "retained placement ownership or paint order disagrees with its source order",
        ));
    }
    validate_rect(placement.rect, "solved layout rectangle")?;
    validate_rect(placement.content_rect, "solved layout content rectangle")?;
    if !contains_axis(
        placement.rect.x,
        placement.rect.width,
        placement.content_rect.x,
        placement.content_rect.width,
    ) || !contains_axis(
        placement.rect.y,
        placement.rect.height,
        placement.content_rect.y,
        placement.content_rect.height,
    ) {
        return Err(ContainerQueryError::invalid(
            "solved layout content rectangle exceeds its border box",
        ));
    }
    if let Some(clipped) = placement.clipped_rect {
        validate_rect(clipped, "solved layout clipped rectangle")?;
        if clipped.width == 0 || clipped.height == 0 || !contains_rect(placement.rect, clipped) {
            return Err(ContainerQueryError::invalid(
                "solved layout clipped rectangle must be non-empty and within its border box",
            ));
        }
    }
    if placement.visible != placement.clipped_rect.is_some() {
        return Err(ContainerQueryError::invalid(
            "solved layout visibility disagrees with its clipped rectangle",
        ));
    }
    if placement.scroll_extent.width > MAX_LAYOUT_DIMENSION
        || placement.scroll_extent.height > MAX_LAYOUT_DIMENSION
        || placement.scroll_offset.columns > placement.scroll_extent.width
        || placement.scroll_offset.rows > placement.scroll_extent.height
    {
        return Err(ContainerQueryError::limit(
            "solved layout scroll dimensions exceed the query bound",
        ));
    }
    if placement.scroll_extent.width < placement.content_rect.width
        || placement.scroll_extent.height < placement.content_rect.height
    {
        return Err(ContainerQueryError::invalid(
            "solved layout scroll extent is smaller than its content viewport",
        ));
    }
    let invalid_columns = if placement.scroll_axes.columns {
        placement.scroll_offset.columns
            > placement.scroll_extent.width.saturating_sub(placement.content_rect.width)
    } else {
        placement.scroll_offset.columns != 0
    };
    let invalid_rows = if placement.scroll_axes.rows {
        placement.scroll_offset.rows
            > placement.scroll_extent.height.saturating_sub(placement.content_rect.height)
    } else {
        placement.scroll_offset.rows != 0
    };
    if invalid_columns || invalid_rows {
        return Err(ContainerQueryError::invalid(
            "solved layout scroll offset disagrees with its extent and enabled axes",
        ));
    }
    Ok(())
}

fn validate_rect(rect: crate::LayoutRect, label: &str) -> Result<(), ContainerQueryError> {
    if rect.width > MAX_LAYOUT_DIMENSION || rect.height > MAX_LAYOUT_DIMENSION {
        return Err(ContainerQueryError::limit(format!(
            "{label} dimensions exceed maximum {MAX_LAYOUT_DIMENSION}"
        )));
    }
    let max = u64::from(MAX_LAYOUT_DIMENSION);
    if i64::from(rect.x).unsigned_abs() > max || i64::from(rect.y).unsigned_abs() > max {
        return Err(ContainerQueryError::limit(format!("{label} origin exceeds layout bounds")));
    }
    Ok(())
}

fn contains_axis(outer_start: i32, outer_size: u32, inner_start: i32, inner_size: u32) -> bool {
    inner_size == 0
        || (inner_start >= outer_start
            && i64::from(inner_start) + i64::from(inner_size)
                <= i64::from(outer_start) + i64::from(outer_size))
}

fn contains_rect(outer: crate::LayoutRect, inner: crate::LayoutRect) -> bool {
    contains_axis(outer.x, outer.width, inner.x, inner.width)
        && contains_axis(outer.y, outer.height, inner.y, inner.height)
}
pub(super) fn validate_name(name: Option<&str>, label: &str) -> Result<(), ContainerQueryError> {
    let Some(name) = name else { return Ok(()) };
    if name.is_empty()
        || name.len() > MAX_CONTAINER_QUERY_NAME_BYTES
        || name.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(ContainerQueryError::invalid(format!(
            "{label} must be 1..={MAX_CONTAINER_QUERY_NAME_BYTES} non-whitespace bytes"
        )));
    }
    Ok(())
}

/// Classification for query-runtime failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ContainerQueryErrorKind {
    /// The typed query input is malformed.
    InvalidInput,
    /// A bounded query budget was exceeded.
    LimitExceeded,
    /// A referenced container is absent.
    MissingContainer,
    /// A stable identity's generation is stale.
    StaleGeneration,
    /// The layout callback failed.
    LayoutFailure,
}

/// Error returned by query admission, measurement, or callback execution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerQueryError {
    kind: ContainerQueryErrorKind,
    message: String,
}

impl ContainerQueryError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn missing(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::MissingContainer, message: message.into() }
    }

    pub(super) fn stale(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::StaleGeneration, message: message.into() }
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> ContainerQueryErrorKind {
        self.kind
    }

    /// Return actionable failure text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ContainerQueryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ContainerQueryError {}

impl From<LayoutError> for ContainerQueryError {
    fn from(error: LayoutError) -> Self {
        let kind = match error.kind() {
            LayoutErrorKind::LimitExceeded => ContainerQueryErrorKind::LimitExceeded,
            LayoutErrorKind::InvalidInput => ContainerQueryErrorKind::InvalidInput,
            LayoutErrorKind::ArithmeticOverflow => ContainerQueryErrorKind::LayoutFailure,
        };
        Self { kind, message: error.to_string() }
    }
}
