//! Per-frame cell text layout for each placement.
//!
//! Paint nodes name where text, fills and borders go, but a cell frame also
//! needs shaped text (wrapping, input scroll, caret, selection, wide
//! graphemes). This module lays text out from the retained tree once per frame
//! and keys the result by the placement source order the paint nodes carry, so
//! the cell backend consumes the paint list plus this table. Colors and glyph
//! profiles travel on the paint nodes themselves.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

use sytui_engine_core::SaturatingFrom;
use sytui_protocol::{NodeId, PropertyValue};

use super::{FramePipelineError, FramePipelineOptions, drawn_text, text_for_node};
use crate::layout_mapping::{display_size, line_glyph, proportional_request};
use crate::retained_render::{LineStyle, ProportionalText};
use crate::{
    EngineError, EngineState, InlineFragment, LayoutRect, LayoutResult, NodeKind, RowSeat,
    TextAlign, TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnicodeProfile,
    VisualLayer,
};

mod input;
mod memo;
mod overlay_budget;
mod run;
mod source_map;

use input::{input_layout_options, input_viewport};
pub(crate) use memo::TextFrameCache;
use overlay_budget::{
    estimate_overlay_frame_bytes, overlay_memory_limit_error, overlay_metadata_bytes,
};
pub(crate) use run::{has_source_text, text_run_for_node};
use run::{painted_flow_text, painted_run, shared_line_text};

/// Shaped text and overlay membership for every visible placement of one frame.
#[derive(Debug, Default)]
pub(crate) struct CellSidecar {
    text: BTreeMap<u64, TextFrame>,
    overlay_layers: BTreeMap<u64, VisualLayer>,
    overflowing: BTreeSet<u64>,
    pub(super) hidden_fallback_orders: BTreeSet<u64>,
    /// Pictures leave their boxes blank while the terminal is still proving graphics.
    pub(super) graphics_pending: bool,
    pub(super) icon_cells: BTreeMap<u64, (crate::PaintRect, Option<String>, TextStyle)>,
}

impl CellSidecar {
    /// The laid-out text of the placement with this paint source order.
    pub(crate) fn text(&self, order: u64) -> Option<&TextFrame> {
        self.text.get(&order)
    }

    /// Replace the text of the placements `wanted` names with one grapheme per cell. Proportional
    /// frames seat several letters in one cell, which cells cannot show; text the terminal does
    /// not draw as pixels this frame must be whole in cells instead. Lines keep their shaped
    /// breaks, so rows still fit the box; a line may run past the box's right edge.
    pub(super) fn lay_out_one_per_cell(
        &mut self,
        state: &EngineState,
        options: &FramePipelineOptions,
        layout: &LayoutResult,
        (proportional, wanted): (&ProportionalText, impl Fn(u64) -> bool),
    ) -> Result<(), FramePipelineError> {
        let scratch = RefCell::new(TextFrameCache::default());
        let cells = proportional.one_per_cell();
        let fallback = build_cell_sidecar(state, options, layout, (Some(&cells), &scratch))?;
        for (order, frame) in fallback.text {
            if wanted(order) {
                self.text.insert(order, frame);
                self.overflowing.insert(order);
            }
        }
        Ok(())
    }

    /// Whether the placement's text is laid out one grapheme per cell, and may run past its box.
    pub(super) fn is_overflowing(&self, order: u64) -> bool {
        self.overflowing.contains(&order)
    }

    /// The visual layer of an overlay placement, or `None` for regular content.
    pub(super) fn overlay_layer(&self, order: u64) -> Option<VisualLayer> {
        self.overlay_layers.get(&order).copied()
    }
}

