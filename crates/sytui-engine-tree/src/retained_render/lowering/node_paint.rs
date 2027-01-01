//! Steps that lower one retained placement into paint nodes, in paint order.

use sytui_protocol::{PropertyValue, StyleGradientValue, StylePaintColor, StyleShadowValue};

use super::super::model::{LengthScale, Moved, PlacementPaint, contains_rect};
use super::super::rich_nodes::RichPaintNodes;
use super::super::validation::{end_point, gradient_line};
use super::{
    border_colors, border_line_styles, border_nodes, cell_line_styles, cells_of, drawn_text,
    native_text_source, outline_nodes, pixel_border_colors, pixel_outline_node, ring_nodes,
    rounded_corners,
};
use crate::style_color::{filter_style_color, resolved_paint_color};
use crate::style_css::{Color, Rgba, parse_chain, stops_on_line};
use crate::{
    EngineError, FramePipelineError, GradientStop, PaintClip, PaintClipChain, PaintColor,
    PaintNode, PaintPoint, PaintRect, PaintResourceRef, RasterPromotionReason, StackingMetadata,
};

type RichBudget<'a, 'b> = &'a mut Option<&'b mut dyn crate::RichStyleBudget>;

/// A box-shadow ring on the cell route: spread only, no blur or offset.
#[derive(Clone, Copy)]
pub(super) struct CellRing {
    color: PaintColor,
    /// On the box's own edge cells rather than the cells around it.
    inset: bool,
}

pub(super) struct NodePaint<'a> {
    pub(super) state: &'a crate::EngineState,
    pub(super) record: &'a PlacementPaint,
    pub(super) node: &'a crate::node::RetainedNode,
    /// Set on a box that was extended to a border it lies against (pixel route only).
    pub(super) met: Option<super::super::border_gap::MetBorder>,
    pub(super) radii: crate::CornerRadii,
    pub(super) stacking: StackingMetadata,
    pub(super) content: StackingMetadata,
    pub(super) cell: (u32, u32),
}

