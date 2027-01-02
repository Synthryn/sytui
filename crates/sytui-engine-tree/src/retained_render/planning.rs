//! Derivation of the graphics plan and retained paint for one presented revision.

use super::rich_nodes::{RichPaintNodes, with_rich_scratch};
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{NodeId, PropertyValue};

use super::corner_split::{cell_filled_boxes, split_group};
use super::lowering::{
    build_paint_nodes, context_clip_until, context_has_raster_output, effective_context_opacity,
    opacity_owner_context, opacity_path,
};
use super::model::{
    DirectRasterGroup, LengthScale, PlacementPaint, RasterizedContext, contains_rect,
    fit_paint_rect, paint_rect, union_rect,
};
use super::rasterize::{RasterResources, resolve};
use super::text::TextRaster;
use super::under_letters::UnderLetters;
use super::validation::{
    computed_style, inherited_background, inherits_background, is_hidden, style_clip,
};
use crate::SHADOW_KEYS;
use crate::SpacingRounding;
use crate::layout_mapping::{LayoutMapper, PaintLengths};
use crate::{
    EngineError, EngineState, FramePipelineError, GraphicsBudget, GraphicsFramePlan, LayoutResult,
    PaintNode, PaintOrder, PaintRect, PixelGeometry, RasterPromotionContext,
    RasterPromotionProfile, VisitStage, count_visits,
};

mod direct_groups;
mod preflight;
mod surfaces;
pub(super) use direct_groups::context_is_descendant;
use preflight::fit_raster_candidates;
use surfaces::{
    direct_groups_within_budget, finish_with_damage, place_rasters, raster_candidates,
    rasterized_contexts, unseen_texts,
};

/// Decoded bytes the plan reserves for its promotion analysis: every promoted context's bounds,
/// whether or not its surface is kept.
fn promotion_reserved_bytes(promotion: &crate::RasterPromotionPlan) -> usize {
    promotion.promotions().iter().fold(0_usize, |bytes, context| {
        let bounds = context.bounds();
        let pixels = (bounds.width as usize).saturating_mul(bounds.height as usize);
        bytes.saturating_add(pixels.saturating_mul(crate::RGBA_BYTES_PER_PIXEL))
    })
}

pub(crate) fn derive_graphics_plan_with_budget(
    snapshot: &crate::FramePaintSnapshot,
    grid: SurfaceGrid<'_>,
    profile: RasterPromotionProfile,
    revision: u64,
    budgets: (GraphicsBudget, &mut Option<&mut dyn crate::RichStyleBudget>),
    resources: &mut RasterResources<'_, '_>,
) -> Result<PlannedRasters, FramePipelineError> {
    let _span = crate::Span::start(crate::Stage::GraphicsPlan);
    let (budget, rich_budget) = budgets;
    budget.validate().map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let paint = snapshot.paint();
    let scratch = snapshot.validation_scratch;
    let promotion = with_rich_scratch(rich_budget, scratch, || {
        paint.plan_raster_promotions_with_profile(profile).map_err(|error| {
            FramePipelineError::Graphics(crate::GraphicsFramePlanError::promotion(&error))
        })
    })?;
    let order = with_rich_scratch(rich_budget, scratch, || {
        paint.analyze_stacking().map_err(|error| {
            FramePipelineError::Graphics(crate::GraphicsFramePlanError::invalid(error.to_string()))
        })
    })?;
    let promoted_source_orders = promotion
        .promotions()
        .iter()
        .flat_map(|context| context.source_orders().iter().copied())
        .collect::<BTreeSet<_>>();
    let geometry = grid.geometry;
    if profile.raster.is_supported() {
        resources.text.find_drawn(&order, resources.cache)?;
    }
    let (direct_graphics, cell_interiors) = if profile.raster.is_supported() {
        direct_groups_within_budget(
            &order,
            &promotion,
            &promoted_source_orders,
            resources.text,
            (grid, budget),
        )?
    } else {
        (Vec::new(), Vec::new())
    };
    let candidates = if profile.raster.is_supported() {
        let candidates =
            raster_candidates(&promotion, &order, &direct_graphics, resources.text, grid)?;
        fit_raster_candidates(candidates, &order, (budget, promotion_reserved_bytes(&promotion)))?
    } else {
        Vec::new()
    };
    let outputs = resolve(&candidates, &order, budget, resources)?;
    let unseen =
        unseen_texts(&candidates, &outputs, (&order, &promotion), geometry, resources.text)?;
    let mut items = rasterized_contexts(
        &candidates,
        outputs,
        &order,
        &promotion,
        (geometry, &*resources.text),
    )?;
    let caret = if profile.raster.is_supported() {
        super::caret::place(&mut items, &order, &promotion, (grid, budget), resources)?
    } else {
        None
    };
    let under = UnderLetters::new(&order, &candidates, (grid, budget), resources, caret.is_none())?;
    let mut base = with_rich_scratch(rich_budget, scratch, || {
        GraphicsFramePlan::for_geometry_with_budget(geometry, budget)
            .and_then(|plan| {
                plan.with_shared_paint_promotion(
                    std::sync::Arc::clone(&snapshot.paint),
                    profile,
                    promotion,
                )
            })
            .map_err(FramePipelineError::Graphics)
    })?
    .with_revision(revision);
    base.record_unseen_text(unseen);
    if let Some((caret, text)) = caret {
        base.record_caret(caret, text);
    }

    Ok(PlannedRasters { base, items, interiors: cell_interiors, under })
}

