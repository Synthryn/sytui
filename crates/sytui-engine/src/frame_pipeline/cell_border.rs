use super::{FramePipelineError, empty_surface_frame};
use crate::{
    EngineError, LayoutPlacement, LayoutRect, PaintSurface, TextLayoutOptions, TextRun,
    TextRunBuffer, TextStyle, UnicodeProfile, VisualLayer,
};
use sytui_protocol::PropertyValue;

/// Paint the cell approximation after the node background and before its children.
pub(super) fn append(
    surfaces: &mut Vec<PaintSurface>,
    node: &crate::node::RetainedNode,
    placement: &LayoutPlacement,
    layer: VisualLayer,
    profile: UnicodeProfile,
) -> Result<(), FramePipelineError> {
    let Some(color) = crate::render::compact_border_style_for_node(node) else {
        return Ok(());
    };
    let Some(clip) = placement.clipped_rect else {
        return Ok(());
    };
    // Cell layout reserves border space only for authored widths; color alone must not cover content.
    let widths = crate::retained_render::style_border_widths(node, 0)?;
    if widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0 {
        return Ok(());
    }
    let bounds = placement.rect;
    let top = widths.top.min(bounds.height);
    let bottom = widths.bottom.min(bounds.height.saturating_sub(top));
    let left = widths.left.min(bounds.width);
    let right = widths.right.min(bounds.width.saturating_sub(left));
    let middle = bounds.height.saturating_sub(top).saturating_sub(bottom);
    // Non-overlapping edges bound overdraw by the node's own rectangle, even for tiny boxes.
    let edges = [
        LayoutRect { x: bounds.x, y: bounds.y, width: bounds.width, height: top },
        LayoutRect {
            x: bounds.x,
            y: offset(bounds.y, bounds.height.saturating_sub(bottom))?,
            width: bounds.width,
            height: bottom,
        },
        LayoutRect { x: bounds.x, y: offset(bounds.y, top)?, width: left, height: middle },
        LayoutRect {
            x: offset(bounds.x, bounds.width.saturating_sub(right))?,
            y: offset(bounds.y, top)?,
            width: right,
            height: middle,
        },
    ];
    // One-cell sides are drawn as box-drawing lines over the underlay (rounded corners for a
    // radius); wider sides keep the solid fill that reserves their full width.
    let line = crate::render::compact_border_line_style_for_node(node);
    let lines = [top == 1, bottom == 1, left == 1, right == 1];
    if let Some(style) = line {
        // Corner glyphs in [top-left, top-right, bottom-left, bottom-right] order.
        let corners = [
            ("radiusTopLeft", 0),
            ("radiusTopRight", 1),
            ("radiusBottomLeft", 2),
            ("radiusBottomRight", 3),
        ]
        .map(|(key, index)| if rounded(node, key) { ROUNDED[index] } else { SQUARE[index] });
        let horizontal = |left_corner: char, right_corner: char| {
            (0..bounds.width)
                .map(|column| match column {
                    0 if left == 1 => left_corner,
                    column if column + 1 == bounds.width && right == 1 => right_corner,
                    _ => '─',
                })
                .collect::<String>()
        };
        let vertical = vec!["│"; usize::try_from(middle).unwrap_or(0)].join("\n");
        let texts = [
            horizontal(corners[0], corners[1]),
            horizontal(corners[2], corners[3]),
            vertical.clone(),
            vertical,
        ];
        for ((edge, text), drawn) in edges.into_iter().zip(texts).zip(lines) {
            if drawn && edge.width > 0 && edge.height > 0 {
                surfaces.push(line_surface(&text, style, edge, clip, placement, layer, profile)?);
            }
        }
    }
    let frame = empty_surface_frame(profile)?;
    for (edge, drawn) in edges.into_iter().zip(lines) {
        if edge.width == 0 || edge.height == 0 || (drawn && line.is_some()) {
            continue;
        }
        surfaces.push(
            PaintSurface::new(
                frame.clone(),
                layer,
                u64::try_from(placement.source_order).unwrap_or(u64::MAX),
            )
            .with_z_index(placement.z_index)
            .with_origin(bounds.x, bounds.y)
            .with_background(edge, color)
            .with_background_clip(clip.into()),
        );
    }
    Ok(())
}

const SQUARE: [char; 4] = ['┌', '┐', '└', '┘'];
const ROUNDED: [char; 4] = ['╭', '╮', '╰', '╯'];

/// Whether one corner is rounded: its own radius key, else the shared radius.
fn rounded(node: &crate::node::RetainedNode, corner: &str) -> bool {
    match node.styles.get(corner).or_else(|| node.styles.get("radius")) {
        Some(PropertyValue::Integer(radius)) => *radius > 0,
        Some(PropertyValue::Text(radius)) => !matches!(radius.as_str(), "" | "0" | "none"),
        _ => false,
    }
}

fn line_surface(
    text: &str,
    style: TextStyle,
    edge: LayoutRect,
    clip: LayoutRect,
    placement: &LayoutPlacement,
    layer: VisualLayer,
    profile: UnicodeProfile,
) -> Result<PaintSurface, FramePipelineError> {
    let run = TextRun::new(text, style)?;
    let width = usize::try_from(edge.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "cell border width cannot be represented by the frame pipeline",
        ))
    })?;
    let frame = TextRunBuffer::new(&[run], profile)?.layout(width, TextLayoutOptions::default())?;
    Ok(PaintSurface::new(frame, layer, u64::try_from(placement.source_order).unwrap_or(u64::MAX))
        .with_z_index(placement.z_index)
        .with_origin(edge.x, edge.y)
        .with_clip(clip.into()))
}

fn offset(origin: i32, distance: u32) -> Result<i32, FramePipelineError> {
    i32::try_from(distance).ok().and_then(|distance| origin.checked_add(distance)).ok_or_else(
        || {
            FramePipelineError::Engine(EngineError::invalid_input(
                "cell border coordinate exceeds the retained geometry range",
            ))
        },
    )
}
