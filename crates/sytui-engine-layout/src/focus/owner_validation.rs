//! Validation of focus owners and targets against the geometry index.

use super::{
    BTreeMap, FocusGeometryError, FocusTarget, GeometryFailure, GeometryLookup, LayoutPlacement,
    LayoutRect, MAX_FOCUS_DEPTH, MAX_FOCUS_TARGETS, visible_rect,
};

/// # Errors
///
/// Returns [`GeometryFailure`] when the input or the current state is rejected.
pub fn validate_owners(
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

/// # Errors
///
/// Returns [`GeometryFailure`] when the input or the current state is rejected.
pub fn validate_target(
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

pub(super) fn effectively_inert(
    index: &impl GeometryLookup,
    id: u64,
) -> Result<bool, GeometryFailure> {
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

/// # Errors
///
/// Returns [`GeometryFailure`] when the input or the current state is rejected.
pub fn geometry_eligible(index: &impl GeometryLookup, id: u64) -> Result<bool, GeometryFailure> {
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
pub(super) struct GeometryIndex<'placements, 'targets> {
    pub(super) placements: BTreeMap<u64, &'placements LayoutPlacement>,
    pub(super) targets: BTreeMap<u64, &'targets FocusTarget>,
}

impl<'placements, 'targets> GeometryIndex<'placements, 'targets> {
    pub(super) fn admit(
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

    pub(super) fn placement(&self, id: u64) -> Result<&LayoutPlacement, FocusGeometryError> {
        self.placements
            .get(&id)
            .copied()
            .ok_or_else(|| FocusGeometryError::invalid("focus geometry ID does not exist"))
    }

    pub(super) fn target(&self, id: u64) -> Result<&FocusTarget, FocusGeometryError> {
        self.targets
            .get(&id)
            .copied()
            .ok_or_else(|| FocusGeometryError::invalid("focus source metadata does not exist"))
    }

    pub(super) fn effectively_inert(&self, id: u64) -> Result<bool, FocusGeometryError> {
        Ok(effectively_inert(self, id)?)
    }

    pub(super) fn modal_allowed(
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

/// # Errors
///
/// Returns [`GeometryFailure`] when the input or the current state is rejected.
pub fn validate_placement(placement: &LayoutPlacement) -> Result<(), GeometryFailure> {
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

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn validate_rect(rect: LayoutRect) -> Result<(), GeometryFailure> {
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

pub(super) fn contains_rect(outer: LayoutRect, inner: LayoutRect) -> bool {
    let outer_right = i64::from(outer.x) + i64::from(outer.width);
    let outer_bottom = i64::from(outer.y) + i64::from(outer.height);
    let inner_right = i64::from(inner.x) + i64::from(inner.width);
    let inner_bottom = i64::from(inner.y) + i64::from(inner.height);
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner_right <= outer_right
        && inner_bottom <= outer_bottom
}
