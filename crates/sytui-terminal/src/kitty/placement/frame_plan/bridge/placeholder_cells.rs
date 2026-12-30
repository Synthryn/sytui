//! The placeholder cells a frame writes: those its cell bytes replaced, those of placements that
//! changed, and those a placement that left was shown over.

use std::collections::BTreeSet;

use super::super::validation::{KittyFramePlanError, KittyFramePlanErrorKind};
use super::KittyFrameBridge;
use super::tint::{PaintedPictures, color_beneath};
use crate::kitty_placeholder::{PlaceholderRect, TouchedCells, encode_placeholder_cells};
use crate::{KittyStackingKey, TerminalPlacement};

/// One placement to show through placeholder cells.
pub(super) struct PlaceholderPlacement {
    pub(super) key: KittyStackingKey,
    pub(super) token: TerminalPlacement,
    pub(super) rect: PlaceholderRect,
    /// The cell of the virtual placement's box that the first cell of `rect` shows.
    pub(super) origin: (u32, u32),
    /// Whether the terminal has not seen this placement as it is now.
    pub(super) changed: bool,
}

impl KittyFrameBridge {
    /// Every current placement's id with the cells it shows through placeholders.
    pub(super) fn shown_placeholders(&self) -> Vec<(u32, PlaceholderRect)> {
        self.placement_tokens
            .iter()
            .filter_map(|(id, token)| {
                let footprint = self.placement_geometry.get(id)?.footprint;
                Some((token.id().get(), PlaceholderRect::of(footprint).ok()?))
            })
            .collect()
    }

    /// The placeholder cells of `placements` to write, in paint order. `before` is what the
    /// terminal showed, and `touched` the cells the frame's own bytes write.
    pub(super) fn encode_touched_placeholders(
        &self,
        placements: &[PlaceholderPlacement],
        before: &[(u32, PlaceholderRect)],
        (pictures, resources): PaintedPictures<'_>,
        mut touched: TouchedCells,
    ) -> Result<Vec<(KittyStackingKey, Vec<u8>)>, KittyFramePlanError> {
        let kept =
            placements.iter().map(|placement| placement.token.id().get()).collect::<BTreeSet<_>>();
        // What lay under a placement that left, or under one drawn again, has to show again.
        for (_, rect) in before.iter().filter(|(id, _)| !kept.contains(id)) {
            touched.add_rect(*rect);
        }
        for placement in placements.iter().filter(|placement| placement.changed) {
            touched.add_rect(placement.rect);
        }
        let mut written = Vec::new();
        for placement in placements {
            let cells = encode_placeholder_cells(
                placement.token.image_id().get(),
                placement.token.id().get(),
                placement.rect,
                placement.origin,
                self.placeholder_backdrop.as_deref(),
                |column, row| color_beneath(pictures, resources, placement.key, column, row),
                &touched,
            )
            .map_err(|reason| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, reason)
            })?;
            if !cells.is_empty() {
                written.push((placement.key, cells));
            }
        }
        Ok(written)
    }
}