/// A graphics plan whose surfaces are rasterized but not yet blended over what lies beneath them,
/// which needs the cell layer built from [`PlannedRasters::placed`].
pub(crate) struct PlannedRasters {
    base: GraphicsFramePlan,
    items: Vec<RasterizedContext>,
    interiors: Vec<(u64, crate::CellInterior)>,
    under: UnderLetters,
}

impl PlannedRasters {
    /// The plan with its surfaces placed as rasterized: it tells the cell layer what the
    /// graphics layer draws.
    pub(crate) fn placed(&self) -> Result<GraphicsFramePlan, FramePipelineError> {
        let mut plan = self.base.clone();
        place_rasters(&mut plan, &self.items, &self.interiors)?;
        Ok(plan)
    }

    /// Draw what pictures hide of the selection and the caret in `composite`, blend the translucent
    /// pixels over our own paint, `composite` included, and add the damage since `previous`.
    /// `placed` is reused when the surfaces stay as they were.
    pub(crate) fn finish(
        mut self,
        placed: GraphicsFramePlan,
        (composite, options): (&crate::CompositeFrame, &crate::FramePipelineOptions),
        cache: &mut super::RasterCache,
        previous: Option<&GraphicsFramePlan>,
        geometry: &PixelGeometry,
        (rich_budget, scratch): (&mut Option<&mut dyn crate::RichStyleBudget>, usize),
    ) -> Result<GraphicsFramePlan, FramePipelineError> {
        let cell = geometry.identity().cell_dimensions();
        let cells = super::flatten::CellBackgrounds::new(
            composite.screen(),
            &options.ansi.styles,
            (cell.width(), cell.height()),
        );
        let window = paint_rect(geometry.device_bounds());
        let budget = self.base.budget();
        let filled =
            self.under.place(&mut self.items, (composite, options), (cell, budget), cache)?;
        if let Some((caret, text)) = filled.caret {
            self.base.record_caret(caret, text);
        }
        let blended = super::flatten::over_own_paint(
            &mut self.items,
            window,
            Some(&cells),
            options.one_image_per_cell.then(|| (cell.width(), cell.height())),
            cache,
        )?;
        let plan = if filled.any || blended {
            let mut plan = self.base;
            place_rasters(&mut plan, &self.items, &self.interiors)?;
            plan
        } else {
            placed
        };
        finish_with_damage(plan, previous, geometry, rich_budget, scratch)
    }
}