/// `proportional` carries the fonts and device cell on the pixel route, where text in a
/// proportional face is laid out by its shaped widths.
pub(crate) fn build_cell_sidecar(
    state: &EngineState,
    options: &FramePipelineOptions,
    layout: &LayoutResult,
    (proportional, text_frames): (Option<&ProportionalText>, &RefCell<TextFrameCache>),
) -> Result<CellSidecar, FramePipelineError> {
    let clip_chain = crate::CrossPlaneClipChain::new();
    let visibilities = clip_chain
        .resolve_placements(layout)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    let overlay_plans = plan_overlay_paint(state, layout, options.profile, &visibilities)?;
    let mut overlay_frames: BTreeMap<OverlayPaintKey, TextFrame> = BTreeMap::new();
    let mut materialized_frame_bytes = 0_usize;
    let metadata_bytes = overlay_metadata_bytes(layout, overlay_plans.len())?;
    let mut sidecar = CellSidecar::default();
    let mut memo = text_frames.borrow_mut().begin();
    for (placement, visibility) in layout.placements.iter().zip(&visibilities) {
        if !placement.visible || placement.rect.width == 0 || placement.rect.height == 0 {
            continue;
        }
        let Some(node) = retained_paint_source(state, placement)? else {
            continue;
        };
        let order = u64::try_from(placement.source_order).unwrap_or(u64::MAX);
        if node.properties.contains_key(crate::rich_media::ICON_NAME) {
            let bounds = placement.content_rect;
            // The application's own glyph wins over the bundled one; either must fit its box.
            let own = match node.properties.get(crate::rich_media::ICON_GLYPH) {
                Some(PropertyValue::Text(glyph)) => Some(glyph.as_str()),
                _ => None,
            };
            let bundled = match node.properties.get(crate::rich_media::ICON_NAME) {
                Some(PropertyValue::Text(name)) => crate::glyph(name.as_str(), node.resolved_ascii),
                _ => None,
            };
            let glyph = own
                .filter(|glyph| {
                    let width = options.profile.cell_width(glyph);
                    crate::segment_utf8(glyph.as_bytes(), options.profile).clusters().len() == 1
                        && (1..=2).contains(&width)
                        && width <= bounds.width as usize
                })
                .or(bundled)
                .map(str::to_owned);
            sidecar.icon_cells.insert(
                order,
                (
                    crate::PaintRect::new(bounds.x, bounds.y, bounds.width, bounds.height),
                    glyph,
                    crate::node_compact::compact_style_for_node(node),
                ),
            );
        }
        if placement.is_overlay {
            sidecar.overlay_layers.insert(order, overlay_visual_layer(placement.z_index));
        }
        let parts = layout.placements.fragments(placement.id);
        // An edited input needs its caret, selection and scroll offset, and text on shared lines
        // its parts, which the shared overlay frames leave out.
        let is_shared = placement.is_overlay
            && parts.is_none()
            && !node.properties.contains_key("inputFocused");
        let frame = if is_shared {
            let text = visibility.and_then(|_| {
                text_for_node(node).filter(|text| {
                    !text.is_empty()
                        && placement.content_rect.width != 0
                        && placement.content_rect.height != 0
                })
            });
            text.map(|text| {
                overlay_text_frame(
                    node,
                    placement,
                    text,
                    options.profile,
                    &overlay_plans,
                    &mut overlay_frames,
                    &mut materialized_frame_bytes,
                    (metadata_bytes, proportional),
                )
            })
            .transpose()?
        } else {
            memo.frame(
                node,
                (placement, parts),
                (visibility.is_some(), options.profile, proportional),
                || {
                    text_frame_for_node(
                        node,
                        (placement, parts.map(|parts| &**parts)),
                        visibility.is_some(),
                        options.profile,
                        proportional,
                    )
                },
            )?
        };
        if let Some(frame) = frame {
            sidecar.text.insert(order, frame);
        }
    }
    text_frames.borrow_mut().finish(memo);
    Ok(sidecar)
}

