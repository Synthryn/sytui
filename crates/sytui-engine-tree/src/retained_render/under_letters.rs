//! What the terminal draws under its own letters, where a picture hides it.
//!
//! Every picture is above the backgrounds of the cells and below their letters. Where a box is
//! drawn as one, it hides the background of a selected cell and the block of the terminal's
//! cursor, and the letter in their colour is left on the fill of the box. Pictures of their own put
//! both back between the box and the letters. The fill of a selection is one pixel, stretched over
//! the selected cells: a selection that grows only places it again.

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use sytui_engine_frame::ScreenBuffer;
use sytui_engine_text::CellRole;

use super::RasterCache;
use super::caret::{focused_text, free_source_order};
use super::flatten::repainted;
use super::lowering::effective_context_opacity;
use super::model::{RasterizedContext, intersect_rect};
use super::raster_key::RasterKey;
use super::text::{BLOCK_ALPHA, TextRaster};
use crate::{
    CompositeFrame, CursorShape, FramePipelineError, FramePipelineOptions, GraphicsBudget,
    GraphicsFrameResource, PaintNode, PaintOrder, PaintRect, PaintResourceRef, PictureCaret,
    PixelDimensions, ansi_rgb,
};

/// The painter position of each text that may hold selected letters, by the node it is from.
type SelectableTexts = BTreeMap<u64, usize>;

/// The texts whose letters may stand on a selection or on the block of the terminal's cursor.
pub(super) struct UnderLetters {
    selectable: SelectableTexts,
    focused: Option<Focused>,
}

/// The text of the focused field, whose caret is the terminal's cursor.
struct Focused {
    /// The painter position and the source order of the text.
    position: usize,
    text: u64,
    color: [u8; 3],
    opacity: u8,
}

/// What [`UnderLetters::place`] added.
pub(super) struct Placed {
    pub(super) any: bool,
    /// The caret that takes over from the terminal's cursor, and the order of its text.
    pub(super) caret: Option<(PictureCaret, u64)>,
}

impl UnderLetters {
    /// `cursor`: the terminal's cursor is the caret.
    pub(super) fn new(order: &PaintOrder<'_>, text: &TextRaster<'_>, cursor: bool) -> Self {
        let focused = if cursor { focused(order, text) } else { None };
        Self { selectable: selectable_texts(order, text), focused }
    }

    /// Add to `items` what they hide of the selection and the block caret in `composite`, each over
    /// the pictures under its text and under those above it.
    pub(super) fn place(
        &self,
        items: &mut Vec<RasterizedContext>,
        (composite, options): (&CompositeFrame, &FramePipelineOptions),
        (cell, budget): (PixelDimensions, GraphicsBudget),
        cache: &mut RasterCache,
    ) -> Result<Placed, FramePipelineError> {
        let limit = budget.max_placements.min(budget.max_resources).min(budget.max_surfaces);
        let before = items.len();
        // A cell that shows one image shows none under its letter.
        if !options.one_image_per_cell {
            fill_selected(items, &self.selectable, (composite.screen(), options), cell, limit)?;
        }
        let mut caret = None;
        if let Some(field) = self.focused.as_ref().filter(|_| items.len() < limit)
            && let Some((cells, color)) = block_cursor(composite, options.one_image_per_cell)
            && let Some(bounds) = in_pixels(cells, cell)
            && is_hidden(items, field.position, bounds)
        {
            let [red, green, blue] = color.unwrap_or(field.color);
            let alpha = u32::from(BLOCK_ALPHA) * u32::from(field.opacity) / 255;
            let pixel = [red, green, blue, u8::try_from(alpha).unwrap_or(BLOCK_ALPHA)];
            let key = RasterKey::derived(|hasher| {
                "block".hash(hasher);
                (pixel, bounds.width, bounds.height).hash(hasher);
            });
            let pixels = usize::try_from(u64::from(bounds.width) * u64::from(bounds.height));
            let resource = repainted(bounds, key, cache, || Some(pixel.repeat(pixels.ok()?)))?;
            if let Some(resource) = resource {
                let order = insert(items, field.position, bounds, resource);
                caret = Some((PictureCaret::Drawn(order), field.text));
            }
        }
        Ok(Placed { any: items.len() > before, caret })
    }
}