struct RecordContext<'a> {
    state: &'a EngineState,
    layout: &'a LayoutResult,
    geometry: Option<&'a PixelGeometry>,
    fallbacks: crate::rich_media::CellFallbackIndex,
}

/// The length resolver of one placement. Containing boxes resolve percentages as layout does: the
/// owner's content box, or the viewport for roots and overlays.
fn placement_lengths(
    context: &RecordContext<'_>,
    placement: &crate::LayoutPlacement,
) -> PaintLengths {
    let RecordContext { state, layout, geometry, .. } = context;
    let viewport =
        crate::LayoutSize { width: layout.viewport.columns, height: layout.viewport.rows };
    let containing = placement
        .owner_id
        .filter(|_| !placement.is_overlay)
        .and_then(|owner| state.layout_cache.placement_index(owner))
        .and_then(|owner| layout.placements.at(owner))
        .map_or(viewport, |owner| crate::LayoutSize {
            width: owner.content_rect.width,
            height: owner.content_rect.height,
        });
    PaintLengths::new(
        LayoutMapper::new(state.layout_limits()).with_pixel_metrics(state.layout_cell()),
        layout.viewport,
        Some(containing),
        geometry.is_some(),
    )
    .with_rounding(
        NodeId::new(placement.id)
            .map_or_else(|_| SpacingRounding::Up, |node| state.spacing_rounding(node)),
    )
}

/// The colour of a line drawn where no text colour is set anywhere: the terminal's own foreground.
fn undeclared_foreground(state: &EngineState, pixels: bool) -> crate::PaintColor {
    if pixels {
        super::text::terminal_foreground(state).with_palette(crate::PaletteColor::Default)
    } else {
        crate::PaintColor::terminal_default()
    }
}

/// The box, content box and clip a placement paints in, in pixels where it has a `pixel` placement
/// and in cells elsewhere; `None` when it paints nothing. One that a transform `moves` is told
/// whole and without its clip: what shows of it is known where it is drawn. It can be without a
/// size, for what it holds goes with it.
fn placement_boxes(
    placement: &crate::LayoutPlacement,
    pixel: Option<&crate::PixelPlacement>,
    moves: bool,
) -> Option<(PaintRect, PaintRect, Option<PaintRect>)> {
    let cells = |rect: crate::LayoutRect| PaintRect::new(rect.x, rect.y, rect.width, rect.height);
    // Shadows extend past the node and are clipped only by the viewport
    // and ancestor overflow, as in CSS.
    let (bounds, content, clip) = match pixel {
        Some(pixel) => (
            paint_rect(pixel.rect().device()),
            paint_rect(pixel.content_rect().device()),
            pixel.inherited_clip().map(|clip| paint_rect(clip.device())),
        ),
        None => (
            cells(placement.rect),
            cells(placement.content_rect),
            placement.inherited_clip.map(cells),
        ),
    };
    if moves {
        return Some((bounds, content, None));
    }
    if bounds.width == 0 || bounds.height == 0 {
        return None;
    }
    let clip = clip?;
    Some((fit_paint_rect(bounds, clip)?, fit_paint_rect(content, clip)?, Some(clip)))
}

/// Outlines and extra shadow layers reach past the box without a bound the style knows.
fn has_extra_shadow(node: &crate::node::RetainedNode) -> bool {
    node.styles.contains_key(SHADOW_KEYS[1].0)
}

/// The `clip` of a node with these boxes, unless it paints nothing past it.
pub(super) fn clip_of(
    node: &crate::node::RetainedNode,
    style: &crate::StyleIR,
    (bounds, content, clip): (PaintRect, PaintRect, PaintRect),
    scale: LengthScale,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let reaches_out = node.styles.contains_key("outline-width") || has_extra_shadow(node);
    style_clip(style, bounds, content, clip, scale, reaches_out)
}

