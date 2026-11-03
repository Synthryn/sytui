//! The cell backend: a paint list lowered to a composed cell screen.
//!
//! The walk follows the paint list's own structure. Clip nodes bound
//! everything beneath them, fills become cell backgrounds, border nodes become
//! box-drawing lines or solid edges, and native text anchors place the text
//! the frame laid out for them. The compositor then orders the surfaces by
//! layer, z-index and source order and writes the cells.

use std::collections::{BTreeMap, BTreeSet};

use super::{
    FramePipelineError,
    cell_border::{BorderBox, exact_style},
    cell_text::{CellColors, CellSidecar, empty_surface_frame},
};
use crate::{
    CompositeClip, CompositeFrame, CornerRadii, GradientStop, LayoutRect, NativeTextAnchor,
    PaintColor, PaintIR, PaintNode, PaintRect, PaintSurface, PaintTransform, TextFrame,
    UnicodeProfile, VisualLayer, compose,
};

/// Placement source orders whose rounded, gradient or translucent surface the
/// graphics layer paints, so the cell layer must leave them to it.
pub(super) fn raster_owned_orders(pixel_paint: &PaintIR) -> BTreeSet<u64> {
    pixel_paint
        .iter()
        .filter(|node| match node {
            PaintNode::ClipChain(chain) => {
                chain.chain.clips().iter().any(|clip| clip.shape().radii().is_some())
            }
            PaintNode::RoundedRect(_) | PaintNode::Gradient(_) => true,
            PaintNode::OpacityGroup(group) => group.opacity != u8::MAX,
            _ => false,
        })
        .map(|node| node.stacking().order)
        .collect()
}

pub(super) fn lower_to_composite(
    paint: &PaintIR,
    sidecar: &CellSidecar,
    raster_orders: &BTreeSet<u64>,
    columns: usize,
    rows: usize,
    profile: UnicodeProfile,
) -> Result<CompositeFrame, FramePipelineError> {
    let viewport = PaintRect::new(
        0,
        0,
        u32::try_from(columns).unwrap_or(u32::MAX),
        u32::try_from(rows).unwrap_or(u32::MAX),
    );
    let mut lowering = Lowering {
        sidecar,
        raster_orders,
        surfaces: Vec::new(),
        placements: BTreeMap::new(),
        raster_boxes: Vec::new(),
        borders: BTreeMap::new(),
        empty: empty_surface_frame(profile)?,
    };
    lowering.visit_all(paint.nodes(), Scope { clip: viewport })?;
    let Lowering { mut surfaces, borders, .. } = lowering;
    for (order, border) in borders {
        border.append(
            &mut surfaces,
            order,
            layer_of(sidecar, order),
            sidecar.colors(order),
            profile,
        )?;
    }
    Ok(compose(columns, rows, &surfaces)?)
}

#[derive(Clone, Copy)]
struct Scope {
    clip: PaintRect,
}

/// What the walk has learned about one placement from its own paint nodes.
#[derive(Clone, Copy, Default)]
struct PlacementState {
    radii: CornerRadii,
    boxed: bool,
}

struct Lowering<'a> {
    sidecar: &'a CellSidecar,
    raster_orders: &'a BTreeSet<u64>,
    surfaces: Vec<PaintSurface>,
    placements: BTreeMap<u64, PlacementState>,
    /// Boxes of placements the graphics layer owns, in paint order.
    raster_boxes: Vec<PaintRect>,
    borders: BTreeMap<u64, BorderBox>,
    empty: TextFrame,
}

