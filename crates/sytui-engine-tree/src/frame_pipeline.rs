//! One frame from the retained tree: the cells under its pictures, composed into one screen.

mod cell_backend;
mod cell_border;
mod cell_text;
mod hidden_words;

use std::collections::BTreeSet;

use sytui_protocol::PropertyValue;

use crate::{CompositeFrame, EngineError, EngineState, GraphicsFramePlan, NodeKind};
use crate::{FramePipelineError, FramePipelineOptions, FrameWarning};
pub(crate) use cell_text::{
    CellSidecar, TextFrameCache, TextRoom, build_cell_sidecar, has_source_text, shared_rows,
    text_frame_for_node, text_run_for_node,
};
pub(crate) use hidden_words::hide_words;

const STYLE_UNSUPPORTED_PROPERTY_CODE: &str = "SYTUI_STYLE_UNSUPPORTED_PROPERTY";

/// Which backend owns rich surface paint for a cell composite.
#[derive(Clone, Copy, Debug)]
pub(crate) enum CellLayer<'paint> {
    /// Cells are the only output: every background and border is a cell.
    Complete,
    /// Kitty graphics paint rounded, gradient and translucent surfaces below
    /// the cells, so those surfaces must not also paint opaque cells. The
    /// device-pixel paint says which placements the graphics layer owns.
    ///
    /// `deferred` names placements the terminal will not display this frame;
    /// their surfaces are painted as cells instead of being left to graphics.
    UnderGraphics {
        pixel_paint: &'paint crate::PaintIR,
        graphics: &'paint GraphicsFramePlan,
        deferred: &'paint BTreeSet<usize>,
    },
}

/// Lower a cell-coordinate paint list to the composed cell screen. `painted` is the layout that
/// list was built from: the current one, `layout`, or that with its translated boxes moved.
pub(crate) fn build_composite(
    state: &EngineState,
    options: &FramePipelineOptions,
    layer: CellLayer<'_>,
    (layout, painted): (&crate::LayoutResult, &crate::LayoutResult),
    cell_paint: &crate::PaintIR,
    sidecar: Option<CellSidecar>,
    text: (Option<&crate::retained_render::ProportionalText>, &std::cell::RefCell<TextFrameCache>),
) -> Result<CompositeFrame, FramePipelineError> {
    let _span = crate::Span::start(crate::Stage::CellBackend);
    if options.columns == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "frame columns must be greater than zero",
        )));
    }
    let rows = usize::try_from(layout.viewport.rows).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "layout viewport rows cannot be represented by the frame pipeline",
        ))
    })?;
    if rows == 0 {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "layout viewport rows must be greater than zero",
        )));
    }
    // The graphics layer lays out the same text when it draws promoted text.
    let mut sidecar = match sidecar {
        Some(sidecar) => sidecar,
        None => cell_text::build_cell_sidecar(state, options, layout, text)?,
    };
    if let CellLayer::UnderGraphics { graphics, deferred, .. } = layer
        && !deferred.is_empty()
        && let Some(proportional) = text.0
    {
        sidecar.lay_out_one_per_cell(
            state,
            options,
            layout,
            (proportional, |order| {
                graphics.has_text_raster_coverage(order)
                    && graphics.text_raster_coverage_deferred(order, deferred)
            }),
        )?;
    }
    let empty_interiors = std::collections::BTreeMap::new();
    let interiors = match layer {
        CellLayer::Complete => &empty_interiors,
        CellLayer::UnderGraphics { graphics, .. } => graphics.cell_interiors(),
    };
    let (raster_orders, raster_outlines, raster_text, raster_node_ids) = match layer {
        CellLayer::Complete => (BTreeSet::new(), BTreeSet::new(), BTreeSet::new(), BTreeSet::new()),
        CellLayer::UnderGraphics { pixel_paint, graphics, deferred } => (
            cell_backend::raster_owned_orders(pixel_paint, graphics, deferred),
            cell_backend::raster_owned_outlines(pixel_paint, graphics, deferred),
            cell_backend::raster_drawn_text(pixel_paint, graphics, deferred),
            layout
                .placements
                .in_view()
                .iter()
                .map(|index| &layout.placements[*index])
                .filter(|placement| {
                    let order = placement.source_order as u64;
                    (graphics.has_raster_coverage(order)
                        && !graphics.raster_coverage_deferred(order, deferred))
                        || (graphics.has_opacity_raster_coverage(order)
                            && !graphics.opacity_raster_coverage_deferred(order, deferred))
                })
                // An overlay placement has a synthetic id; its owner is the retained node.
                .filter_map(|placement| placement.paint_source_id())
                .collect(),
        ),
    };
    sidecar.graphics_pending = options.graphics_pending;
    hide_fallbacks(state, painted, &raster_node_ids, &mut sidecar);
    let mut frame = cell_backend::lower_to_composite(
        cell_paint,
        &sidecar,
        &cell_backend::RasterOwnership {
            orders: &raster_orders,
            outlines: &raster_outlines,
            text: &raster_text,
            interiors,
        },
        cell_backend::Target {
            columns: usize::from(options.columns),
            rows,
            profile: options.profile,
            depth: options.ansi.capabilities.color_depth,
            defaults: state.reported_default_colors(),
        },
    )?
    .with_default_cursor_color(state.default_colors[0]);
    frame.name_covers(|order| {
        let placement = layout.placements.get(usize::try_from(order).ok()?)?;
        placement.paint_source_id()
    });
    Ok(match layer {
        CellLayer::UnderGraphics { pixel_paint, .. } => note_capped_shadows(frame, pixel_paint),
        CellLayer::Complete => frame,
    })
}