/// The paint records of a frame and what they are charged for.
#[derive(Default)]
struct Records {
    list: Vec<PlacementPaint>,
    /// Whether one of them needs rich-style accounting: from then on all are charged.
    rich: bool,
    charge: usize,
}

/// Add the paint record of one placement, unless it paints nothing. A record is large, so it is
/// made in its place in the list rather than handed back.
fn push_record(
    context: &RecordContext<'_>,
    placement: &crate::LayoutPlacement,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    records: &mut Records,
) -> Result<(), FramePipelineError> {
    let RecordContext { state, layout, geometry, fallbacks, .. } = context;
    let geometry = *geometry;
    let pixel_placement = match geometry {
        Some(geometry) => Some(geometry.placement(placement.source_order).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::internal(
                "graphics geometry placement disappeared during retained frame build",
            ))
        })?),
        None => None,
    };
    let Some(source_id) = placement.paint_source_id() else { return Ok(()) };
    let Ok(node_id) = NodeId::new(source_id) else {
        return Ok(());
    };
    let Some(node) = state.nodes.get(&node_id) else {
        return Ok(());
    };
    if if geometry.is_some() {
        fallbacks.ancestor(state, node_id).is_some()
    } else {
        fallbacks.replaced_child(state, node_id)
    } {
        return Ok(());
    }
    let solved = geometry.and_then(|_| super::OffGrid::of(layout, placement.source_order));
    let moved = solved.map_or(super::model::Moved::No, |solved| {
        solved.moved(|| super::text::mono_leaves_cells(state, node))
    });
    let moved_clips = match geometry {
        Some(geometry) => {
            super::moved_clip::DeviceClips::of(layout, placement.source_order, geometry)?
        }
        None => None,
    };
    let Some((bounds, content_bounds, clip)) =
        placement_boxes(placement, pixel_placement, moved_clips.is_some())
    else {
        return Ok(());
    };
    // Without a pixel witness one authored length unit is one cell, and a
    // border color alone reserves no layout cell, so only a rounded box
    // draws it (see `computed_style`).
    let inherited = if inherits_background(node) {
        inherited_background(&state.nodes, node)
    } else {
        crate::PaintColor::default()
    };
    let lengths = placement_lengths(context, placement);
    let style = computed_style(
        node,
        placement,
        u32::from(geometry.is_some()),
        inherited,
        undeclared_foreground(state, geometry.is_some()),
        &lengths,
        rich_budget,
    )?;
    let scale = LengthScale::new(
        geometry.map_or(LengthScale::LOGICAL_PIXELS_PER_CELL_HEIGHT, |geometry| {
            geometry.identity().cell_dimensions().height()
        }),
    );
    let clip = match clip {
        Some(clip) => clip_of(node, &style, (bounds, content_bounds, clip), scale)?,
        None => None,
    };
    let extra_shadow = has_extra_shadow(node);
    records.rich |=
        style.paint().gradient().is_some() || style.paint().shadow().is_some() || extra_shadow;
    if records.rich
        && let Some(owner) = rich_budget.as_mut()
    {
        crate::reserve_rich_vector(&mut records.list, 1, &mut records.charge, *owner)
            .map_err(FramePipelineError::Engine)?;
    }
    records.list.push(PlacementPaint {
        pixel: geometry.is_some(),
        hidden: is_hidden(&state.nodes, node),
        moved,
        placement: *placement,
        parts: layout.placements.parts_at(placement.source_order),
        cut_corners: [false; 4],
        node_id,
        style,
        bounds,
        content_bounds,
        clip,
        moved_clips,
        scale,
        levels: super::stacking::StackLevels::default(),
    });
    if let Some(record) = records.list.last_mut() {
        record.fit_to_text();
    }
    Ok(())
}