impl Lowering<'_> {
    fn visit_all(&mut self, nodes: &[PaintNode], scope: Scope) -> Result<(), FramePipelineError> {
        for node in nodes {
            self.visit(node, scope)?;
        }
        Ok(())
    }

    fn visit(&mut self, node: &PaintNode, scope: Scope) -> Result<(), FramePipelineError> {
        let stacking = node.stacking();
        let order = stacking.order;
        match node {
            PaintNode::Clip(clip) => {
                if let Some(clip) = intersect(scope.clip, clip.rect) {
                    self.visit_all(node.children(), Scope { clip })?;
                }
            }
            PaintNode::ClipChain(chain) => {
                if chain.chain.is_effectively_empty() {
                    return Ok(());
                }
                let state = self.placements.entry(order).or_default();
                for radii in chain.chain.clips().iter().filter_map(|clip| clip.shape().radii()) {
                    state.radii = radii;
                }
                let bounds = chain.chain.effective_bounds();
                let clip = match bounds {
                    Some(bounds) => intersect(scope.clip, bounds),
                    None => Some(scope.clip),
                };
                if let Some(clip) = clip {
                    self.visit_all(node.children(), Scope { clip })?;
                }
            }
            PaintNode::Transform(transform) => {
                // Cells cannot be transformed; only an identity transform has a cell meaning.
                if transform.transform == PaintTransform::identity() {
                    self.visit_all(node.children(), scope)?;
                }
            }
            PaintNode::OpacityGroup(group) => {
                if group.opacity != u8::MAX {
                    self.note_box(order, group.bounds);
                }
                self.visit_all(node.children(), scope)?;
            }
            PaintNode::Rect(rect) => match rect.border_edge {
                Some(edge) => self
                    .border(order, scope, stacking.z_index, rect.fill)
                    .set_edge(edge, rect.bounds),
                None => self.fill(order, stacking.z_index, scope, rect.bounds, rect.fill, false),
            },
            PaintNode::RoundedRect(rect) => {
                self.placements.entry(order).or_default().radii = rect.radii;
                if rect.stroke == 0 {
                    self.note_box(order, rect.bounds);
                    self.fill(order, stacking.z_index, scope, rect.bounds, rect.fill, false);
                } else {
                    let ring = self.border(order, scope, stacking.z_index, rect.fill);
                    ring.set_ring(rect.bounds, rect.stroke, rect.radii);
                }
            }
            PaintNode::Gradient(gradient) => {
                self.note_box(order, gradient.bounds);
                let color = middle_stop(&gradient.stops);
                self.fill(order, stacking.z_index, scope, gradient.bounds, color, true);
            }
            PaintNode::NativeTextAnchor(anchor) => self.text(anchor, scope),
            PaintNode::Shadow(_)
            | PaintNode::Image(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Custom(_) => {}
        }
        Ok(())
    }

    /// Record the box of a placement the graphics layer owns.
    fn note_box(&mut self, order: u64, bounds: PaintRect) {
        if !self.raster_orders.contains(&order) {
            return;
        }
        let state = self.placements.entry(order).or_default();
        if !state.boxed {
            state.boxed = true;
            self.raster_boxes.push(bounds);
        }
    }

    fn border(
        &mut self,
        order: u64,
        scope: Scope,
        z_index: i32,
        color: PaintColor,
    ) -> &mut BorderBox {
        let radii = self.placements.get(&order).map(|state| state.radii);
        let border =
            self.borders.entry(order).or_insert_with(|| BorderBox::new(color, scope.clip, z_index));
        if let Some(radii) = radii {
            if !border.has_radii() {
                border.set_radii(radii);
            }
        }
        border
    }

    fn fill(
        &mut self,
        order: u64,
        z_index: i32,
        scope: Scope,
        bounds: PaintRect,
        color: PaintColor,
        gradient: bool,
    ) {
        if self.raster_orders.contains(&order) || color.alpha != u8::MAX {
            return;
        }
        let CellColors { background, .. } = self.sidecar.colors(order);
        let style = if gradient {
            // The authored solid fill, if any, stands in for the gradient.
            background.unwrap_or_else(|| exact_style(None, color, true))
        } else {
            exact_style(background, color, true)
        };
        let clip = composite_clip(scope.clip);
        self.surfaces.push(
            PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
                .with_z_index(z_index)
                .with_origin(bounds.x, bounds.y)
                .with_clip(clip)
                .with_background(layout_rect(bounds), style)
                .with_background_clip(clip),
        );
    }

    fn text(&mut self, anchor: &NativeTextAnchor, scope: Scope) {
        let order = anchor.stacking.order;
        let Some(frame) = self.sidecar.text(order) else { return };
        // Text never paints outside the anchor's box, however the frame wrapped.
        let Some(clip) = intersect(scope.clip, anchor.bounds) else { return };
        let mut surface = PaintSurface::new(frame.clone(), layer_of(self.sidecar, order), order)
            .with_z_index(anchor.stacking.z_index)
            .with_origin(anchor.bounds.x, anchor.bounds.y)
            .with_clip(composite_clip(clip));
        if self.raster_orders.contains(&order) {
            self.note_box(order, anchor.bounds);
        }
        if self.raster_boxes.iter().any(|raster| within(anchor.bounds, *raster)) {
            surface = surface.with_inverse_hidden();
        }
        self.surfaces.push(surface);
    }
}

