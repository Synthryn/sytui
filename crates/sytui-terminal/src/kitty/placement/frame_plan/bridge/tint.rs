//! Text cells over a placeholder image, written again over the image's colour.
//!
//! A cell that holds a glyph shows no placeholder, so its own background would cut a hole into
//! the image under it. Where one opaque colour covers most of the cell, the bridge
//! writes the glyph again over that colour. The engine still believes the cell has its own
//! background, so the bridge keeps the bytes that put it back and writes them before the cell
//! bytes of the frame in which the cell stops being tinted.

use std::collections::BTreeMap;

use super::super::model::{
    KITTY_CURSOR_RESTORE, KITTY_CURSOR_SAVE, KittyFramePlacement, KittyFrameResource,
};
use super::KittyFrameBridge;
use crate::kitty_crop::KittyCropResult;
use crate::kitty_placeholder::{PlaceholderRect, encode_glyph_cell, encode_vacated_cells};
use crate::{KittyFrameEnvelope, KittyPlaceholderBackground, KittyStackingKey};

const RESET_STYLE: &str = "\x1b[0m";

/// One tinted text cell: the image colour behind it and the bytes that write it as the cell
/// stream last did.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct PlaceholderTint {
    color: (u8, u8, u8),
    restore: Box<str>,
}

/// The placeholder pictures of a frame in paint order, and what they show.
pub(super) type PaintedPictures<'a> = (
    &'a [(KittyStackingKey, KittyCropResult, KittyFramePlacement)],
    &'a BTreeMap<(u64, u64), &'a KittyFrameResource>,
);

/// The colour of the picture under paint order `key` at a screen cell: the highest of the
/// `placements` below it, given in paint order, that shows one opaque colour there.
pub(super) fn color_beneath(
    placements: &[(KittyStackingKey, KittyCropResult, KittyFramePlacement)],
    resources: &BTreeMap<(u64, u64), &KittyFrameResource>,
    key: KittyStackingKey,
    column: u32,
    row: u32,
) -> Option<KittyPlaceholderBackground> {
    let below = placements.partition_point(|(other, _, _)| *other < key);
    placements.get(..below)?.iter().rev().find_map(|(_, result, placement)| {
        let rect = PlaceholderRect::of(result.footprint).ok()?;
        let (column, row) = (column.checked_sub(rect.column)?, row.checked_sub(rect.row)?);
        if column >= rect.columns || row >= rect.rows {
            return None;
        }
        let resource = resources.get(&(placement.resource_id, placement.resource_generation))?;
        let own = KittyPlaceholderBackground::Default;
        let (red, green, blue) = cell_color(resource, result, column, row, own)?;
        Some(KittyPlaceholderBackground::Rgb(red, green, blue))
    })
}

/// Bracket cell writes so the cursor the cell stream relies on survives them.
fn bracketed(cells: &str) -> Vec<u8> {
    if cells.is_empty() {
        return Vec::new();
    }
    [KITTY_CURSOR_SAVE, cells.as_bytes(), RESET_STYLE.as_bytes(), KITTY_CURSOR_RESTORE].concat()
}

impl KittyFrameBridge {
    /// Bring the tinted text cells in line with the placeholder placements of this frame, each
    /// given with its paint order and lowered geometry in paint order; `resources` holds what
    /// they show.
    ///
    /// Returns the bytes that put back every cell whose tint was removed, bracketed for
    /// writing before the frame's cell bytes, and the bytes that tint cells, for writing
    /// inside the placeholder cell bracket. A cell the frame's cell bytes may have written
    /// (`cells_changed`) is tinted again. An erased screen holds no tint to put back.
    pub(super) fn retint(
        &mut self,
        placements: &[(KittyStackingKey, KittyCropResult, KittyFramePlacement)],
        resources: &BTreeMap<(u64, u64), &KittyFrameResource>,
        cells_changed: bool,
        screen_erased: bool,
    ) -> (Vec<u8>, Vec<u8>) {
        let before = std::mem::take(&mut self.placeholder_tints);
        let Some(backdrop) = self.placeholder_backdrop.as_deref() else {
            let restore = if screen_erased { Vec::new() } else { restore_all(&before) };
            return (restore, Vec::new());
        };
        let mut tints = BTreeMap::new();
        for (_, result, placement) in placements {
            let resource = resources.get(&(placement.resource_id, placement.resource_generation));
            let Some(resource) = resource else { continue };
            let Ok(rect) = PlaceholderRect::of(result.footprint) else { continue };
            for row in 0..rect.rows {
                for column in 0..rect.columns {
                    let cell = (rect.row + row, rect.column + column);
                    let Some(glyph) = backdrop.glyph_write(cell.1, cell.0) else { continue };
                    let own = backdrop.at(cell.1, cell.0);
                    // The topmost placement decides: its placeholder is the one the cells
                    // beside this one hold.
                    match cell_color(resource, result, column, row, own) {
                        Some(color) => {
                            let mut restore = String::new();
                            encode_glyph_cell(&mut restore, cell.1, cell.0, own, glyph);
                            tints.insert(cell, PlaceholderTint { color, restore: restore.into() });
                        }
                        None => {
                            tints.remove(&cell);
                        }
                    }
                }
            }
        }
        let mut restore = String::new();
        if !screen_erased {
            for (cell, tint) in &before {
                if !tints.contains_key(cell) {
                    restore.push_str(&tint.restore);
                }
            }
        }
        let mut write = String::new();
        for ((row, column), tint) in &tints {
            let written = !cells_changed
                && !screen_erased
                && before.get(&(*row, *column)).is_some_and(|before| before.color == tint.color);
            if written {
                continue;
            }
            if let Some(glyph) = backdrop.glyph_write(*column, *row) {
                let (red, green, blue) = tint.color;
                let color = KittyPlaceholderBackground::Rgb(red, green, blue);
                encode_glyph_cell(&mut write, *column, *row, color, glyph);
            }
        }
        if !write.is_empty() {
            write.push_str(RESET_STYLE);
        }
        self.placeholder_tints = tints;
        (bracketed(&restore), write.into_bytes())
    }