/// The boxes a transform starts at, and the boxes that follow each box. An overlay placement
/// names its own source as owner, so the box it sits in is found through the tree. `children`
/// itself stays as it is: overlay boxes paint one by one.
fn transform_forest(
    state: &EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    normal_ids: &BTreeSet<u64>,
) -> (Vec<usize>, BTreeMap<u64, Vec<usize>>) {
    let overlays = records
        .iter()
        .filter(|record| record.placement.is_overlay)
        .map(|record| (record.node_id, record.placement.id))
        .collect::<BTreeMap<_, _>>();
    let mut linked = children.clone();
    let mut roots = Vec::new();
    for (index, record) in records.iter().enumerate() {
        if record.placement.is_overlay {
            let parent = state.nodes.get(&record.node_id).and_then(|node| node.parent);
            match parent.and_then(|parent| overlays.get(&parent)) {
                Some(owner) => linked.entry(*owner).or_default().push(index),
                None => roots.push(index),
            }
        } else if !record.placement.owner_id.is_some_and(|owner| normal_ids.contains(&owner)) {
            roots.push(index);
        }
    }
    (roots, linked)
}

/// Overlay boxes paint one by one, except inside a translucent box of a retained overlay: its
/// opacity composites them as one group, so they join `children`. Returns the joined records, which
/// do not paint alone. Rectangle overlays have authored geometry and stay independent layers,
/// whatever their owners' places in the tree.
fn nest_faded_overlay_boxes(
    state: &EngineState,
    records: &[PlacementPaint],
    children: &mut BTreeMap<u64, Vec<usize>>,
) -> BTreeSet<usize> {
    let mut nested = BTreeSet::new();
    let faded = |record: &PlacementPaint| record.style.paint().opacity().value() != u8::MAX;
    if !records.iter().any(|record| record.placement.is_overlay && faded(record)) {
        return nested;
    }
    let overlays = records
        .iter()
        .filter(|record| record.placement.is_overlay)
        .map(|record| (record.node_id, record))
        .collect::<BTreeMap<_, _>>();
    let is_root = |node_id: NodeId| {
        state
            .nodes
            .get(&node_id)
            .is_some_and(|node| node.properties.get("overlay") == Some(&PropertyValue::Bool(true)))
    };
    // A nested overlay is its own layer, so no box is looked up past a retained overlay's root.
    let parent_of = |node_id: NodeId| {
        if is_root(node_id) {
            return None;
        }
        overlays.get(&state.nodes.get(&node_id)?.parent?).copied()
    };
    for (index, record) in records.iter().enumerate() {
        if !record.placement.is_overlay {
            continue;
        }
        let Some(parent) = parent_of(record.node_id) else {
            continue;
        };
        let mut through_fade = false;
        let top = std::iter::successors(Some(parent), |ancestor| parent_of(ancestor.node_id))
            .inspect(|ancestor| through_fade |= faded(ancestor))
            .last();
        if through_fade && top.is_some_and(|top| is_root(top.node_id)) {
            children.entry(parent.placement.id).or_default().push(index);
            nested.insert(index);
        }
    }
    nested
}

