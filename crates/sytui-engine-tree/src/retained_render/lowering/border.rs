//! Border and outline lowering: device radii, edge rectangles and line styles.

use super::super::model::PlacementPaint;
use super::{PaintNode, PaintRect, PropertyValue, StackingMetadata, StyleIR};

/// The corner radii of a box: lengths, and percentages of its own width and height, scaled down
/// together where neighbouring corners would overlap. Cells have no arc to size, so a rounded
/// corner there only says it is one, within half the box's short side.
pub(in super::super) fn corner_radii(
    node: &crate::node::RetainedNode,
    record: &PlacementPaint,
) -> crate::CornerRadii {
    let PlacementPaint { style, bounds, scale, pixel, cut_corners, .. } = record;
    let pixel = *pixel;
    let limit = bounds.width.min(bounds.height) / 2;
    let fractions = super::super::radii::corner_fractions(node);
    let lengths = style.paint().radii().to_array();
    let [top_left, top_right, bottom_right, bottom_left] = std::array::from_fn(|corner| {
        let px = scale.px(lengths[corner].x);
        match fractions[corner].filter(|_| !cut_corners[corner]) {
            Some(fraction) if pixel => crate::CornerRadius {
                x: share(fraction, bounds.width),
                y: share(fraction, bounds.height),
            },
            Some(fraction) if fraction > 0.0 => crate::CornerRadius::circle(limit),
            _ if pixel => crate::CornerRadius::circle(px),
            _ => crate::CornerRadius::circle(px.min(limit)),
        }
    });
    let radii = crate::CornerRadii { top_left, top_right, bottom_right, bottom_left };
    if pixel { radii.fitted(bounds.width, bounds.height) } else { radii }
}

/// `fraction` of `length` pixels.
pub(super) fn share(fraction: f64, length: u32) -> u32 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the fraction is bounded and not negative; the cast saturates"
    )]
    let pixels = (fraction * f64::from(length)).round() as u32;
    pixels
}

/// Which corners the node rounds, clockwise from the top-left, whatever the box fits them to.
pub(super) fn rounded_corners(
    node: &crate::node::RetainedNode,
    record: &PlacementPaint,
) -> [bool; 4] {
    let fractions = super::super::radii::corner_fractions(node);
    let lengths = record.style.paint().radii().to_array();
    std::array::from_fn(|corner| {
        fractions[corner]
            .filter(|_| !record.cut_corners[corner])
            .map_or(lengths[corner].x > 0, |fraction| fraction > 0.0)
    })
}

