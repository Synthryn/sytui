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

use super::{FramePipelineError, FramePipelineOptions, text_for_node};
use crate::layout_mapping::{display_size, line_glyph, proportional_request};
use crate::retained_render::{LineStyle, ProportionalText};
use crate::{
    EngineError, EngineState, LayoutRect, LayoutResult, NodeKind, TextAlign, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnicodeProfile, VisualLayer,
};

mod ellipsis;
mod input;
mod memo;
mod overlay_budget;
mod source_map;

use input::{input_layout_options, input_viewport};
pub(crate) use memo::TextFrameCache;
use overlay_budget::{
    estimate_overlay_frame_bytes, overlay_memory_limit_error, overlay_metadata_bytes,
};
use source_map::parse_source_map;

const NATIVE_SOURCE_TEXT: &str = "nativeSourceText";
const NATIVE_SOURCE_MAP: &str = "nativeSourceMap";
const NATIVE_SOURCE_TRACKED: &str = "nativeSourceTracked";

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
    let ellipses = ellipsis::Ellipses::find(state, layout)?;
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
        // An edited input needs its caret, selection and scroll offset, which the shared overlay
        // frames leave out.
        let is_shared = placement.is_overlay && !node.properties.contains_key("inputFocused");
        let frame = if visibility.is_some()
            && let Some(cut) = ellipses.frame(state, placement, options.profile)?
        {
            Some(cut)
        } else if is_shared {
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
                placement,
                (visibility.is_some(), options.profile, proportional),
                || {
                    text_frame_for_node(
                        node,
                        placement,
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
    placement: &crate::LayoutPlacement,
    visible: bool,
    profile: UnicodeProfile,
    proportional: Option<&ProportionalText>,
) -> Result<Option<TextFrame>, FramePipelineError> {
    let Some(text) = visible
        .then(|| {
            text_for_node(node).filter(|text| {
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
    if let Some(proportional) = proportional
        && !node.resolved_text_scale
        && let Some(request) = proportional_request(node, proportional.foreground_known())
    {
        let shape = ProportionalShape {
            proportional,
            style: LineStyle::new(request, line_glyph(node, proportional.cell())),
        };
        return shape
            .frame(node, text, (width, height), placement.text_lead, profile, None)
            .map(Some);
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
    let painted = painted_flow_text(node, text, (width, false), None)?;
    let run = painted_run(node, text, painted.as_deref())?;
    let buffer = TextRunBuffer::new(&[run], profile)?;
    let alignment = text_alignment(node)?;
    let layout_options = input_layout_options(node, text, buffer.source_length())?;
    let frame = if let Some((height, (top_line, left_column, wrap))) = input {
        buffer.layout_with_input_viewport(
            width,
            height,
            top_line,
            left_column,
            wrap,
            layout_options,
        )?
    } else {
        buffer.layout_with_alignment(width, layout_options, alignment)?
    };
    Ok(Some(frame))
}

/// Whether the node displays text other than its source, so the display text cannot be
/// rewritten or re-seated without detaching its source offsets.
pub(crate) fn has_source_text(node: &crate::node::RetainedNode) -> bool {
    node.properties.contains_key(NATIVE_SOURCE_TEXT)
        || node.properties.contains_key(NATIVE_SOURCE_MAP)
}

/// One node's proportional text: its shaped face and the fonts that shape it.
struct ProportionalShape<'a> {
    proportional: &'a ProportionalText,
    style: LineStyle,
}

impl ProportionalShape<'_> {
    /// Lay `text` out on the pixel route: lines break where shaped widths run out, each line is
    /// laid one grapheme per cell, then re-seated on the cells its glyphs cover.
    /// `(width, height)` is the box in cells; `row_limit` bounds an overlay's rows.
    fn frame(
        &self,
        node: &crate::node::RetainedNode,
        text: &str,
        (width, height): (usize, usize),
        lead: Option<i32>,
        profile: UnicodeProfile,
        row_limit: Option<usize>,
    ) -> Result<TextFrame, FramePipelineError> {
        let measure = self.proportional.measure(&self.style);
        // A run of a longer line shows up to a cell past its box, which its text must not clip at.
        let flow_width = if lead.is_some() { width + 1 } else { width };
        let painted = painted_flow_text(node, text, (flow_width, lead.is_some()), Some(&measure))?;
        let shown = painted.as_deref().unwrap_or(text);
        let run = painted_run(node, text, painted.as_deref())?;
        let buffer = TextRunBuffer::new(&[run], profile)?;
        // Layout has seated a run of a longer line, so an inherited alignment does not move it again.
        let alignment = if lead.is_some() { TextAlign::Start } else { text_alignment(node)? };
        let options = if row_limit.is_some() {
            TextLayoutOptions::default()
        } else {
            input_layout_options(node, text, buffer.source_length())?
        };
        let unit = if let Some((top_line, left_column, wrap)) = input_viewport(node)? {
            buffer.layout_with_input_viewport(
                width,
                height,
                top_line,
                left_column,
                wrap,
                options,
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
        let lead = lead.map(|lead| f32::saturating_from(lead) / 64.0);
        // A field's value keeps its glyph size and scrolls under its box. A run of a longer line has
        // a lead: the line sizes its box, which its text may pass by a fraction of a cell.
        let clip = lead.is_none() && node.properties.contains_key("inputFocused");
        Ok(unit.proportional(
            width,
            rows_per_line,
            alignment,
            lead,
            clip,
            &mut |row, offsets| self.proportional.boundary_cells(row, offsets, &self.style),
        )?)
    }

    /// What a frame laid out here depends on besides the node and its width.
    fn key(&self) -> u64 {
        self.proportional.key(&self.style)
    }
}

/// The run of a node that draws `painted` in place of its `text`; its source offsets stay those
/// of `text` across the line breaks wrapping added.
fn painted_run(
    node: &crate::node::RetainedNode,
    text: &str,
    painted: Option<&str>,
) -> Result<TextRun, FramePipelineError> {
    let Some(painted) = painted else {
        return text_run_for_node(node, text);
    };
    Ok(text_run_for_node(node, painted)?.with_soft_breaks(source_map::soft_breaks(text, painted)))
}

/// Text rewritten by the flow policy layout measured (clip, ellipsis, line-clamp, and for
/// proportional text the line breaks too); `None` keeps the node text. Source-mapped text and
/// inputs paint unchanged because rewriting would detach their source offsets.
fn painted_flow_text(
    node: &crate::node::RetainedNode,
    text: &str,
    (width, keep_edge_spaces): (usize, bool),
    proportional: Option<&crate::TextMeasure>,
) -> Result<Option<String>, FramePipelineError> {
    if has_source_text(node)
        || node.properties.contains_key("value")
        || input_viewport(node)?.is_some()
    {
        return Ok(None);
    }
    let (mut policy, flows) = crate::layout_mapping::paint_policy(node).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input("text flow style is invalid"))
    })?;
    policy.keep_edge_spaces = keep_edge_spaces;
    let ascii = node.resolved_ascii;
    // Element text draws as written while every line fits; proportional text always comes from
    // the flow, which breaks lines like a page.
    let fits = flows
        && !policy.is_authored()
        && proportional.is_none()
        && crate::layout_mapping::text_cells(text).is_ok_and(|(widest, _)| widest <= width);
    Ok((!fits && (flows || policy.is_authored() || proportional.is_some()))
        .then(|| crate::paint_text(text, &policy, width, ascii, proportional)))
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
    let shape = proportional.and_then(|proportional| {
        proportional_request(node, proportional.foreground_known()).map(|request| {
            ProportionalShape {
                proportional,
                style: LineStyle::new(request, line_glyph(node, proportional.cell())),
            }
        })
    });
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
            shape.frame(node, text, (plan.width, height), key.lead, profile, Some(plan.max_rows))?
        } else {
            let painted = painted_flow_text(node, text, (plan.width, false), None)?;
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
    lead: Option<i32>,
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
            alignment: text_alignment(node)?,
            lead: placement.text_lead,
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
        alignment: text_alignment(node)?,
        lead: placement.text_lead,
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

fn text_alignment(node: &crate::node::RetainedNode) -> Result<TextAlign, FramePipelineError> {
    if let Some(align) = &node.resolved_type.align {
        match align.as_str() {
            "center" => return Ok(TextAlign::Center),
            "end" => return Ok(TextAlign::End),
            "start" => return Ok(TextAlign::Start),
            _ => {}
        }
    }
    match node.styles.get("text-align").or_else(|| node.styles.get("textAlign")) {
        None => Ok(TextAlign::Start),
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "start" => Ok(TextAlign::Start),
            "center" => Ok(TextAlign::Center),
            "end" => Ok(TextAlign::End),
            _ => Err(FramePipelineError::Engine(EngineError::invalid_input(
                "textAlign must be start, center, or end",
            ))),
        },
        Some(_) => {
            Err(FramePipelineError::Engine(EngineError::invalid_input("textAlign must be text")))
        }
    }
}

pub(crate) fn text_run_for_node(
    node: &crate::node::RetainedNode,
    text: &str,
) -> Result<TextRun, FramePipelineError> {
    let style = crate::node_compact::compact_style_for_node(node);
    let tracked = match node.properties.get(NATIVE_SOURCE_TRACKED) {
        None => true,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source tracking metadata must be boolean",
            )));
        }
    };
    let source_text = match node.properties.get(NATIVE_SOURCE_TEXT) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(value.as_str()),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source text metadata must be text",
            )));
        }
    };
    let source_map = match node.properties.get(NATIVE_SOURCE_MAP) {
        None => None,
        Some(PropertyValue::Text(value)) => Some(parse_source_map(value.as_str())?),
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata must be text",
            )));
        }
    };
    let selectable = match node.properties.get("selectable") {
        None => false,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "text selectable metadata must be boolean",
            )));
        }
    };
    if let Some(source_map) = source_map {
        let source_text = source_text.ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "native source mapping metadata requires source text",
            ))
        })?;
        if !tracked {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "native source mappings must remain tracked",
            )));
        }
        return Ok(TextRun::new_with_source_map(text, source_text, source_map, style)?
            .with_selectable(selectable)
            .with_source_owner(node.handle.node().get()));
    }
    if let Some(source_text) = source_text
        && source_text != text
    {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "native source text metadata differs without a source mapping",
        )));
    }
    let run =
        if tracked { TextRun::new(text, style)? } else { TextRun::new_untracked(text, style)? };
    Ok(run.with_selectable(selectable).with_source_owner(node.handle.node().get()))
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
