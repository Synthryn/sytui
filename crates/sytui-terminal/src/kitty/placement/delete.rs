//! Kitty placement and image deletion commands.

use core::fmt;
use std::collections::BTreeMap;

use crate::{
    KittyAction, KittyCommand, KittyCommandError, KittyDeleteTarget, KittyField, KittyQueryId,
    TerminalImageResidency, TerminalPlacement, TerminalPlacementError,
};

/// Maximum commands in one bounded deletion plan.
pub(crate) const MAX_KITTY_DELETE_STEPS: usize =
    crate::MAX_TERMINAL_PLACEMENTS + crate::MAX_TERMINAL_IMAGE_RESIDENCIES;

/// Errors returned while building a Kitty deletion.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyDeleteError {
    /// A deletion plan exceeded its hard step bound.
    PlanLimitExceeded { steps: usize, maximum: usize },
    /// A placement belongs to another terminal session generation than its image.
    StaleSession { expected: u64, actual: u64 },
    /// The typed Kitty command rejected the request.
    Command(KittyCommandError),
    /// Two placements share one id.
    Placement(TerminalPlacementError),
}

impl fmt::Display for KittyDeleteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PlanLimitExceeded { steps, maximum } => {
                write!(f, "Kitty delete plan has too many steps: {steps} > {maximum}")
            }
            Self::StaleSession { expected, actual } => {
                write!(f, "Kitty delete session generation {actual} is stale; expected {expected}")
            }
            Self::Command(error) => error.fmt(f),
            Self::Placement(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for KittyDeleteError {}

impl From<KittyCommandError> for KittyDeleteError {
    fn from(error: KittyCommandError) -> Self {
        Self::Command(error)
    }
}

/// `d=i` removes placements and keeps the image data; `d=I` frees the data too.
fn delete_command(
    target: KittyDeleteTarget,
    image_id: KittyQueryId,
    placement_id: Option<KittyQueryId>,
) -> Result<KittyCommand, KittyDeleteError> {
    let mut fields = vec![KittyField::Delete(target), KittyField::ImageId(image_id)];
    fields.extend(placement_id.map(KittyField::PlacementId));
    Ok(KittyCommand::new(KittyAction::Delete).with_fields(fields)?)
}

/// Delete commands in the order to send them: placements before the image data.
#[derive(Debug)]
pub(crate) struct KittyDeletePlan {
    commands: Vec<KittyCommand>,
}

impl KittyDeletePlan {
    /// Delete one placement and keep its image.
    pub(crate) fn for_placement(placement: TerminalPlacement) -> Result<Self, KittyDeleteError> {
        let command = delete_command(
            KittyDeleteTarget::Image,
            placement.image().image_id(),
            Some(placement.id()),
        )?;
        Ok(Self { commands: vec![command] })
    }

    /// Delete those of `placements` that show `image`, then free the image.
    pub(crate) fn for_image(
        image: TerminalImageResidency,
        placements: impl IntoIterator<Item = TerminalPlacement>,
    ) -> Result<Self, KittyDeleteError> {
        let mut selected = BTreeMap::new();
        for placement in placements {
            if placement.session_generation() != image.session_generation() {
                return Err(KittyDeleteError::StaleSession {
                    expected: image.session_generation(),
                    actual: placement.session_generation(),
                });
            }
            if placement.image().key() != image.key() || placement.image_id() != image.image_id() {
                continue;
            }
            if !selected.contains_key(&placement.id())
                && selected.len() >= crate::MAX_TERMINAL_PLACEMENTS
            {
                return Err(KittyDeleteError::PlanLimitExceeded {
                    steps: selected.len().saturating_add(2),
                    maximum: MAX_KITTY_DELETE_STEPS,
                });
            }
            if selected.insert(placement.id(), placement).is_some() {
                return Err(KittyDeleteError::Placement(
                    TerminalPlacementError::IdentityCollision { placement_id: placement.id() },
                ));
            }
        }

        let mut commands = Vec::with_capacity(selected.len() + 1);
        for id in selected.into_keys() {
            commands.push(delete_command(KittyDeleteTarget::Image, image.image_id(), Some(id))?);
        }
        commands.push(delete_command(KittyDeleteTarget::FreeImage, image.image_id(), None)?);
        Ok(Self { commands })
    }

    /// Return all commands in cleanup order.
    pub(crate) fn commands(&self) -> impl Iterator<Item = &KittyCommand> {
        self.commands.iter()
    }
}

#[cfg(test)]
mod tests;