/// The border of a box whose sides have `colors`, as `pixel` paint or as edges for the cells.
pub(super) fn border_nodes(
    style: &StyleIR,
    (bounds, radii): (PaintRect, crate::CornerRadii),
    stacking: StackingMetadata,
    scale: super::super::model::LengthScale,
    (ascii_lines, line_styles): (bool, [crate::BorderLineStyle; 4]),
    transformed: bool,
    (colors, pixel): ([crate::PaintColor; 4], bool),
) -> Vec<PaintNode> {
    let one = colors.iter().all(|side| *side == colors[0]);
    let widths = style.paint().border().widths();
    // Pixels: a border is paint at its CSS width, flush with the box edge, each side in its own
    // colour and line style.
    if pixel {
        let same = widths.top == widths.right
            && widths.top == widths.bottom
            && widths.top == widths.left
            && line_styles.iter().all(|line| *line == line_styles[0]);
        if one && same {
            let ring = crate::RoundedRect::new(bounds, 0, colors[0])
                .with_radii(radii)
                .with_stroke(scale.px(widths.top))
                .with_line_style(line_styles[0]);
            return vec![PaintNode::RoundedRect(ring).with_stacking(stacking)];
        }
        let solid = line_styles.iter().all(|line| *line == crate::BorderLineStyle::Solid);
        if solid && !radii.is_zero() {
            return curved_sides(bounds, radii, widths, colors, stacking, scale);
        }
        let edges: Vec<PaintNode> = border_rects(style, bounds, scale)
            .into_iter()
            .filter(|(side, _)| colors[edge_index(*side)].alpha != 0)
            .map(|(side, edge)| {
                let color = colors[edge_index(side)];
                let line = line_styles[edge_index(side)];
                PaintNode::RoundedRect(
                    crate::RoundedRect::new(edge, 0, color).with_line_style(line),
                )
                .with_stacking(stacking)
            })
            .collect();
        if radii.is_zero() || edges.is_empty() {
            return edges;
        }
        // shortcut: sides of different line styles keep a square inner edge; the curve would
        // need each side's dashes laid along the arc.
        if let Ok(clip) =
            crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect_corners(bounds, radii))
        {
            return vec![PaintNode::clip_chain(clip, edges).with_stacking(stacking)];
        }
        return edges;
    }
    let uniform = one
        && widths.top == widths.right
        && widths.top == widths.bottom
        && widths.top == widths.left
        && widths.top != 0
        && line_styles.iter().all(|line| *line == line_styles[0]);
    // Straight edge rects clipped to a rounded mask leave gaps at the corners;
    // a uniform rounded border is one ring that follows the curve. A transformed
    // box's ring moves with its surface, where edge cells could not follow.
    // A border authored in the terminal's own foreground has no RGBA to paint,
    // but cell renderers still draw its lines.
    let drawn = |color: crate::PaintColor| {
        color.alpha != 0 || color.palette == Some(crate::PaletteColor::Default)
    };
    if (!radii.is_zero() || transformed) && uniform && drawn(colors[0]) {
        let mut ring = crate::RoundedRect::new(bounds, 0, colors[0])
            .with_radii(radii)
            .with_stroke(scale.px(widths.top))
            .with_line_style(line_styles[0]);
        if ascii_lines {
            ring = ring.with_ascii_lines();
        }
        return vec![PaintNode::RoundedRect(ring).with_stacking(stacking)];
    }
    border_rects(style, bounds, scale)
        .into_iter()
        .map(|(side, edge)| (side, edge, colors[edge_index(side)]))
        .filter(|(_, _, color)| drawn(*color))
        .map(|(side, edge, color)| {
            // The cells leave a moved flat box to its surface, so edges of unequal width are
            // fills of that surface; they are solid whatever their line style.
            if transformed && radii.is_zero() && color.alpha != 0 {
                return PaintNode::RoundedRect(crate::RoundedRect::new(edge, 0, color))
                    .with_stacking(stacking);
            }
            let mut rect = crate::Rect::new(edge, color)
                .with_border_edge(side)
                .with_line_style(line_styles[edge_index(side)]);
            if ascii_lines {
                rect = rect.with_ascii_lines();
            }
            PaintNode::Rect(rect).with_stacking(stacking)
        })
        .collect()
}

/// A rounded solid border: one ring per colour, which paints the sides of that colour between
/// the diagonals of its corners, so both edges stay curved.
fn curved_sides(
    bounds: PaintRect,
    radii: crate::CornerRadii,
    widths: crate::LayoutInsets,
    colors: [crate::PaintColor; 4],
    stacking: StackingMetadata,
    scale: super::super::model::LengthScale,
) -> Vec<PaintNode> {
    let widths = [widths.top, widths.right, widths.bottom, widths.left].map(|px| scale.px(px));
    (0..4)
        .filter(|&side| colors[side].alpha != 0 && !colors[..side].contains(&colors[side]))
        .map(|side| {
            let ring = crate::RoundedRect::new(bounds, 0, colors[side])
                .with_radii(radii)
                .with_side_widths(widths)
                .with_sides(colors.map(|color| color == colors[side]));
            PaintNode::RoundedRect(ring).with_stacking(stacking)
        })
        .collect()
}

/// The colours of the top, right, bottom and left border side.
pub(super) fn border_colors(
    node: &crate::node::RetainedNode,
    style: &StyleIR,
) -> [crate::PaintColor; 4] {
    ["top", "right", "bottom", "left"].map(|side| {
        super::super::validation::side_color(node, &format!("border-{side}-color"))
            .unwrap_or_else(|| style.paint().border().color())
    })
}