/// Leave out the cell fallbacks of what graphics draw, or are about to draw, among what `painted`
/// shows.
fn hide_fallbacks(
    state: &EngineState,
    painted: &crate::LayoutResult,
    raster_node_ids: &BTreeSet<u64>,
    sidecar: &mut CellSidecar,
) {
    let fallbacks = state.cell_fallback_index();
    for index in painted.placements.in_view() {
        let placement = &painted.placements[*index];
        let Some(id) =
            placement.paint_source_id().and_then(|id| sytui_protocol::NodeId::new(id).ok())
        else {
            continue;
        };
        let Some(fallback) = fallbacks.ancestor(state, id) else { continue };
        if sidecar.graphics_pending || state.cell_fallback_owned(fallback, raster_node_ids) {
            sidecar.hidden_fallback_orders.insert(placement.source_order as u64);
        }
    }
}

const SHADOW_CAPPED_MESSAGE: &str = "shadow blur is capped at 64 px; the shadow is drawn with the \
     capped blur; remedy: use a smaller blur radius such as shadow-xl";

/// Warn once per placement whose shadow lowering capped the blur (a shadow at the cap is one).
fn note_capped_shadows(frame: CompositeFrame, pixel_paint: &crate::PaintIR) -> CompositeFrame {
    let mut warnings = Vec::new();
    for node in pixel_paint {
        let crate::PaintNode::Shadow(shadow) = node else { continue };
        let order = shadow.stacking.order;
        if shadow.blur_radius >= sytui_engine_paint::MAX_SHADOW_BLUR_RADIUS
            && warnings.iter().all(|warning: &FrameWarning| warning.source_order() != order)
        {
            warnings.push(FrameWarning::new(
                STYLE_UNSUPPORTED_PROPERTY_CODE,
                order,
                SHADOW_CAPPED_MESSAGE,
            ));
        }
    }
    if warnings.is_empty() {
        return frame;
    }
    let mut all = frame.warnings().to_vec();
    all.extend(warnings);
    frame.with_warnings(all)
}

/// The text `node` draws: its own, or the ellipsis its box ends a line with.
pub(crate) fn drawn_text<'a>(
    node: &'a crate::node::RetainedNode,
    parts: Option<&'a [crate::InlineFragment]>,
) -> Option<&'a str> {
    text_for_node(node)
        .or_else(|| parts?.first().map(|part| &*part.text).filter(|text| !text.is_empty()))
}

pub(crate) fn text_for_node(node: &crate::node::RetainedNode) -> Option<&str> {
    match node.kind {
        NodeKind::Text => Some(node.shown_text().unwrap_or_default()),
        NodeKind::Root => node.shown_text(),
        NodeKind::View => node.properties.get("text").and_then(|value| match value {
            PropertyValue::Text(value) => Some(value.as_str()),
            _ => None,
        }),
    }
}