/// Build paint from solved placements, using cells when no pixel witness exists.
pub(crate) fn build_retained_paint(
    state: &EngineState,
    layout: &LayoutResult,
    geometry: Option<&PixelGeometry>,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<crate::FramePaintSnapshot, FramePipelineError> {
    let _span = crate::Span::start(crate::Stage::PaintBuild);
    let mut records = Records::default();
    let fallbacks = state.cell_fallback_index();
    let context = RecordContext { state, layout, geometry, fallbacks };
    count_visits(VisitStage::Paint, layout.placements.in_view().len());
    for (_, placement) in layout.placements.shown() {
        push_record(&context, &placement, rich_budget, &mut records)?;
    }
    let mut records = records.list;
    super::stacking::assign_levels(state, &mut records);
    let normal_ids = records
        .iter()
        .filter(|record| !record.placement.is_overlay)
        .map(|record| record.placement.id)
        .collect::<BTreeSet<_>>();
    let mut children = BTreeMap::<u64, Vec<usize>>::new();
    for (index, record) in records.iter().enumerate() {
        if record.placement.is_overlay {
            continue;
        }
        if let Some(owner_id) = record.placement.owner_id
            && normal_ids.contains(&owner_id)
        {
            children.entry(owner_id).or_default().push(index);
        }
    }
    let mut met = super::border_gap::MetBorders::new();
    // Cells keep the layout box: only the pixel route moves and scales.
    if let Some(geometry) = geometry {
        let (roots, linked) = transform_forest(state, &records, &children, &normal_ids);
        let window = paint_rect(geometry.device_bounds());
        let forest = super::transform::Forest { state, children: &linked, window };
        let mut movers = super::moved_clip::Movers::default();
        for index in roots {
            super::transform::apply(forest, &mut records, &mut movers, index, None)?;
        }
        // Layout in pixels gives a border its own width, so it leaves no gap.
        if layout.placements.units() == crate::LayoutUnits::CELL {
            met = super::border_gap::close(state, geometry, &mut records, &linked);
        }
    }
    let faded = nest_faded_overlay_boxes(state, &records, &mut children);
    state.decoded_images.next_frame();
    let mut paint_nodes = RichPaintNodes::new();
    let viewport = geometry.map_or_else(
        || PaintRect::new(0, 0, layout.viewport.columns, layout.viewport.rows),
        |geometry| paint_rect(geometry.device_bounds()),
    );
    let canvas = page_background(state, &records, layout, viewport, geometry.is_some());
    // CSS canvas propagation: the root element's background paints every
    // viewport cell that no element paints, beneath all other content.
    if let Some(root) = records.iter().find(|record| {
        !record.placement.is_overlay
            && state.nodes.get(&record.node_id).is_some_and(|node| node.parent.is_none())
    }) {
        let background = root.style.paint().background();
        // A root that already covers the viewport has nothing left to fill.
        if background.alpha != 0 && !contains_rect(root.bounds, viewport) {
            paint_nodes.push(
                PaintNode::rect(viewport, background).with_stacking(crate::StackingMetadata::new(
                    i32::MIN,
                    u64::MAX,
                    false,
                )),
                rich_budget,
            )?;
        }
    }
    for (index, record) in records.iter().enumerate() {
        let is_child =
            record.placement.owner_id.is_some_and(|owner_id| normal_ids.contains(&owner_id));
        if (!is_child || record.placement.is_overlay) && !faded.contains(&index) {
            paint_nodes.extend(
                build_paint_nodes(
                    state,
                    (&records, &met),
                    &children,
                    index,
                    &mut Vec::new(),
                    rich_budget,
                )?,
                rich_budget,
            )?;
        }
    }

    let scratch = paint_nodes.validation_scratch;
    let paint = with_rich_scratch(rich_budget, scratch, || {
        crate::PaintIR::from_nodes(paint_nodes.nodes)
            .map_err(|error| FramePipelineError::Graphics(error.into()))
    })?;
    let snapshot =
        crate::FramePaintSnapshot::new(paint, scratch, geometry.map(PixelGeometry::identity));
    Ok(snapshot.with_canvas(canvas))
}

/// The page's own background: the root's, or that of the one element the app has under it, where
/// that is as wide as the page. A box further inside does not colour the page. Cells show a translucent
/// one as if it were opaque; in a picture the terminal's own shows through, and the colour that
/// makes is not known here.
fn page_background(
    state: &EngineState,
    records: &[PlacementPaint],
    layout: &LayoutResult,
    viewport: PaintRect,
    in_pixels: bool,
) -> Option<crate::AnsiColor> {
    let root = records.iter().find(|record| {
        !record.placement.is_overlay
            && state.nodes.get(&record.node_id).is_some_and(|node| node.parent.is_none())
    })?;
    let page = if root.style.paint().background().alpha == 0 {
        let only = only_element(state, layout, root.placement.id)?;
        records.iter().find(|record| {
            record.placement.id == only
                && record.bounds.x <= viewport.x
                && record.bounds.width >= viewport.width
        })?
    } else {
        root
    };
    let color = page.style.paint().background();
    if color.alpha == 0 || (in_pixels && color.alpha != u8::MAX) {
        return None;
    }
    Some(match color.palette {
        Some(crate::PaletteColor::Ansi16(index)) => crate::AnsiColor::Ansi16(index),
        Some(crate::PaletteColor::Ansi256(index)) => crate::AnsiColor::Ansi256(index),
        _ => crate::AnsiColor::TrueColor { red: color.red, green: color.green, blue: color.blue },
    })
}

/// The one element in the box of the node `root`; `None` beside others, in sight or not.
fn only_element(state: &EngineState, layout: &LayoutResult, root: u64) -> Option<u64> {
    let all = state.layout_cache.placement_range(root)?;
    let first = layout.placements.at(all.start + 1)?;
    let inside = first.owner_id == Some(root) && !first.is_overlay;
    let own = state.layout_cache.placement_range(first.id).filter(|_| inside)?;
    (own.end == all.end).then_some(first.id)
}

/// The pixels of a frame, and where its surfaces may begin and end.
#[derive(Clone, Copy)]
pub(crate) struct SurfaceGrid<'g> {
    pub(crate) geometry: &'g PixelGeometry,
    /// The terminal shows an image in whole cells and takes no pixel offset (Kitty's placeholder
    /// cells, behind tmux).
    pub(crate) whole_cells: bool,
    /// The terminal continues the colour of the first and last column into its window margin.
    pub(crate) edge_cells_fill_margin: bool,
}