/// The side colours of a border the pixel route paints itself: at least one side visible.
pub(in super::super) fn pixel_border_colors(
    node: &crate::node::RetainedNode,
    style: &StyleIR,
) -> Option<[crate::PaintColor; 4]> {
    let widths = style.paint().border().widths();
    if [widths.top, widths.right, widths.bottom, widths.left] == [0; 4] {
        return None;
    }
    let colors = border_colors(node, style);
    colors.iter().any(|color| color.alpha != 0).then_some(colors)
}

const fn edge_index(edge: crate::BorderEdge) -> usize {
    match edge {
        crate::BorderEdge::Top => 0,
        crate::BorderEdge::Right => 1,
        crate::BorderEdge::Bottom => 2,
        crate::BorderEdge::Left => 3,
    }
}

/// Whole cells of `px` logical pixels on an axis whose cells are `unit` pixels:
/// rounded half-up in magnitude, and a non-zero length is never less than one cell.
pub(super) fn cells_of(px: i64, unit: u32) -> i32 {
    if px == 0 {
        return 0;
    }
    let unit = i64::from(unit.max(1));
    let magnitude = ((2 * px.abs() + unit) / (2 * unit)).max(1);
    i32::try_from(magnitude * px.signum()).unwrap_or(if px < 0 { i32::MIN } else { i32::MAX })
}

fn line_style_of(word: &str) -> crate::BorderLineStyle {
    match word {
        "dashed" => crate::BorderLineStyle::Dashed,
        "dotted" => crate::BorderLineStyle::Dotted,
        "double" => crate::BorderLineStyle::Double,
        _ => crate::BorderLineStyle::Solid,
    }
}

/// Line styles of the top, right, bottom and left border sides; solid unless retained.
pub(super) fn border_line_styles(node: &crate::node::RetainedNode) -> [crate::BorderLineStyle; 4] {
    ["top", "right", "bottom", "left"].map(|side| {
        match node.styles.get(format!("border-{side}-style").as_str()) {
            Some(PropertyValue::Text(word)) => line_style_of(word.as_str()),
            _ => crate::BorderLineStyle::Solid,
        }
    })
}

/// The line styles cells draw: a solid side 2 logical pixels wide or more is a heavy line,
/// since every width takes one cell.
pub(super) fn cell_line_styles(
    node: &crate::node::RetainedNode,
) -> Result<[crate::BorderLineStyle; 4], crate::FramePipelineError> {
    // Widths resolve over a one-pixel cell, which leaves them in logical pixels.
    let pixels = crate::layout_mapping::PaintLengths::new(
        crate::layout_mapping::LayoutMapper::new(crate::LayoutLimits::default()),
        crate::LayoutViewport { columns: 1, rows: 1 },
        None,
        true,
    );
    let zero = crate::LayoutInsets { top: 0, right: 0, bottom: 0, left: 0 };
    let widths = super::super::validation::style_border_widths(node, &pixels, zero)?;
    let widths = [widths.top, widths.right, widths.bottom, widths.left];
    let mut styles = border_line_styles(node);
    for (style, width) in styles.iter_mut().zip(widths) {
        if *style == crate::BorderLineStyle::Solid && width >= 2 {
            *style = crate::BorderLineStyle::Heavy;
        }
    }
    Ok(styles)
}