fn selectable_texts(order: &PaintOrder<'_>, text: &TextRaster<'_>) -> SelectableTexts {
    let entries = order.entries().iter().enumerate();
    entries
        .filter_map(|(position, entry)| match entry.node {
            PaintNode::NativeTextAnchor(anchor) if text.may_be_selected(anchor) => {
                Some((anchor.resource.get(), position))
            }
            _ => None,
        })
        .collect()
}

fn focused(order: &PaintOrder<'_>, text: &TextRaster<'_>) -> Option<Focused> {
    let (position, entry, anchor) = focused_text(order, text)?;
    Some(Focused {
        position,
        text: entry.node.stacking().order,
        color: text.letter_color(anchor)?,
        opacity: effective_context_opacity(order, entry.context),
    })
}

/// The cells of the letter under the terminal's cursor where that is a block, and its colour. Where a cell shows one image, only a blank
/// has room for the picture of a caret; the cursor shows on a letter, whose cell has none.
fn block_cursor(
    composite: &CompositeFrame,
    one_image_per_cell: bool,
) -> Option<(PaintRect, Option<[u8; 3]>)> {
    let cursor = composite.cursor()?;
    if !cursor.visible() || cursor.shape() != CursorShape::Block {
        return None;
    }
    let (row, column) = (cursor.row(), cursor.column());
    composite.screen().cell(row, column)?;
    let glyph = composite.screen().glyph_at(row, column);
    if one_image_per_cell && glyph.is_some_and(|glyph| !glyph.text().trim().is_empty()) {
        return None;
    }
    let width = u32::try_from(glyph.map_or(1, sytui_engine_frame::ScreenGlyph::width)).ok()?;
    let (x, y) = (i32::try_from(column).ok()?, i32::try_from(row).ok()?);
    Some((PaintRect::new(x, y, width, 1), cursor.color()))
}

/// Whether a picture under the text at `position` shows in `area`.
fn is_hidden(items: &[RasterizedContext], position: usize, area: PaintRect) -> bool {
    items.iter().any(|item| {
        item.painter_position <= position
            && item.visible.is_some_and(|shown| intersect_rect(shown, area).is_some())
    })
}

/// Add a picture under the letters of the text at `position`; returns its source order.
fn insert(
    items: &mut Vec<RasterizedContext>,
    position: usize,
    bounds: PaintRect,
    resource: GraphicsFrameResource,
) -> usize {
    let source_order = free_source_order(items);
    let picture = RasterizedContext {
        source_order,
        painter_position: position,
        visible: Some(bounds),
        opacity_orders: Vec::new(),
        text_orders: Vec::new(),
        placement_orders: Vec::new(),
        bounds,
        resource,
        inside: [Vec::new(), Vec::new(), Vec::new()],
    };
    let above = items.partition_point(|item| item.painter_position <= position);
    items.insert(above, picture);
    source_order
}