pub(crate) fn text_frame_for_node(
    node: &crate::node::RetainedNode,
    (placement, parts): (&crate::LayoutPlacement, Option<&[InlineFragment]>),
    visible: bool,
    profile: UnicodeProfile,
    proportional: Option<&ProportionalText>,
) -> Result<Option<TextFrame>, FramePipelineError> {
    let Some(text) = visible
        .then(|| {
            drawn_text(node, parts).filter(|text| {
                // A focused empty input needs a frame so its caret can be materialized.
                !text.is_empty()
                    || (node.kind == NodeKind::Text
                        && matches!(
                            node.properties.get("inputFocused"),
                            Some(PropertyValue::Bool(true))
                        ))
            })
        })
        .flatten()
    else {
        return Ok(None);
    };
    if placement.content_rect.width == 0 || placement.content_rect.height == 0 {
        return Ok(None);
    }
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout placement width cannot be represented by the frame pipeline",
        ))
    })?;
    let height = usize::try_from(placement.content_rect.height).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout placement height cannot be represented by the frame pipeline",
        ))
    })?;
    let shape = proportional
        .filter(|_| !node.resolved_text_scale)
        .and_then(|proportional| ProportionalShape::of(node, proportional));
    if let Some(parts) = parts {
        return shared_lines_frame(node, text, (placement, parts), (width, height), profile, shape);
    }
    if let Some(shape) = shape {
        return shape.frame(node, text, (width, height), profile, None).map(Some);
    }
    let viewport = input_viewport(node)?;
    if node.resolved_text_scale && viewport.is_none() {
        // The terminal draws each grapheme as a 2x2 block, so the text is laid out in half
        // the columns. Text that would wrap does not fit and is drawn at the normal size.
        if let Some(frame) = lay_out_cells(node, text, width / 2, profile, None)?
            && frame.rows() == 1
        {
            return Ok(Some(frame.scaled(2, width, |style| style)?));
        }
        let frame = lay_out_cells(node, text, width, profile, None)?;
        return Ok(frame
            .map(|frame| frame.scaled(1, width, crate::without_text_scale))
            .transpose()?);
    }
    lay_out_cells(node, text, width, profile, viewport.map(|viewport| (height, viewport)))
}

/// The text of a node that shares its lines, one row for each part.
pub(crate) fn shared_rows(
    node: &crate::node::RetainedNode,
    text: &str,
    parts: &[InlineFragment],
    profile: UnicodeProfile,
) -> Result<TextFrame, FramePipelineError> {
    let shown = shared_line_text(parts);
    let widest = crate::layout_mapping::text_cells(&shown).map_or(1, |(widest, _)| widest);
    let run = painted_run(node, text, Some(&shown))?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let options = input_layout_options(node, text, buffer.source_length())?;
    let width = widest.clamp(1, crate::MAX_LINE_COLUMNS);
    Ok(buffer.layout_with_alignment(width, options, TextAlign::Start)?)
}

/// The text of a node that shares its lines, each part on the cells its line gave it.
fn shared_lines_frame(
    node: &crate::node::RetainedNode,
    text: &str,
    (placement, parts): (&crate::LayoutPlacement, &[InlineFragment]),
    (width, height): (usize, usize),
    profile: UnicodeProfile,
    shape: Option<ProportionalShape<'_>>,
) -> Result<Option<TextFrame>, FramePipelineError> {
    if parts.is_empty() {
        return Ok(None);
    }
    let rows = shared_rows(node, text, parts, profile)?;
    let edge = placement.content_rect.x.abs_diff(placement.rect.x);
    let above = placement.content_rect.y.abs_diff(placement.rect.y);
    let seats: Vec<RowSeat> = parts.iter().map(|part| seat_of(part, (edge, above))).collect();
    let size = (width, height);
    if node.resolved_text_scale {
        // The terminal draws each grapheme as a 2x2 block.
        let rows = rows.scaled(2, rows.columns().saturating_mul(2), |style| style)?;
        return Ok(Some(rows.seated(size, 2, &seats, None)?));
    }
    let phrases = shape.as_ref().and_then(|shape| shape.style.left_to_right());
    Ok(Some(match shape.filter(|shape| !shape.proportional.is_one_per_cell()) {
        Some(shape) => rows.seated(
            size,
            1,
            &seats,
            Some(&mut |part, row, offsets| {
                let phrase = phrases.as_ref().filter(|_| parts[part].ltr);
                shape.proportional.boundary_cells(row, offsets, phrase.unwrap_or(&shape.style))
            }),
        )?,
        None => rows.seated(size, 1, &seats, None)?,
    }))
}