/// The outline of a node in cells: a ring outside the border box that never changes layout.
/// Widths and offsets are authored pixels, converted per axis by that axis's cell size.
pub(super) fn outline_nodes(
    node: &crate::node::RetainedNode,
    style: &StyleIR,
    bounds: PaintRect,
    stacking: StackingMetadata,
    ascii_lines: bool,
    (cell_width, cell_height): (u32, u32),
) -> Vec<PaintNode> {
    let line = match node.styles.get("outline-style") {
        Some(PropertyValue::Text(word))
            if matches!(word.as_str(), "solid" | "dashed" | "dotted" | "double") =>
        {
            line_style_of(word.as_str())
        }
        _ => return Vec::new(),
    };
    let px = |key| match node.styles.get(key) {
        Some(PropertyValue::Integer(value)) => *value,
        _ => 0,
    };
    let (width_x, width_y) = (
        i64::from(cells_of(px("outline-width"), cell_width)),
        i64::from(cells_of(px("outline-width"), cell_height)),
    );
    if width_x == 0 {
        return Vec::new();
    }
    let color = if node.styles.contains_key("outline-color") {
        super::super::validation::outline_color(node)
    } else {
        let foreground = style.paint().foreground();
        if foreground.alpha == 0 && foreground.palette.is_none() {
            crate::PaintColor::terminal_default()
        } else {
            foreground
        }
    };
    if color.alpha == 0 && color.palette != Some(crate::PaletteColor::Default) {
        return Vec::new();
    }
    let grow_x = i64::from(cells_of(px("outline-offset"), cell_width)) + width_x;
    let grow_y = i64::from(cells_of(px("outline-offset"), cell_height)) + width_y;
    let left = i64::from(bounds.x) - grow_x;
    let top = i64::from(bounds.y) - grow_y;
    let (Ok(x), Ok(y), Ok(width), Ok(height)) = (
        i32::try_from(left),
        i32::try_from(top),
        u32::try_from(i64::from(bounds.width) + 2 * grow_x),
        u32::try_from(i64::from(bounds.height) + 2 * grow_y),
    ) else {
        return Vec::new();
    };
    let (Ok(width_x), Ok(width_y)) = (u32::try_from(width_x), u32::try_from(width_y)) else {
        return Vec::new();
    };
    edge_rects(
        PaintRect::new(x, y, width, height),
        crate::LayoutInsets { top: width_y, right: width_x, bottom: width_y, left: width_x },
    )
    .into_iter()
    .map(|(side, edge)| {
        let mut rect =
            crate::Rect::new(edge, color).with_border_edge(side).with_line_style(line).as_outline();
        if ascii_lines {
            rect = rect.with_ascii_lines();
        }
        PaintNode::Rect(rect).with_stacking(stacking)
    })
    .collect()
}

/// A box-shadow ring in cells: a solid one-cell line frame in the ring of cells around
/// `bounds`, drawn as an outline so it sits above siblings and takes the box's corner radii.
pub(super) fn ring_nodes(
    bounds: PaintRect,
    color: crate::PaintColor,
    stacking: StackingMetadata,
    ascii_lines: bool,
) -> Vec<PaintNode> {
    let (Some(x), Some(y), Some(width), Some(height)) = (
        bounds.x.checked_sub(1),
        bounds.y.checked_sub(1),
        bounds.width.checked_add(2),
        bounds.height.checked_add(2),
    ) else {
        return Vec::new();
    };
    edge_rects(
        PaintRect::new(x, y, width, height),
        crate::LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
    )
    .into_iter()
    .map(|(side, edge)| {
        let mut rect = crate::Rect::new(edge, color).with_border_edge(side).as_outline();
        if ascii_lines {
            rect = rect.with_ascii_lines();
        }
        PaintNode::Rect(rect).with_stacking(stacking)
    })
    .collect()
}