    /// Stop tinting: the bytes that put every tinted cell back, bracketed for writing before
    /// cell bytes.
    pub(super) fn untint(&mut self) -> Vec<u8> {
        restore_all(&std::mem::take(&mut self.placeholder_tints))
    }

    /// Append the cells the placeholder route writes after the frame's own: blanks where a
    /// placement left (`shown_before` are the cells placements held), the placeholder cells
    /// in paint order, then the tinted text cells.
    pub(super) fn push_placeholder_cells(
        &self,
        envelope: &mut KittyFrameEnvelope,
        shown_before: &[(u32, PlaceholderRect)],
        mut placeholder_cells: Vec<(KittyStackingKey, Vec<u8>)>,
        tint: Vec<u8>,
    ) {
        let vacated = self.placeholder_backdrop.as_deref().map_or_else(Vec::new, |backdrop| {
            let after =
                self.shown_placeholders().into_iter().map(|(_, rect)| rect).collect::<Vec<_>>();
            let before = shown_before.iter().map(|(_, rect)| *rect).collect::<Vec<_>>();
            encode_vacated_cells(&before, &after, backdrop)
        });
        if placeholder_cells.is_empty() && vacated.is_empty() && tint.is_empty() {
            return;
        }
        // Placeholder text is ordinary cell content: it goes after the
        // frame's cells so those cannot paint over it.
        placeholder_cells.sort_by_key(|(key, _)| *key);
        envelope.push_cells_after_graphics(KITTY_CURSOR_SAVE);
        envelope.push_cells_after_graphics(vacated);
        for (_, cells) in placeholder_cells {
            envelope.push_cells_after_graphics(cells);
        }
        envelope.push_cells_after_graphics(tint);
        envelope.push_cells_after_graphics(KITTY_CURSOR_RESTORE);
    }
}

fn restore_all(tints: &BTreeMap<(u32, u32), PlaceholderTint>) -> Vec<u8> {
    bracketed(&tints.values().map(|tint| &*tint.restore).collect::<String>())
}

/// The colour most of `resource` shows over one cell of the footprint of `result`, when it is
/// opaque and not the cell's `own` background. A cell without one colour, such as the edge of a
/// border or button, takes the colour that covers more than half of it.
fn cell_color(
    resource: &KittyFrameResource,
    result: &KittyCropResult,
    column: u32,
    row: u32,
    own: KittyPlaceholderBackground,
) -> Option<(u8, u8, u8)> {
    // The virtual placement stretches the source rectangle over the footprint.
    let span = |index: u32, cells: u32, origin: u32, extent: u32, limit: u32| {
        let (index, cells, extent) = (u64::from(index), u64::from(cells.max(1)), u64::from(extent));
        let start = u64::from(origin) + index * extent / cells;
        let end =
            (u64::from(origin) + ((index + 1) * extent).div_ceil(cells)).min(u64::from(limit));
        (start < end).then_some((usize::try_from(start).ok()?, usize::try_from(end).ok()?))
    };
    let source = result.source;
    let (left, right) =
        span(column, result.footprint.columns, source.x, source.width, resource.width)?;
    let (top, bottom) = span(row, result.footprint.rows, source.y, source.height, resource.height)?;
    let width = usize::try_from(resource.width).ok()?;
    let pixels = |y: usize, from: usize, to: usize| {
        let row = y.checked_mul(width)?;
        resource
            .rgba
            .get(row.checked_add(from)?.checked_mul(4)?..row.checked_add(to)?.checked_mul(4)?)
    };
    // A majority vote: the colour left standing is the one covering over half the cell, if any.
    let (mut main, mut lead) = ([0_u8; 4], 0_usize);
    for y in top..bottom {
        for pixel in pixels(y, left, right)?.as_chunks::<4>().0 {
            if lead == 0 {
                main = *pixel;
            }
            if *pixel == main {
                lead += 1;
            } else {
                lead -= 1;
            }
        }
    }
    let mut covered = 0_usize;
    for y in top..bottom {
        covered +=
            pixels(y, left, right)?.as_chunks::<4>().0.iter().filter(|p| **p == main).count();
    }
    if covered * 2 <= (bottom - top) * (right - left) {
        return None;
    }
    let [red, green, blue, alpha] = main;
    (alpha == u8::MAX && own != KittyPlaceholderBackground::Rgb(red, green, blue))
        .then_some((red, green, blue))
}