fn layer_of(sidecar: &CellSidecar, order: u64) -> VisualLayer {
    if sidecar.is_overlay(order) { VisualLayer::Popover } else { VisualLayer::Content }
}

/// The color a gradient's solid stand-in takes: the stop nearest its middle.
fn middle_stop(stops: &[GradientStop]) -> PaintColor {
    stops
        .iter()
        .min_by_key(|stop| stop.position.abs_diff(5_000))
        .map_or_else(PaintColor::default, |stop| stop.color)
}

fn composite_clip(clip: PaintRect) -> CompositeClip {
    CompositeClip::new(clip.x, clip.y, clip.width, clip.height)
}

fn layout_rect(rect: PaintRect) -> LayoutRect {
    LayoutRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

fn intersect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let right_edge = end(left.x, left.width).min(end(right.x, right.width));
    let bottom_edge = end(left.y, left.height).min(end(right.y, right.height));
    if right_edge <= i64::from(x) || bottom_edge <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(right_edge - i64::from(x)).ok()?,
        u32::try_from(bottom_edge - i64::from(y)).ok()?,
    ))
}

/// Whether `inner` lies entirely inside `outer`.
fn within(inner: PaintRect, outer: PaintRect) -> bool {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    inner.x >= outer.x
        && inner.y >= outer.y
        && end(inner.x, inner.width) <= end(outer.x, outer.width)
        && end(inner.y, inner.height) <= end(outer.y, outer.height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        AnsiColor, AnsiStyleTable, BorderEdge, ClipChain, PaintClip, Rect, RoundedRect,
        StackingMetadata, default_unicode_profile,
    };

    const BORDER: PaintColor = PaintColor::rgb(10, 20, 30);
    const FILL: PaintColor = PaintColor::rgb(200, 100, 50);

    fn lower(nodes: Vec<PaintNode>) -> CompositeFrame {
        let paint = PaintIR::from_nodes(nodes).expect("paint");
        lower_to_composite(
            &paint,
            &CellSidecar::default(),
            &BTreeSet::new(),
            10,
            6,
            default_unicode_profile(),
        )
        .expect("lowered")
    }

    fn stacking() -> StackingMetadata {
        StackingMetadata::new(0, 1, false)
    }

    /// A 6x4 box at (1,1): fill plus its four border edges, `width` cells wide.
    fn bordered_box(width: u32) -> Vec<PaintNode> {
        let bounds = PaintRect::new(1, 1, 6, 4);
        let edge = |edge, rect| {
            PaintNode::Rect(Rect::new(rect, BORDER).with_border_edge(edge))
                .with_stacking(stacking())
        };
        vec![
            PaintNode::rect(bounds, FILL).with_stacking(stacking()),
            edge(BorderEdge::Top, PaintRect::new(1, 1, 6, width)),
            edge(BorderEdge::Bottom, PaintRect::new(1, 5 - width as i32, 6, width)),
            edge(BorderEdge::Left, PaintRect::new(1, 1, width, 4)),
            edge(BorderEdge::Right, PaintRect::new(7 - width as i32, 1, width, 4)),
        ]
    }

    fn rounded(radius: u32, children: Vec<PaintNode>) -> Vec<PaintNode> {
        let chain =
            ClipChain::from_clip(PaintClip::rounded_rect(PaintRect::new(1, 1, 6, 4), radius))
                .expect("chain");
        vec![PaintNode::clip_chain(chain, children).with_stacking(stacking())]
    }

    fn row(frame: &CompositeFrame, row: usize) -> String {
        (0..10).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
    }

    fn style_of(frame: &CompositeFrame, row: usize, column: usize) -> crate::render::AnsiStyle {
        AnsiStyleTable::new().get(frame.screen().cell(row, column).expect("cell").style())
    }

    #[test]
    fn one_cell_borders_become_square_box_drawing_lines_in_the_border_color() {
        let frame = lower(bordered_box(1));
        assert_eq!(row(&frame, 0), "          ");
        assert_eq!(row(&frame, 1), " ┌────┐   ");
        assert_eq!(row(&frame, 2), " │    │   ");
        assert_eq!(row(&frame, 3), " │    │   ");
        assert_eq!(row(&frame, 4), " └────┘   ");
        assert_eq!(
            style_of(&frame, 1, 1).foreground,
            AnsiColor::TrueColor { red: 10, green: 20, blue: 30 }
        );
        // The fill shows between the lines and under them.
        let fill = AnsiColor::TrueColor { red: 200, green: 100, blue: 50 };
        assert_eq!(style_of(&frame, 2, 3).background, fill);
        assert_eq!(style_of(&frame, 1, 3).background, fill);
        assert_eq!(style_of(&frame, 5, 3).background, AnsiColor::Default);
    }

    #[test]
    fn a_rounded_paint_rounds_the_line_corners() {
        let frame = lower(rounded(1, bordered_box(1)));
        assert_eq!(row(&frame, 1), " ╭────╮   ");
        assert_eq!(row(&frame, 4), " ╰────╯   ");
    }

    #[test]
    fn a_uniform_rounded_ring_is_a_rounded_one_cell_line_border() {
        let ring = PaintNode::RoundedRect(
            RoundedRect::new(PaintRect::new(1, 1, 6, 4), 0, BORDER)
                .with_radii(crate::CornerRadii::uniform(1))
                .with_stroke(1),
        )
        .with_stacking(stacking());
        let frame = lower(vec![ring]);
        assert_eq!(row(&frame, 1), " ╭────╮   ");
        assert_eq!(row(&frame, 2), " │    │   ");
        assert_eq!(row(&frame, 4), " ╰────╯   ");
    }

    #[test]
    fn wide_border_edges_stay_solid_fills_without_glyphs() {
        let frame = lower(bordered_box(2));
        let border = AnsiColor::TrueColor { red: 10, green: 20, blue: 30 };
        for (row, column) in [(1, 1), (1, 6), (2, 1), (2, 2), (3, 6), (4, 3), (4, 5)] {
            assert_eq!(frame.screen().text_at(row, column), None);
            assert_eq!(style_of(&frame, row, column).background, border, "cell {row},{column}");
        }
        // The two-cell edges leave a 2x0 interior; rows 2-3 keep two border columns each side.
        assert_eq!(style_of(&frame, 2, 3).background, border);
    }

    #[test]
    fn a_clip_node_bounds_every_node_beneath_it() {
        let clipped =
            PaintNode::clip(PaintRect::new(0, 0, 4, 3), bordered_box(1)).with_stacking(stacking());
        let frame = lower(vec![clipped]);
        assert_eq!(row(&frame, 1), " ┌──      ");
        assert_eq!(row(&frame, 2), " │        ");
        assert_eq!(row(&frame, 3), "          ");
        assert_eq!(
            style_of(&frame, 2, 3).background,
            AnsiColor::TrueColor { red: 200, green: 100, blue: 50 }
        );
        assert_eq!(style_of(&frame, 2, 4).background, AnsiColor::Default);
    }
}