/// One node's text in one cell per column, wrapped at `width`; `input` adds a scrolled input
/// viewport of `height` rows.
fn lay_out_cells(
    node: &crate::node::RetainedNode,
    text: &str,
    width: usize,
    profile: UnicodeProfile,
    input: Option<(usize, (usize, usize, sytui_engine_text::InputWrap))>,
) -> Result<Option<TextFrame>, FramePipelineError> {
    if width == 0 {
        return Ok(None);
    }
    let painted = painted_flow_text(node, text, width, None)?;
    let alignment = node.text_side();
    if node.resolved_rtl
        && input.is_none()
        && !has_source_text(node)
        && !node.properties.contains_key("value")
        && !node.properties.contains_key("inputFocused")
    {
        let shown = painted.as_deref().unwrap_or(text);
        return right_to_left_frame(node, text, (shown, alignment), width, profile).map(Some);
    }
    let run = painted_run(node, text, painted.as_deref())?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let layout_options = input_layout_options(node, text, buffer.source_length())?;
    let frame = if let Some((height, (top_line, left_column, wrap))) = input {
        buffer.layout_with_input_viewport(
            (width, height),
            top_line,
            left_column,
            wrap,
            layout_options,
            alignment,
        )?
    } else {
        buffer.layout_with_alignment(width, layout_options, alignment)?
    };
    Ok(Some(frame))
}

/// The lines `shown` of a right-to-left node's text, their words in the order they are read in.
fn right_to_left_frame(
    node: &crate::node::RetainedNode,
    text: &str,
    (shown, alignment): (&str, TextAlign),
    width: usize,
    profile: UnicodeProfile,
) -> Result<TextFrame, FramePipelineError> {
    let align = match alignment {
        TextAlign::Start => crate::LayoutTextAlign::Start,
        TextAlign::Center => crate::LayoutTextAlign::Center,
        TextAlign::End | TextAlign::EndBeforeCaret => crate::LayoutTextAlign::End,
    };
    let parts = crate::right_to_left_parts(shown, width, align, node.resolved_ascii);
    let seats: Vec<RowSeat> = parts.iter().map(|part| seat_of(part, (0, 0))).collect();
    let rows = shown.split('\n').count();
    Ok(shared_rows(node, text, &parts, profile)?.seated((width, rows), 1, &seats, None)?)
}

/// Where a part of a text sits in its content, which starts `edge` columns and `above` rows into
/// the box of the text.
fn seat_of(part: &InlineFragment, (edge, above): (u32, u32)) -> RowSeat {
    let cells = |cells: u32| usize::try_from(cells).unwrap_or(usize::MAX);
    RowSeat {
        row: cells(part.y.saturating_sub(above)),
        column: cells((part.x + part.inset).saturating_sub(edge)),
        lead: f32::saturating_from(part.lead) / 64.0,
    }
}

/// One node's proportional text: its shaped face and the fonts that shape it.
struct ProportionalShape<'a> {
    proportional: &'a ProportionalText,
    style: LineStyle,
}

impl<'a> ProportionalShape<'a> {
    /// The shape of `node`'s text, unless cells draw it.
    fn of(node: &crate::node::RetainedNode, proportional: &'a ProportionalText) -> Option<Self> {
        let request = proportional_request(node, proportional.foreground_known())?;
        let style = LineStyle::new(request, line_glyph(node, proportional.cell()));
        Some(Self { proportional, style })
    }