impl NodePaint<'_> {
    /// Splits the box shadows into outer and inner layers, bottom layer first. Cells cannot draw
    /// a ring (a spread with no blur or offset) without covering the box's interior, so a ring
    /// comes back as its colour and side instead, one cell wide whatever its spread.
    pub(super) fn shadow_layers(&self) -> (Vec<PaintNode>, Vec<PaintNode>, Option<CellRing>) {
        let style = &self.record.style;
        let (mut outer, mut inner) = (Vec::new(), Vec::new());
        let mut cell_ring = None;
        if !self.record.hidden {
            let first = style.paint().shadow().map(|shadow| (shadow, style.paint().shadow_inset()));
            for (shadow, inset) in
                first.into_iter().chain(super::super::validation::extra_shadows(self.node)).rev()
            {
                let ring = shadow.spread() > 0
                    && shadow.blur_radius() == 0
                    && shadow.offset_x() == 0
                    && shadow.offset_y() == 0;
                if ring && !self.record.pixel {
                    cell_ring = match shadow.color() {
                        StylePaintColor::TerminalDefault => Some(style.paint().foreground()),
                        color => Some(resolved_paint_color(color)),
                    }
                    .filter(|color| color.alpha != 0)
                    .map(|color| CellRing { color, inset });
                    continue;
                }
                if let Some(node) = self.shadow_layer(shadow, inset) {
                    if inset { inner.push(node) } else { outer.push(node) }
                }
            }
        }
        (outer, inner, cell_ring)
    }

    /// As CSS composites `box-shadow`, shadows paint outside the node's rounded content clip but
    /// inside its opacity group. The first layer is the topmost.
    fn shadow_layer(&self, shadow: StyleShadowValue, inset: bool) -> Option<PaintNode> {
        let record = self.record;
        let scale = record.scale;
        let color = match shadow.color() {
            // `currentcolor` is the node's own text colour; the terminal's own foreground has
            // no RGB to composite.
            StylePaintColor::TerminalDefault => {
                let foreground = record.style.paint().foreground();
                if foreground.alpha == 0 {
                    return None;
                }
                foreground
            }
            color => resolved_paint_color(color),
        };
        let (cell_width, cell_height) = self.logical_unit();
        // A cell paint list is in cells: converting the authored pixels to whole cells here means
        // the cell backend never sees a length that rounds to nothing.
        let (offset, blur, spread) = if record.pixel {
            (
                PaintPoint::new(
                    scale.signed_px(shadow.offset_x()),
                    scale.signed_px(shadow.offset_y()),
                ),
                scale.blur_px(shadow.blur_radius()),
                scale.signed_px(shadow.spread()),
            )
        } else {
            (
                PaintPoint::new(
                    cells_of(i64::from(shadow.offset_x()), cell_width),
                    cells_of(i64::from(shadow.offset_y()), cell_height),
                ),
                cells_of(i64::from(shadow.blur_radius()), cell_height).unsigned_abs(),
                cell_spread(shadow.spread(), cell_height),
            )
        };
        Some(PaintNode::Shadow(
            crate::Shadow::new(record.bounds, offset, blur, spread, color)
                .with_radii(self.radii)
                .with_inset(inset)
                .with_cell_blocks(self.cell_blocks())
                .with_stacking(self.stacking),
        ))
    }

    /// Whether this node is drawn in cells that have block glyphs.
    fn cell_blocks(&self) -> bool {
        !self.record.pixel && !self.node.resolved_ascii
    }

    /// The corners of the box's own paint: where it meets a rounded border, those of its curve.
    fn box_radii(&self) -> crate::CornerRadii {
        self.met.map_or(self.radii, |met| met.radii)
    }

    /// Paint a flat fill that meets a border: the cells of the box as cells draw it anywhere, and
    /// the strips between them and the border. `None` where the border's curve reaches into those
    /// cells, which they cannot follow.
    fn fill_to_border(&self) -> Option<Vec<PaintNode>> {
        let met = self.met?;
        let (all, cells, color) =
            (self.record.bounds, met.cells, self.record.style.paint().background());
        let top = cells.y.abs_diff(all.y);
        let left = cells.x.abs_diff(all.x);
        let bottom = all.height.checked_sub(cells.height)?.checked_sub(top)?;
        let right = all.width.checked_sub(cells.width)?.checked_sub(left)?;
        let [top_left, top_right, bottom_right, bottom_left] = met.radii.to_array();
        if top_left.y.max(top_right.y) > top || bottom_left.y.max(bottom_right.y) > bottom {
            return None;
        }
        let square = crate::CornerRadius::default();
        let above =
            crate::CornerRadii { top_left, top_right, bottom_right: square, bottom_left: square };
        let below =
            crate::CornerRadii { top_left: square, top_right: square, bottom_right, bottom_left };
        let beside = crate::CornerRadii::default();
        let after = |start: i32, length: u32| start.saturating_add_unsigned(length);
        let strips = [
            (PaintRect::new(all.x, all.y, all.width, top), above),
            (PaintRect::new(all.x, cells.y, left, cells.height), beside),
            (PaintRect::new(after(cells.x, cells.width), cells.y, right, cells.height), beside),
            (PaintRect::new(all.x, after(cells.y, cells.height), all.width, bottom), below),
        ];
        let mut nodes = vec![PaintNode::rect(cells, color)];
        nodes.extend(
            strips.into_iter().filter(|(strip, _)| strip.width > 0 && strip.height > 0).map(
                |(strip, radii)| {
                    let strip = crate::RoundedRect::new(strip, 0, color).with_radii(radii);
                    PaintNode::RoundedRect(strip.beside_cells())
                },
            ),
        );
        Some(nodes)
    }

    /// The box a background paints and the radii of its corners, by `background-clip`: the
    /// border box, inside the borders, or the content box.
    fn background_box(&self) -> (PaintRect, crate::CornerRadii) {
        let record = self.record;
        let bounds = record.bounds;
        let inside = match self.node.styles.get("background-clip") {
            Some(PropertyValue::Text(value)) if value.as_str() == "padding-box" => {
                let widths = record.style.paint().border().widths();
                let [top, right, bottom, left] =
                    [widths.top, widths.right, widths.bottom, widths.left]
                        .map(|width| record.scale.px(width));
                PaintRect::new(
                    bounds.x.saturating_add(i32::try_from(left).unwrap_or(i32::MAX)),
                    bounds.y.saturating_add(i32::try_from(top).unwrap_or(i32::MAX)),
                    bounds.width.saturating_sub(left).saturating_sub(right),
                    bounds.height.saturating_sub(top).saturating_sub(bottom),
                )
            }
            Some(PropertyValue::Text(value)) if value.as_str() == "content-box" => {
                record.content_bounds
            }
            _ => return (bounds, self.box_radii()),
        };
        let left = inside.x.abs_diff(bounds.x);
        let top = inside.y.abs_diff(bounds.y);
        let right = bounds.width.saturating_sub(inside.width).saturating_sub(left);
        let bottom = bounds.height.saturating_sub(inside.height).saturating_sub(top);
        (inside, self.box_radii().inset([top, right, bottom, left]))
    }

    /// The logical pixels of one unit of the paint list across and down, as layout counts them: of
    /// a device pixel, or of a cell.
    fn logical_unit(&self) -> (f64, f64) {
        let cell = self.state.layout_cell().map_or((8, 16), |cell| (cell.width(), cell.height()));
        let logical = 1.0 / LengthScale::new(cell.1).device(1.0);
        if self.record.pixel {
            (logical, logical)
        } else {
            (f64::from(cell.0) * logical, f64::from(cell.1) * logical)
        }
    }

    /// The shape of the node's gradient over `bounds`; an explicit radial size or extent is
    /// resolved on it in device pixels, or in cells.
    fn gradient_shape(&self, bounds: PaintRect) -> crate::GradientShape {
        let shape = self.record.style.paint().gradient_shape();
        let Some(PropertyValue::Text(size)) = self.node.styles.get("gradientRadius") else {
            return shape;
        };
        let parsed = size.as_str().split_once(' ').and_then(|(across, down)| {
            let (unit_x, unit_y) = self.logical_unit();
            let [radius_x, radius_y] = match across {
                "circle" | "ellipse" => self.extent_radii(bounds, across == "circle", down),
                _ => [
                    self.explicit_radius(across, bounds.width, unit_x)?,
                    self.explicit_radius(down, bounds.height, unit_y)?,
                ],
            };
            Some(crate::GradientShape::Ellipse { radius_x, radius_y })
        });
        parsed.unwrap_or(shape)
    }

    /// The stops of the node's gradient on the line it is drawn along; positions authored as
    /// lengths are resolved on that line in logical pixels.
    fn gradient_stops(
        &self,
        gradient: &StyleGradientValue,
        shape: crate::GradientShape,
        (bounds, start, end): (PaintRect, PaintPoint, PaintPoint),
    ) -> Vec<GradientStop> {
        let Some(PropertyValue::Text(lengths)) = self.node.styles.get("gradientLengths") else {
            return gradient
                .stops()
                .iter()
                .map(|stop| GradientStop::new(stop.position(), resolved_paint_color(stop.color())))
                .collect();
        };
        let (across, down) = self.logical_unit();
        let line = match shape {
            crate::GradientShape::Line => {
                let (dx, dy) = (end.x.abs_diff(start.x), end.y.abs_diff(start.y));
                (f64::from(dx) * across).hypot(f64::from(dy) * down)
            }
            crate::GradientShape::Ellipse { radius_x, .. } => f64::from(radius_x) * across,
            crate::GradientShape::Radial => {
                f64::from(bounds.width) * across * std::f64::consts::FRAC_1_SQRT_2
            }
            crate::GradientShape::Conic { .. } => 1.0,
        };
        let chain = self.node.resolved_filter.as_deref().map_or_default(parse_chain);
        let stops = stops_on_line(lengths.as_str(), line).unwrap_or_default();
        stops
            .into_iter()
            .filter_map(|stop| {
                let Color::Rgba(Rgba { r: red, g: green, b: blue, a: alpha }) = stop.color else {
                    return None;
                };
                let color = StylePaintColor::Rgba { red, green, blue, alpha };
                let color = resolved_paint_color(filter_style_color(color, &chain));
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "positions on the line are 0 to 100 percent"
                )]
                let position = (stop.position * 100.0).round().clamp(0.0, 10_000.0) as u16;
                Some(GradientStop::new(position, color))
            })
            .collect()
    }

    /// One explicit radius on a side of `length`, whose unit is `cell` logical pixels on cells.
    fn explicit_radius(&self, text: &str, length: u32, cell: f64) -> Option<u32> {
        if let Some(percent) = text.strip_suffix('%') {
            let fraction = percent.parse::<f64>().ok()? / 100.0;
            return Some(super::share(fraction, length));
        }
        let px: u32 = text.strip_suffix("px")?.parse::<f64>().ok().map(round_px)?;
        Some(if self.record.pixel {
            self.record.scale.px(px)
        } else {
            cells_of(i64::from(px), cell).unsigned_abs()
        })
    }

    /// The radii of an extent keyword about the centre of `bounds`: to its sides or its corners.
    /// A circle is round on screen, so on cells it is measured in logical pixels.
    fn extent_radii(&self, bounds: PaintRect, circle: bool, extent: &str) -> [u32; 2] {
        let (unit_x, unit_y) = self.logical_unit();
        let half_width = f64::from(bounds.width) * unit_x / 2.0;
        let half_height = f64::from(bounds.height) * unit_y / 2.0;
        let (across, down) = if circle {
            let radius = match extent {
                "closest-side" => half_width.min(half_height),
                "farthest-side" => half_width.max(half_height),
                _ => half_width.hypot(half_height),
            };
            (radius, radius)
        } else {
            (half_width, half_height)
        };
        [super::share(across / unit_x, 1), super::share(down / unit_y, 1)]
    }

    pub(super) fn push_fill(
        &self,
        body: &mut RichPaintNodes,
        rich_budget: RichBudget<'_, '_>,
    ) -> Result<(), FramePipelineError> {
        let record = self.record;
        let style = &record.style;
        let (bounds, radii) = self.background_box();
        if bounds.width == 0 || bounds.height == 0 {
            return Ok(());
        }
        let clipped = bounds != record.bounds;
        let stacking = self.stacking;
        if let Some(gradient) = style.paint().gradient().filter(|_| !record.hidden) {
            let (start, end) = match style.paint().gradient_direction() {
                Some(direction) => gradient_line(bounds, direction),
                None => (
                    PaintPoint::new(bounds.x, bounds.y),
                    end_point(bounds, "gradient", "graphics paint")?,
                ),
            };
            let shape = self.gradient_shape(bounds);
            let stops = self.gradient_stops(gradient, shape, (bounds, start, end));
            let bytes =
                stops.len().checked_mul(core::mem::size_of::<GradientStop>()).ok_or_else(|| {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "rich paint stop storage overflowed",
                    ))
                })?;
            crate::reserve_rich(rich_budget, bytes).map_err(FramePipelineError::Engine)?;
            let mut gradient = PaintNode::Gradient(
                crate::Gradient::new(bounds, start, end, stops)
                    .with_shape(shape)
                    .with_cell_blocks(self.cell_blocks()),
            )
            .with_stacking(stacking);
            // The box's own clip rounds the border box only; a smaller background has its own.
            if (clipped || self.met.is_some()) && record.pixel && !radii.is_zero() {
                let clip =
                    PaintClipChain::from_clip(PaintClip::rounded_rect_corners(bounds, radii))
                        .map_err(|error| FramePipelineError::Graphics(error.into()))?;
                gradient = PaintNode::clip_chain(clip, vec![gradient]).with_stacking(stacking);
            }
            body.push(gradient, rich_budget)?;
        } else if !record.hidden
            && (style.paint().background().alpha != 0
                || style.paint().background().palette == Some(crate::PaletteColor::Default))
        {
            // An explicit `default` has no RGBA to paint, but cell renderers
            // still clear what lies beneath it with the terminal's background.
            // Cells cannot sit off the layout box, so a transformed flat box is a surface:
            // a rounded rect without arcs.
            // A cell box has no sub-cell arc, so its rounded corners become block caps
            // on the authored corners, which the radii may fit to nothing on a short box.
            let caps =
                crate::CornerRadii::circles(rounded_corners(self.node, record).map(u32::from));
            let capped = !record.pixel && !clipped && !self.node.resolved_ascii && !caps.is_zero();
            // Border and fill share one paint order, and the cell layer leaves an order that holds a
            // rounded rect to the image. So a box with a pixel border puts its fill there too.
            let pixel_border =
                record.pixel && pixel_border_colors(self.node, &record.style).is_some();
            // Cells take a border's corners from the box, not from a fill inside it.
            let square = radii.is_zero() || (clipped && !record.pixel);
            // A cell cannot end a fill inside itself, so pixels draw a clipped one.
            let flat = square && !(record.pixel && clipped);
            if self.radii.is_zero()
                && !clipped
                && !record.moved.is_surface()
                && !pixel_border
                && let Some(nodes) = self.fill_to_border()
            {
                for node in nodes {
                    body.push(node.with_stacking(stacking), rich_budget)?;
                }
                return Ok(());
            }
            let flat = flat && self.met.is_none();
            let background = if flat && !record.moved.is_surface() && !capped && !pixel_border {
                PaintNode::rect(bounds, style.paint().background())
            } else {
                let rounded = crate::RoundedRect::new(bounds, 0, style.paint().background())
                    .with_radii(radii);
                PaintNode::RoundedRect(if capped { rounded.with_cell_caps(caps) } else { rounded })
            };
            body.push(background.with_stacking(stacking), rich_budget)?;
        }
        Ok(())
    }

    pub(super) fn push_decorations(
        &self,
        cell_ring: Option<CellRing>,
        body: &mut RichPaintNodes,
        rich_budget: RichBudget<'_, '_>,
    ) -> Result<(), FramePipelineError> {
        let record = self.record;
        let node = self.node;
        let bounds = record.bounds;
        let stacking = self.stacking;
        let ascii_lines = node.resolved_ascii;
        if let (Some(color), Ok(last), Ok(bottom)) = (
            cell_ring.filter(|ring| ring.inset).map(|ring| ring.color),
            i32::try_from(bounds.width.saturating_sub(1)),
            i32::try_from(bounds.height.saturating_sub(1)),
        ) && bounds.width >= 2
            && bounds.height >= 3
        {
            // A box under three rows has no interior row to carry a frame: its two side
            // cells would show as lone bars, so the ring is dropped and the fill is the shape.
            let edges = [
                (crate::BorderEdge::Left, PaintRect::new(bounds.x, bounds.y, 1, bounds.height)),
                (
                    crate::BorderEdge::Right,
                    PaintRect::new(bounds.x.saturating_add(last), bounds.y, 1, bounds.height),
                ),
                (crate::BorderEdge::Top, PaintRect::new(bounds.x, bounds.y, bounds.width, 1)),
                (
                    crate::BorderEdge::Bottom,
                    PaintRect::new(bounds.x, bounds.y.saturating_add(bottom), bounds.width, 1),
                ),
            ];
            for (side, rect) in edges {
                let mut edge = crate::Rect::new(rect, color).with_border_edge(side).as_outline();
                if ascii_lines {
                    edge = edge.with_ascii_lines();
                }
                body.push(PaintNode::Rect(edge).with_stacking(stacking), rich_budget)?;
            }
        }
        if !record.hidden {
            let painted = record.pixel.then(|| pixel_border_colors(node, &record.style)).flatten();
            for border in border_nodes(
                &record.style,
                (bounds, self.box_radii()),
                stacking,
                record.scale,
                (
                    ascii_lines,
                    if record.pixel { border_line_styles(node) } else { cell_line_styles(node)? },
                ),
                record.moved.is_surface(),
                painted.map_or_else(
                    || (border_colors(node, &record.style), false),
                    |colors| (colors, true),
                ),
            ) {
                body.push(border, rich_budget)?;
            }
        }
        Ok(())
    }

    pub(super) fn outline_layer(&self, cell_ring: Option<CellRing>) -> Vec<PaintNode> {
        let record = self.record;
        if record.hidden {
            return Vec::new();
        }
        let ascii_lines = self.node.resolved_ascii;
        if record.pixel {
            pixel_outline_node(
                self.node,
                &record.style,
                record.bounds,
                self.radii,
                self.stacking,
                record.scale,
            )
            .into_iter()
            .collect()
        } else {
            let outline = outline_nodes(
                self.node,
                &record.style,
                record.bounds,
                self.stacking,
                ascii_lines,
                self.logical_unit(),
            );
            // An outline draws over a ring on the same cells, as in CSS.
            // A one-row box cannot host an outer frame without painting the rows above and
            // below it, which belong to its neighbours: CSS's ring takes no space, so the
            // cell route draws none there.
            match cell_ring.filter(|ring| !ring.inset && record.bounds.height >= 2) {
                Some(ring) if outline.is_empty() => {
                    ring_nodes(record.bounds, ring.color, self.stacking, ascii_lines)
                }
                _ => outline,
            }
        }
    }

    pub(super) fn push_content(
        &self,
        body: &mut RichPaintNodes,
        rich_budget: RichBudget<'_, '_>,
    ) -> Result<(), FramePipelineError> {
        let (state, record, node, content) = (self.state, self.record, self.node, self.content);
        if record.hidden {
            return Ok(());
        }
        if let Some(image) = super::super::image_producer::produce(state, record, node, content) {
            body.push(image, rich_budget)?;
        }
        if let Some(custom) = &node.custom_paint {
            if !contains_rect(record.content_bounds, custom.bounds()) {
                return Err(FramePipelineError::Engine(EngineError::invalid_input(
                    "custom paint bounds exceed the assigned layout bounds",
                )));
            }
            body.push(PaintNode::custom(custom.clone().with_stacking(content)), rich_budget)?;
        }
        super::super::canvas_producer::append(state, record, content, body, rich_budget)?;
        super::super::icon_producer::append(state, record, content, body, rich_budget)
    }

    pub(super) fn push_text(
        &self,
        arcs: &[(PaintRect, crate::CornerRadii)],
        body: &mut RichPaintNodes,
        rich_budget: RichBudget<'_, '_>,
    ) -> Result<(), FramePipelineError> {
        let (state, record, node, content) = (self.state, self.record, self.node, self.content);
        let (bounds, content_bounds, radii) = (record.bounds, record.content_bounds, self.radii);
        let Some(text) = drawn_text(node, record.parts.as_deref()).filter(|_| !record.hidden)
        else {
            return Ok(());
        };
        // A focused empty input still anchors its caret.
        let focused_input = node.kind == crate::NodeKind::Text
            && matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)));
        if (text.is_empty() && !focused_input)
            || content_bounds.width == 0
            || content_bounds.height == 0
        {
            return Ok(());
        }
        let source = state
            .native_text_sources
            .get_or_build(record.node_id, || native_text_source(node, text))?;
        let resource =
            PaintResourceRef::native_text(node.handle.node().get(), node.handle.generation().get())
                .map_err(|error| FramePipelineError::Graphics(error.into()))?;
        // The ink of text on a shared line may reach a cell past its box on either side; the
        // cell paint list counts cells, not pixels, and draws no ink.
        let overhang = if record.pixel {
            super::super::text::run_overhang(state, node, record.parts.as_deref(), self.cell.0)
        } else {
            0
        };
        let reach = PaintRect::new(
            content_bounds.x.saturating_sub(overhang),
            content_bounds.y,
            content_bounds
                .width
                .saturating_add(u32::try_from(overhang).unwrap_or(0).saturating_mul(2)),
            content_bounds.height,
        );
        let mut anchor =
            PaintNode::native_text_with_source(resource, reach, source.as_ref().clone())
                .with_native_text_policy(record.style.text())
                .with_stacking(content);
        // A route that shows no pixel text keeps every glyph on the terminal's cells, whatever the
        // typography, arcs or transforms around it; the pixel surfaces under them stay.
        let cells_only = record.pixel && !state.pixel_text;
        let pixel_text = record.pixel && !cells_only;
        // Every sans text is drawn as pixels on the pixel route.
        let display = !cells_only
            && (super::super::text::has_display_typography(node)
                || (record.pixel
                    && crate::layout_mapping::proportional_request(
                        node,
                        state.foreground_known(),
                    )
                    .is_some()));
        // An arc of this box or of a rounded ancestor cuts the text box.
        let cut = pixel_text
            && ((!radii.is_zero() && !crate::arcs_clear_of(bounds, radii, content_bounds))
                || arcs
                    .iter()
                    .any(|(clip, radii)| !crate::arcs_clear_of(*clip, *radii, content_bounds)));
        // Cells sit on the layout box: the text of a box a transform moved is pixels,
        // drawn where the box is.
        let moved = pixel_text && record.moved == Moved::Transform;
        if display || cut || moved {
            // Cells cannot draw the authored weight, family or size, nor
            // clip a glyph along an arc. The text is its own stacking
            // context, so only its own box becomes pixels and everything
            // around it stays cells.
            anchor =
                anchor.with_stacking(StackingMetadata::isolated(content.z_index, content.order));
        }
        if display {
            anchor = anchor.with_promotion_reason(RasterPromotionReason::DisplayTypography);
        }
        if moved {
            anchor = anchor.with_promotion_reason(RasterPromotionReason::Transform);
        }
        body.push(anchor, rich_budget)
    }

    pub(super) fn compose(
        &self,
        body: RichPaintNodes,
        outer: Vec<PaintNode>,
        outlines: Vec<PaintNode>,
        rich_budget: RichBudget<'_, '_>,
    ) -> Result<RichPaintNodes, FramePipelineError> {
        let record = self.record;
        let style = &record.style;
        let bounds = record.bounds;
        let stacking = self.stacking;
        let body = if self.radii.is_zero() || body.nodes.is_empty() {
            body
        } else {
            let scratch = if body.rich {
                // Single-clip validation's depth scratch dies before the immutable clip is allocated.
                let bytes =
                    core::mem::size_of::<PaintClip>() + core::mem::size_of::<Option<PaintRect>>();
                crate::reserve_rich(rich_budget, bytes).map_err(FramePipelineError::Engine)?;
                core::mem::size_of::<Option<PaintRect>>() + core::mem::size_of::<usize>()
            } else {
                0
            };
            let clip =
                PaintClipChain::from_clip(PaintClip::rounded_rect_corners(bounds, self.radii))
                    .map_err(|error| FramePipelineError::Graphics(error.into()))?;
            body.wrap(
                |nodes| PaintNode::clip_chain(clip, nodes).with_stacking(stacking),
                scratch,
                rich_budget,
            )?
        };
        let mut body = if outer.is_empty() {
            body
        } else {
            let mut with_shadows = RichPaintNodes::new();
            for shadow in outer {
                with_shadows.push(shadow, rich_budget)?;
            }
            with_shadows.extend(body, rich_budget)?;
            with_shadows
        };
        for outline in outlines {
            body.push(outline, rich_budget)?;
        }
        let body = if style.paint().opacity().value() == u8::MAX {
            body
        } else {
            body.wrap(
                |nodes| {
                    PaintNode::opacity_group(bounds, style.paint().opacity().value(), nodes)
                        .with_stacking(stacking)
                },
                0,
                rich_budget,
            )?
        };
        if let Some(clip) = record.clip {
            body.wrap(|nodes| PaintNode::clip(clip, nodes).with_stacking(stacking), 0, rich_budget)
        } else {
            Ok(body)
        }
    }
}

/// A non-negative authored length in whole pixels.
fn round_px(px: f64) -> u32 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to the pixel range before the cast"
    )]
    let whole = px.clamp(0.0, 32_768.0).round() as u32;
    whole
}

/// A shadow spread in rows. Growing never rounds to nothing, like any shadow length; shrinking
/// rounds to nearest, so the small negative spread of a preset does not erase its cell shadow.
fn cell_spread(px: i32, cell_height: f64) -> i32 {
    if px >= 0 {
        return cells_of(i64::from(px), cell_height);
    }
    super::super::transform::device(f64::from(px) / cell_height)
}