impl SurfaceGrid<'_> {
    pub(super) fn cell(self) -> crate::PixelDimensions {
        self.geometry.identity().cell_dimensions()
    }

    /// The bounds of the surface that draws `bounds`: exactly those pixels, so that a surface
    /// moved by a pixel stays the same image, or the whole cells they reach into.
    pub(super) fn surface(self, bounds: PaintRect) -> Result<PaintRect, FramePipelineError> {
        if self.whole_cells { align_to_cells(bounds, self.cell()) } else { Ok(bounds) }
    }

    /// Whether the terminal continues cells of `bounds` into its window margin.
    pub(super) fn reaches_margin(self, bounds: PaintRect) -> bool {
        let window = paint_rect(self.geometry.device_bounds());
        let right = |rect: PaintRect| i64::from(rect.x) + i64::from(rect.width);
        self.edge_cells_fill_margin && (bounds.x <= window.x || right(bounds) >= right(window))
    }
}

/// Expand `bounds` to the whole cells it reaches into.
pub(super) fn align_to_cells(
    bounds: PaintRect,
    cell: crate::PixelDimensions,
) -> Result<PaintRect, FramePipelineError> {
    let overflow = || {
        FramePipelineError::Engine(EngineError::invalid_input(
            "raster bounds cannot be aligned to the cell grid",
        ))
    };
    let (cell_width, cell_height) = (i64::from(cell.width()), i64::from(cell.height()));
    let left = i64::from(bounds.x).div_euclid(cell_width) * cell_width;
    let top = i64::from(bounds.y).div_euclid(cell_height) * cell_height;
    let right = i64::from(bounds.x) + i64::from(bounds.width);
    let bottom = i64::from(bounds.y) + i64::from(bounds.height);
    let right = -(-right).div_euclid(cell_width) * cell_width;
    let bottom = -(-bottom).div_euclid(cell_height) * cell_height;
    Ok(PaintRect::new(
        i32::try_from(left).map_err(|_| overflow())?,
        i32::try_from(top).map_err(|_| overflow())?,
        u32::try_from(right - left).map_err(|_| overflow())?,
        u32::try_from(bottom - top).map_err(|_| overflow())?,
    ))
}