    /// Lay `text` out on the pixel route: lines break where shaped widths run out, each line is
    /// laid one grapheme per cell, then re-seated on the cells its glyphs cover.
    /// `(width, height)` is the box in cells; `row_limit` bounds an overlay's rows.
    fn frame(
        &self,
        node: &crate::node::RetainedNode,
        text: &str,
        (width, height): (usize, usize),
        profile: UnicodeProfile,
        row_limit: Option<usize>,
    ) -> Result<TextFrame, FramePipelineError> {
        let measure = self.proportional.measure(&self.style);
        let painted = painted_flow_text(node, text, width, Some(&measure))?;
        let shown = painted.as_deref().unwrap_or(text);
        let run = painted_run(node, text, painted.as_deref())?;
        let buffer = TextRunBuffer::new(&[run], profile)?;
        let alignment = node.text_side();
        let options = if row_limit.is_some() {
            TextLayoutOptions::default()
        } else {
            input_layout_options(node, text, buffer.source_length())?
        };
        let unit = if let Some((top_line, left_column, wrap)) = input_viewport(node)? {
            buffer.layout_with_input_viewport(
                (width, height),
                top_line,
                left_column,
                wrap,
                options,
                TextAlign::Start,
            )?
        } else {
            // Lines are already broken by shaped width; one grapheme per cell must not wrap them.
            let wide = crate::layout_mapping::text_cells(shown).map_or(width, |(widest, _)| widest);
            let wide = wide.max(width).min(crate::MAX_LINE_COLUMNS);
            match row_limit {
                Some(rows) => buffer.layout_with_row_limit_and_alignment(
                    wide,
                    options,
                    rows,
                    TextAlign::Start,
                )?,
                None => buffer.layout_with_alignment(wide, options, TextAlign::Start)?,
            }
        };
        if self.proportional.is_one_per_cell() {
            return Ok(unit);
        }
        let rows_per_line = usize::try_from(display_size(node)).unwrap_or(1);
        // A field's value keeps its glyph size and scrolls under its box.
        let clip = node.properties.contains_key("inputFocused");
        Ok(unit.proportional(width, rows_per_line, alignment, clip, &mut |row, offsets| {
            self.proportional.boundary_cells(row, offsets, &self.style)
        })?)
    }

    /// What a frame laid out here depends on besides the node and its width.
    fn key(&self) -> u64 {
        self.proportional.key(&self.style)
    }
}

/// Lay out one overlay's text, reusing an identical overlay's frame and
/// charging new frames against the overlay paint memory limit.
#[expect(clippy::too_many_arguments, reason = "one overlay frame needs its whole paint plan")]
fn overlay_text_frame(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
    text: &str,
    profile: UnicodeProfile,
    overlay_plans: &BTreeMap<OverlayPaintKey, OverlayPaintPlan>,
    overlay_frames: &mut BTreeMap<OverlayPaintKey, TextFrame>,
    materialized_frame_bytes: &mut usize,
    (metadata_bytes, proportional): (usize, Option<&ProportionalText>),
) -> Result<TextFrame, FramePipelineError> {
    let shape = proportional.and_then(|proportional| ProportionalShape::of(node, proportional));
    let plan_key = overlay_paint_key(node, placement, profile)?;
    let key = OverlayPaintKey {
        proportional: shape.as_ref().map_or(0, ProportionalShape::key),
        ..plan_key
    };
    let plan = overlay_plans.get(&plan_key).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "overlay paint plan disappeared during frame build",
        ))
    })?;
    if let Some(frame) = overlay_frames.get(&key) {
        Ok(frame.clone())
    } else {
        let frame = if let Some(shape) = &shape {
            let height = usize::try_from(placement.content_rect.height).unwrap_or(usize::MAX);
            shape.frame(node, text, (plan.width, height), profile, Some(plan.max_rows))?
        } else {
            let painted = painted_flow_text(node, text, plan.width, None)?;
            let run = painted_run(node, text, painted.as_deref())?;
            let buffer = TextRunBuffer::new(&[run], profile)?;
            buffer.layout_with_row_limit_and_alignment(
                plan.width,
                TextLayoutOptions::default(),
                plan.max_rows,
                key.alignment,
            )?
        };
        *materialized_frame_bytes =
            materialized_frame_bytes.checked_add(frame.memory_bytes()).ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "overlay paint resident-byte accounting overflowed",
                ))
            })?;
        if metadata_bytes
            .checked_add(*materialized_frame_bytes)
            .is_none_or(|bytes| bytes > MAX_OVERLAY_PAINT_MEMORY_BYTES)
        {
            return Err(overlay_memory_limit_error(
                metadata_bytes.saturating_add(*materialized_frame_bytes),
            ));
        }
        overlay_frames.insert(key, frame.clone());
        Ok(frame)
    }
}

