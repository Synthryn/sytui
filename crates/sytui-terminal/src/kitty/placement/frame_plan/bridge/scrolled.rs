//! Placements taken off the screen before it scrolls and put back after it.

use super::super::model::{KITTY_CURSOR_RESTORE, KITTY_CURSOR_SAVE};
use super::super::validation::{
    KittyFramePlanError, KittyFramePlanErrorKind, absolute_cursor_position,
};
use super::KittyFrameBridge;
use super::supported::{direct_placement, push_frees};
use crate::kitty_delete::KittyDeletePlan;
use crate::{KittyProbeCapabilities, TerminalTextGeometryCapabilities};

/// What to write around a scroll so that the images end up where their rows do.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KittyScrollGuard {
    /// Takes every placement off the screen. The terminal keeps the images.
    pub before: Vec<u8>,
    /// Places them again, and leaves the cursor where it was.
    pub after: Vec<u8>,
}

impl KittyFrameBridge {
    /// The bytes around a scroll of rows that hold images. Terminals move a placement with a line
    /// feed but not with inserted lines, and cut one that a margin crosses, so none is left to
    /// scroll. Empty where placeholder cells carry the images: they scroll as text. The rows end up
    /// `down` rows further down than the images were placed for.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained placement was made for another session generation or cell
    /// size than the given evidence.
    pub fn scroll_guard(
        &self,
        geometry: &TerminalTextGeometryCapabilities,
        graphics: &KittyProbeCapabilities,
        down: u16,
    ) -> Result<KittyScrollGuard, KittyFramePlanError> {
        if self.placement_mode.is_placeholder() || self.placement_tokens.is_empty() {
            return Ok(KittyScrollGuard::default());
        }
        let invalid =
            |error: String| KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error);
        let mut before = self.envelope(Vec::new());
        let mut after = self.envelope(Vec::new());
        after.push_graphics(KITTY_CURSOR_SAVE);
        for (id, token) in &self.placement_tokens {
            let Some(result) = self.placement_geometry.get(id) else {
                continue;
            };
            if geometry.observed.cell_dimensions != Some(result.cell) {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::Geometry,
                    "the image was placed for another cell size",
                ));
            }
            let delete = KittyDeletePlan::for_placement(*token)
                .map_err(|error| invalid(error.to_string()))?;
            push_frees(&delete.commands().cloned().collect::<Vec<_>>(), &mut before)?;
            let mut footprint = result.footprint;
            footprint.y += i32::from(down);
            after.push_graphics(absolute_cursor_position(footprint)?);
            after
                .push_command(&direct_placement(*token, *result, geometry, graphics)?)
                .map_err(|error| invalid(error.to_string()))?;
        }
        after.push_graphics(KITTY_CURSOR_RESTORE);
        Ok(KittyScrollGuard { before: before.into_bytes(), after: after.into_bytes() })
    }
}