/// Add the fill of the selected cells of `texts` that a picture hides, up to `limit` pictures.
fn fill_selected(
    items: &mut Vec<RasterizedContext>,
    texts: &SelectableTexts,
    (screen, options): (&ScreenBuffer, &FramePipelineOptions),
    cell: PixelDimensions,
    limit: usize,
) -> Result<(), FramePipelineError> {
    let Some((red, green, blue)) = ansi_rgb(options.ansi.selection_colors.background) else {
        return Ok(());
    };
    if items.is_empty() || texts.is_empty() {
        return Ok(());
    }
    let hidden: Vec<Selected> = selected_cells(texts, screen, options)
        .into_iter()
        .filter_map(|area| Some(Selected { cells: in_pixels(area.cells, cell)?, ..area }))
        .filter(|area| is_hidden(items, area.position, area.cells))
        .take(limit.saturating_sub(items.len()))
        .collect();
    if hidden.is_empty() {
        return Ok(());
    }
    let mut hasher = DefaultHasher::new();
    ("selection", red, green, blue).hash(&mut hasher);
    let digest = hasher.finish().max(1);
    let reference = PaintResourceRef::image(digest, digest)
        .map_err(|error| FramePipelineError::Graphics(error.into()))?;
    let resource = GraphicsFrameResource::new(reference, 1, 1, vec![red, green, blue, u8::MAX])
        .map_err(FramePipelineError::Graphics)?;
    for Selected { position, cells } in hidden {
        insert(items, position, cells, resource.clone());
    }
    Ok(())
}

/// Selected cells of one text.
#[derive(Clone, Copy)]
struct Selected {
    /// The painter position of the text.
    position: usize,
    cells: PaintRect,
}

/// The selected cells whose letters the terminal draws, equal rows below one another as one area.
fn selected_cells(
    texts: &SelectableTexts,
    screen: &ScreenBuffer,
    options: &FramePipelineOptions,
) -> Vec<Selected> {
    let mut areas: Vec<Selected> = Vec::new();
    for row in 0..screen.rows() {
        let mut runs: Vec<Selected> = Vec::new();
        for column in 0..screen.columns() {
            let Some(position) = selected_text(texts, screen, options, (row, column)) else {
                continue;
            };
            let (Ok(x), Ok(y)) = (i32::try_from(column), i32::try_from(row)) else { continue };
            match runs.last_mut() {
                Some(run)
                    if run.position == position
                        && run.cells.x.saturating_add_unsigned(run.cells.width) == x =>
                {
                    run.cells.width += 1;
                }
                _ => runs.push(Selected { position, cells: PaintRect::new(x, y, 1, 1) }),
            }
        }
        for run in runs {
            let continued = areas.iter_mut().rev().find(|area| {
                area.position == run.position
                    && (area.cells.x, area.cells.width) == (run.cells.x, run.cells.width)
                    && area.cells.y.saturating_add_unsigned(area.cells.height) == run.cells.y
            });
            match continued {
                Some(area) => area.cells.height += 1,
                None => areas.push(run),
            }
        }
    }
    areas
}

/// The painter position of the text whose letter the terminal draws selected in a cell.
fn selected_text(
    texts: &SelectableTexts,
    screen: &ScreenBuffer,
    options: &FramePipelineOptions,
    (row, column): (usize, usize),
) -> Option<usize> {
    let cell = screen.cell(row, column)?;
    // The selection of the screen is not in the cells yet; it takes a wide letter whole.
    let on_screen = || {
        let head = match cell.role() {
            CellRole::Continuation { head_column } => head_column,
            CellRole::Head | CellRole::Empty => column,
        };
        let width = screen.glyph_at(row, column).map_or(1, sytui_engine_frame::ScreenGlyph::width);
        options.selection.is_some_and(|selection| {
            cell.selectable() && (head..head + width).any(|column| selection.contains(row, column))
        })
    };
    if cell.is_empty() || !(cell.selected() || on_screen()) {
        return None;
    }
    // A picture of the letters has their fill in it.
    if options.ansi.styles.get(cell.style()).conceal {
        return None;
    }
    texts.get(&screen.glyph_at(row, column)?.source_owner()?).copied()
}

fn in_pixels(cells: PaintRect, cell: PixelDimensions) -> Option<PaintRect> {
    Some(PaintRect::new(
        cells.x.checked_mul(i32::try_from(cell.width()).ok()?)?,
        cells.y.checked_mul(i32::try_from(cell.height()).ok()?)?,
        cells.width.checked_mul(cell.width())?,
        cells.height.checked_mul(cell.height())?,
    ))
}