const MAX_OVERLAY_PAINT_CELLS: usize = crate::MAX_TEXT_CELLS;
const MAX_OVERLAY_PAINT_MEMORY_BYTES: usize = crate::MAX_SCREEN_MEMORY_BYTES.saturating_mul(2);
// Account for allocator metadata on the immutable frame backing allocations.
const OVERLAY_ALLOCATION_OVERHEAD_BYTES: usize = size_of::<usize>().saturating_mul(2);
// Reserve cache-node space not represented by the key/value sizes.
const OVERLAY_MAP_ENTRY_OVERHEAD_BYTES: usize = 128;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct OverlayPaintKey {
    source_id: u64,
    generation: u64,
    width: usize,
    profile_id: &'static str,
    alignment: TextAlign,
    /// The face and cell proportional text was laid out in; 0 for unit text.
    proportional: u64,
}

#[derive(Clone, Copy, Debug)]
struct OverlayPaintPlan {
    width: usize,
    max_rows: usize,
    uses: usize,
    source_bytes: usize,
    estimated_frame_bytes: usize,
}

fn plan_overlay_paint(
    state: &EngineState,
    layout: &LayoutResult,
    profile: UnicodeProfile,
    visibilities: &[Option<crate::CrossPlaneLogicalVisibility>],
) -> Result<BTreeMap<OverlayPaintKey, OverlayPaintPlan>, FramePipelineError> {
    let mut plans = BTreeMap::new();
    for (index, placement) in layout.placements.iter().enumerate() {
        if !placement.is_overlay {
            continue;
        }
        let Some(visibility) = visibilities.get(index).copied().flatten() else {
            continue;
        };
        let Some(content_clip) = visibility.visible_bounds() else { continue };
        if content_clip.width == 0
            || content_clip.height == 0
            || placement.content_rect.width == 0
            || placement.content_rect.height == 0
        {
            continue;
        }
        let Some(node) = retained_paint_source(state, placement)? else {
            continue;
        };
        let Some(text) = text_for_node(node) else {
            continue;
        };
        if text.is_empty() {
            continue;
        }
        let width = usize::try_from(placement.content_rect.width).map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint width cannot be represented by the frame pipeline",
            ))
        })?;
        let max_rows = materialization_rows(placement, content_clip)?;
        let key = OverlayPaintKey {
            source_id: node.handle.node().get(),
            generation: node.handle.generation().get(),
            width,
            profile_id: profile.id,
            alignment: node.text_side(),
            proportional: 0,
        };
        let entry = plans.entry(key).or_insert(OverlayPaintPlan {
            width,
            max_rows,
            uses: 0,
            source_bytes: text.len(),
            estimated_frame_bytes: 0,
        });
        entry.max_rows = entry.max_rows.max(max_rows);
        entry.uses = entry.uses.checked_add(1).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint use count overflowed",
            ))
        })?;
    }

    let mut resident_cells = 0_usize;
    let mut resident_bytes = overlay_metadata_bytes(layout, plans.len())?;
    for plan in plans.values_mut() {
        let cells_per_surface = plan.width.checked_mul(plan.max_rows).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint surface cell count overflowed",
            ))
        })?;
        let cells = cells_per_surface.checked_mul(plan.uses).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint cell budget overflowed",
            ))
        })?;
        resident_cells = resident_cells.checked_add(cells).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint cell budget overflowed",
            ))
        })?;
        if resident_cells > MAX_OVERLAY_PAINT_CELLS {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(format!(
                "overlay paint cells {resident_cells} exceed maximum {MAX_OVERLAY_PAINT_CELLS}"
            ))));
        }
        plan.estimated_frame_bytes =
            estimate_overlay_frame_bytes(plan.source_bytes, plan.width, plan.max_rows, profile)?;
        resident_bytes =
            resident_bytes.checked_add(plan.estimated_frame_bytes).ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "overlay paint resident-byte accounting overflowed",
                ))
            })?;
        if resident_bytes > MAX_OVERLAY_PAINT_MEMORY_BYTES {
            return Err(overlay_memory_limit_error(resident_bytes));
        }
    }
    Ok(plans)
}