/// The surface of a promoted context: its boxes and all the ink of the texts it draws.
fn context_surface(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
    grid: SurfaceGrid<'_>,
) -> Result<PaintRect, FramePipelineError> {
    let bounds = context_entries(context, order)
        .filter_map(|entry| text.drawn(entry))
        .fold(context.bounds(), |surface, drawn| drawn.grow(surface));
    grid.surface(bounds)
}

/// Paint entries a promoted context owns, in stacking order.
pub(super) fn context_entries<'o, 'a>(
    context: &RasterPromotionContext,
    order: &'o PaintOrder<'a>,
) -> impl Iterator<Item = &'o crate::PaintOrderEntry<'a>> {
    let mut positions: Vec<usize> = context
        .source_orders()
        .iter()
        .filter_map(|source_order| order.position_of_source_order(*source_order))
        .collect();
    positions.sort_unstable();
    positions.dedup();
    positions.into_iter().filter_map(|position| order.entries().get(position))
}

fn drawn_text_orders(
    context: &RasterPromotionContext,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
) -> Vec<u64> {
    context_entries(context, order)
        .filter(|entry| text.will_draw(order, entry))
        .map(|entry| entry.node.stacking().order)
        .collect()
}

/// Earliest position in global painter order among the paint nodes with `source_orders`.
fn first_painter_position(
    order: &PaintOrder<'_>,
    source_orders: impl Iterator<Item = usize>,
) -> usize {
    source_orders
        .filter_map(|source_order| order.position_of_source_order(source_order))
        .min()
        .unwrap_or(usize::MAX)
}

fn promotion_context_admitted(
    context: &RasterPromotionContext,
    promotion: &crate::RasterPromotionPlan,
    order: &PaintOrder<'_>,
    text: &TextRaster<'_>,
) -> bool {
    !context.source_orders().iter().any(|source_order| {
        promotion.fallbacks().iter().any(|fallback| fallback.source_order() == *source_order)
    }) && context_has_raster_output(context, order, text)
}

pub(super) fn graphics_node_bounds(
    node: &PaintNode,
) -> Result<Option<PaintRect>, FramePipelineError> {
    match node {
        PaintNode::Shadow(shadow) if shadow.inset => Ok(Some(shadow.bounds)),
        PaintNode::Shadow(shadow) => crate::shadow_effect_bounds(
            shadow.bounds,
            shadow.offset,
            shadow.blur_radius,
            shadow.spread,
        )
        .map(Some),
        PaintNode::Rect(rect) => Ok(Some(rect.bounds)),
        PaintNode::RoundedRect(rect) => Ok(Some(rect.bounds)),
        PaintNode::Gradient(gradient) => Ok(Some(gradient.bounds)),
        PaintNode::Path(path) => Ok(Some(path.bounds)),
        PaintNode::Image(image) => Ok(image.decoded.as_ref().map(|_| image.bounds)),
        PaintNode::CellSurface(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_)
        | PaintNode::Custom(_) => Ok(None),
    }
}

fn direct_graphics_required(entry: crate::PaintOrderEntry<'_>, order: &PaintOrder<'_>) -> bool {
    match entry.node {
        PaintNode::Rect(rect) => {
            rect.fill.alpha != 0
                && (rect.fill.alpha != u8::MAX
                    || effective_context_opacity(order, entry.context) != u8::MAX)
        }
        // Without arcs it is the fill of a transformed flat box, which cells cannot place.
        PaintNode::RoundedRect(_) | PaintNode::Gradient(_) | PaintNode::Shadow(_) => true,
        PaintNode::Image(image) => image.decoded.is_some(),
        PaintNode::Path(path) => path.is_drawable(),
        _ => false,
    }
}