/// The outline of a node in device pixels, `None` when nothing would be visible.
pub(super) fn pixel_outline_node(
    node: &crate::node::RetainedNode,
    style: &StyleIR,
    bounds: PaintRect,
    radii: crate::CornerRadii,
    stacking: StackingMetadata,
    scale: super::super::model::LengthScale,
) -> Option<PaintNode> {
    let line = match node.styles.get("outline-style") {
        Some(PropertyValue::Text(word))
            if matches!(word.as_str(), "solid" | "dashed" | "dotted" | "double") =>
        {
            line_style_of(word.as_str())
        }
        _ => return None,
    };
    let px = |key| match node.styles.get(key) {
        Some(PropertyValue::Integer(value)) => *value,
        _ => 0,
    };
    let width = u32::try_from(px("outline-width")).ok()?;
    let stroke = scale.px(width);
    if stroke == 0 {
        return None;
    }
    let color = if node.styles.contains_key("outline-color") {
        super::super::validation::outline_color(node)
    } else {
        style.paint().foreground()
    };
    if color.alpha == 0 {
        return None;
    }
    let offset = i32::try_from(px("outline-offset")).unwrap_or(if px("outline-offset") < 0 {
        i32::MIN
    } else {
        i32::MAX
    });
    let grow = i64::from(scale.signed_px(offset)) + i64::from(stroke);
    let x = i32::try_from(i64::from(bounds.x) - grow).ok()?;
    let y = i32::try_from(i64::from(bounds.y) - grow).ok()?;
    let outer_width = u32::try_from(i64::from(bounds.width) + 2 * grow).ok()?;
    let outer_height = u32::try_from(i64::from(bounds.height) + 2 * grow).ok()?;
    if outer_width == 0 || outer_height == 0 {
        return None;
    }
    let outer_radii = radii.map(|corner| corner.grown(grow)).fitted(outer_width, outer_height);
    let ring = crate::RoundedRect::new(PaintRect::new(x, y, outer_width, outer_height), 0, color)
        .with_radii(outer_radii)
        .with_stroke(stroke)
        .with_line_style(line)
        .as_outline();
    Some(PaintNode::RoundedRect(ring).with_stacking(stacking))
}

/// Border edges in device pixels; one reserved border cell draws one logical
/// pixel at the outer edge.
pub(in super::super) fn border_rects(
    style: &StyleIR,
    bounds: PaintRect,
    scale: super::super::model::LengthScale,
) -> Vec<(crate::BorderEdge, PaintRect)> {
    let border = style.paint().border();
    let cells = border.widths();
    let widths = crate::LayoutInsets {
        top: scale.px(cells.top),
        right: scale.px(cells.right),
        bottom: scale.px(cells.bottom),
        left: scale.px(cells.left),
    };
    edge_rects(bounds, widths)
}

/// The four edge rectangles of `bounds` at `widths`, clamped to the box; empty ones are dropped.
fn edge_rects(
    bounds: PaintRect,
    widths: crate::LayoutInsets,
) -> Vec<(crate::BorderEdge, PaintRect)> {
    if widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0 {
        return Vec::new();
    }
    let right = i32::try_from(bounds.width).ok().and_then(|width| bounds.x.checked_add(width));
    let bottom = i32::try_from(bounds.height).ok().and_then(|height| bounds.y.checked_add(height));
    let Some(right) = right else { return Vec::new() };
    let Some(bottom) = bottom else { return Vec::new() };
    // The sides run between the top and bottom edges, so a translucent corner is painted once.
    let inset = i32::try_from(widths.top).unwrap_or(i32::MAX);
    let side_y = bounds.y.saturating_add(inset);
    let side_height = bounds.height.saturating_sub(widths.top).saturating_sub(widths.bottom);
    [
        (
            crate::BorderEdge::Top,
            PaintRect::new(bounds.x, bounds.y, bounds.width, widths.top.min(bounds.height)),
        ),
        (
            crate::BorderEdge::Bottom,
            PaintRect::new(
                bounds.x,
                bottom.saturating_sub(i32::try_from(widths.bottom).unwrap_or(i32::MAX)),
                bounds.width,
                widths.bottom.min(bounds.height),
            ),
        ),
        (
            crate::BorderEdge::Left,
            PaintRect::new(bounds.x, side_y, widths.left.min(bounds.width), side_height),
        ),
        (
            crate::BorderEdge::Right,
            PaintRect::new(
                right.saturating_sub(i32::try_from(widths.right).unwrap_or(i32::MAX)),
                side_y,
                widths.right.min(bounds.width),
                side_height,
            ),
        ),
    ]
    .into_iter()
    .filter(|(_, edge)| edge.width != 0 && edge.height != 0)
    .collect()
}