fn retained_paint_source<'state>(
    state: &'state EngineState,
    placement: &crate::LayoutPlacement,
) -> Result<Option<&'state std::sync::Arc<crate::node::RetainedNode>>, FramePipelineError> {
    let source_id = placement.paint_source_id().ok_or_else(|| {
        FramePipelineError::Engine(EngineError::internal(
            "layout overlay is missing its retained paint source",
        ))
    })?;
    let node_id = NodeId::new(source_id).map_err(|_| {
        FramePipelineError::Engine(EngineError::internal(
            "layout placement contains an invalid retained paint source identity",
        ))
    })?;
    let Some(node) = state.nodes.get(&node_id) else {
        if placement.owner_id.is_none() {
            return Ok(None);
        }
        return Err(FramePipelineError::Engine(EngineError::internal(
            "layout placement retained paint source disappeared during frame build",
        )));
    };
    Ok(Some(node))
}

fn overlay_paint_key(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
    profile: UnicodeProfile,
) -> Result<OverlayPaintKey, FramePipelineError> {
    let width = usize::try_from(placement.content_rect.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint width cannot be represented by the frame pipeline",
        ))
    })?;
    Ok(OverlayPaintKey {
        source_id: node.handle.node().get(),
        generation: node.handle.generation().get(),
        width,
        profile_id: profile.id,
        alignment: node.text_side(),
        proportional: 0,
    })
}

fn materialization_rows(
    placement: &crate::LayoutPlacement,
    content_clip: LayoutRect,
) -> Result<usize, FramePipelineError> {
    let clip_end =
        i64::from(content_clip.y).checked_add(i64::from(content_clip.height)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint clip bounds overflowed",
            ))
        })?;
    let rows = clip_end.checked_sub(i64::from(placement.content_rect.y)).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds overflowed",
        ))
    })?;
    let rows = usize::try_from(rows).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds are invalid",
        ))
    })?;
    if rows == 0 || rows > crate::MAX_TEXT_ROWS {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint row bounds are outside the admitted range",
        )));
    }
    Ok(rows)
}
pub(super) fn empty_surface_frame(
    profile: UnicodeProfile,
) -> Result<TextFrame, FramePipelineError> {
    let run = TextRun::new(String::new(), TextStyle::default())?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    Ok(buffer.layout(1, TextLayoutOptions::default())?)
}

/// The visual plane an overlay at `z_index` paints in. Overlays at or below the popover
/// plane (`0` is what an overlay without an explicit layer carries) always painted as
/// popovers; modal and system planes order above them.
const fn overlay_visual_layer(z_index: i32) -> VisualLayer {
    match z_index {
        ..=1 => VisualLayer::Popover,
        2 => VisualLayer::Modal,
        3.. => VisualLayer::System,
    }
}

#[cfg(test)]
mod tests;
