use std::collections::{BTreeMap, BTreeSet};

use crate::{LayoutPlacement, LayoutPlacements, LayoutResult};

use super::model::{ContainerIdentity, ContainerQueryMeasurement, ContainerQueryTarget};
use super::validation::{ContainerQueryError, validate_layout};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct LayoutIdentity {
    pub(super) viewport: crate::LayoutViewport,
    pub(super) placements: LayoutPlacements,
    pub(super) active_conditions: Vec<String>,
}

pub(super) fn layout_identity(
    layout: &LayoutResult,
) -> Result<LayoutIdentity, ContainerQueryError> {
    validate_layout(layout)?;
    Ok(LayoutIdentity {
        viewport: layout.viewport,
        placements: layout.placements.clone(),
        active_conditions: layout.active_conditions.clone(),
    })
}

pub(super) fn placements_by_id(
    layout: &LayoutResult,
) -> Result<BTreeMap<u64, &LayoutPlacement>, ContainerQueryError> {
    validate_layout(layout)?;
    let mut placements = BTreeMap::new();
    for placement in &layout.placements {
        if placements.insert(placement.id, placement).is_some() {
            return Err(ContainerQueryError::invalid(format!(
                "solved layout placement ID {} is duplicated",
                placement.id
            )));
        }
    }
    Ok(placements)
}

pub(super) fn ancestors_of<'a>(
    consumer: &'a LayoutPlacement,
    placements: &BTreeMap<u64, &'a LayoutPlacement>,
) -> Result<Vec<ContainerIdentity>, ContainerQueryError> {
    let mut ancestors = Vec::new();
    let mut current = consumer.owner_id;
    let mut seen = BTreeSet::new();
    while let Some(owner_id) = current {
        if !seen.insert(owner_id) {
            return Err(ContainerQueryError::invalid("solved layout owner chain contains a cycle"));
        }
        let owner = placements.get(&owner_id).ok_or_else(|| {
            ContainerQueryError::invalid(format!(
                "solved layout owner {owner_id} is absent from placements"
            ))
        })?;
        if owner.is_overlay {
            return Err(ContainerQueryError::invalid("overlay cannot own a query consumer"));
        }
        ancestors.push(ContainerIdentity::new(owner.id, owner.generation));
        current = owner.owner_id;
    }
    Ok(ancestors)
}

pub(super) struct TargetResolution {
    pub(super) selected: Option<ContainerIdentity>,
    pub(super) inspected: Vec<ContainerIdentity>,
}

pub(super) fn resolve_target(
    target: &ContainerQueryTarget,
    ancestors: &[ContainerIdentity],
    containers: &BTreeMap<ContainerIdentity, ContainerQueryMeasurement>,
) -> TargetResolution {
    let mut inspected = Vec::new();
    match target {
        ContainerQueryTarget::Nearest => {
            for identity in ancestors {
                inspected.push(*identity);
                if containers.contains_key(identity) {
                    return TargetResolution { selected: Some(*identity), inspected };
                }
            }
        }
        ContainerQueryTarget::Identity(identity) => {
            for candidate in ancestors {
                inspected.push(*candidate);
                if candidate == identity && containers.contains_key(candidate) {
                    return TargetResolution { selected: Some(*candidate), inspected };
                }
            }
        }
        ContainerQueryTarget::Named(name) => {
            for identity in ancestors {
                inspected.push(*identity);
                if containers
                    .get(identity)
                    .is_some_and(|container| container.name.as_deref() == Some(name.as_str()))
                {
                    return TargetResolution { selected: Some(*identity), inspected };
                }
            }
        }
    }
    TargetResolution { selected: None, inspected }
}
