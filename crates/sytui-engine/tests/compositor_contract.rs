#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CompositeClip, CompositorError, CrossPlaneClipChain, LayoutRect,
    MAX_COMPOSITE_BACKGROUND_OVERDRAW, MAX_LAYOUT_NODES, PaintSurface, TextCursor,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, VisualLayer, compose,
    default_unicode_profile,
};

fn frame(
    value: &str,
    columns: usize,
    style: u64,
    cursor: Option<TextCursor>,
) -> sytui_engine::TextFrame {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions { cursor, selection: None })
        .expect("text frame")
}

#[test]
fn visual_layer_and_paint_order_are_deterministic() {
    let content = frame("base", 4, 1, None);
    let overlay = frame("OV", 4, 2, None);
    let composed = compose(
        4,
        1,
        &[
            PaintSurface::new(overlay, VisualLayer::Popover, 0),
            PaintSurface::new(content, VisualLayer::Content, 0),
        ],
    )
    .expect("compose");

    assert_eq!(composed.screen().text_at(0, 0), Some("O"));
    assert_eq!(composed.screen().text_at(0, 1), Some("V"));
    assert_eq!(composed.screen().cell(0, 0).expect("cell").style().id(), 2);
    assert_eq!(composed.screen().text_at(0, 2), Some("s"));
    assert_eq!(composed.screen().text_at(0, 3), Some("e"));
}

#[test]
fn clipped_wide_surface_does_not_leave_a_hole_or_split_a_grapheme() {
    let content = frame("abcd", 4, 1, None);
    let wide = frame("界", 4, 2, None);
    let clipped = compose(
        4,
        1,
        &[
            PaintSurface::new(content.clone(), VisualLayer::Content, 0),
            PaintSurface::new(wide.clone(), VisualLayer::Popover, 0)
                .with_clip(CompositeClip::new(1, 0, 2, 1)),
        ],
    )
    .expect("compose clipped");
    assert_eq!(clipped.screen().text_at(0, 0), Some("a"));
    assert_eq!(clipped.screen().text_at(0, 1), Some("b"));

    let whole = compose(
        4,
        1,
        &[
            PaintSurface::new(content, VisualLayer::Content, 0),
            PaintSurface::new(wide, VisualLayer::Popover, 0)
                .with_clip(CompositeClip::new(0, 0, 2, 1)),
        ],
    )
    .expect("compose whole");
    assert_eq!(whole.screen().text_at(0, 0), Some("界"));
    assert_eq!(whole.screen().text_at(0, 1), Some("界"));
}

#[test]
fn nested_cross_plane_visibility_drives_cell_surface_and_empty_output() {
    let content = frame("abcd", 4, 1, None);
    let wide = frame("界", 4, 2, None);
    let chain = CrossPlaneClipChain::from_rects([
        sytui_engine::PaintRect::new(0, 0, 4, 1),
        sytui_engine::PaintRect::new(0, 0, 2, 1),
    ])
    .expect("nested rectangular chain");
    let visibility = chain
        .resolve_logical(LayoutRect { x: 0, y: 0, width: 4, height: 1 })
        .expect("logical visibility");
    let composed = compose(
        4,
        1,
        &[
            PaintSurface::new(content, VisualLayer::Content, 0),
            PaintSurface::new(wide, VisualLayer::Popover, 0).with_logical_visibility(visibility),
        ],
    )
    .expect("compose nested clip");
    assert_eq!(composed.screen().text_at(0, 0), Some("界"));
    assert_eq!(composed.screen().text_at(0, 1), Some("界"));

    let empty = CrossPlaneClipChain::from_rect(sytui_engine::PaintRect::new(8, 0, 1, 1))
        .expect("emptying clip");
    let empty_visibility = empty
        .resolve_logical(LayoutRect { x: 0, y: 0, width: 4, height: 1 })
        .expect("empty visibility");
    let composed = compose(
        4,
        1,
        &[
            PaintSurface::new(frame("abcd", 4, 1, None), VisualLayer::Content, 0),
            PaintSurface::new(frame("界", 4, 2, None), VisualLayer::Popover, 0)
                .with_logical_visibility(empty_visibility),
        ],
    )
    .expect("compose empty clip");
    assert_eq!(composed.screen().text_at(0, 0), Some("a"));
}

#[test]
fn topmost_visible_cursor_wins_and_clip_filters_hidden_cursor() {
    let lower = frame("a", 2, 1, Some(TextCursor::new(0, sytui_engine::CursorShape::Bar, true)));
    let upper = frame("b", 2, 2, Some(TextCursor::new(0, sytui_engine::CursorShape::Block, true)));
    let composed = compose(
        2,
        1,
        &[
            PaintSurface::new(lower, VisualLayer::Content, 0),
            PaintSurface::new(upper, VisualLayer::Chrome, 0)
                .with_clip(CompositeClip::new(1, 0, 1, 1)),
        ],
    )
    .expect("compose cursor");
    assert_eq!(composed.cursor().expect("lower cursor").column(), 0);
}

#[test]
fn positioned_surface_translates_local_spans_into_the_viewport() {
    let local = frame("X", 1, 3, None);
    let composed =
        compose(4, 2, &[PaintSurface::new(local, VisualLayer::Content, 0).with_origin(2, 1)])
            .expect("positioned surface");

    assert_eq!(composed.screen().text_at(1, 2), Some("X"));
    assert_eq!(composed.screen().text_at(0, 2), None);
}

#[test]
fn z_index_orders_surfaces_within_a_visual_layer() {
    let lower = frame("L", 1, 1, None);
    let upper = frame("U", 1, 2, None);
    let composed = compose(
        1,
        1,
        &[
            PaintSurface::new(upper, VisualLayer::Popover, 0).with_z_index(1),
            PaintSurface::new(lower, VisualLayer::Popover, 99).with_z_index(0),
        ],
    )
    .expect("z-index ordering");

    assert_eq!(composed.screen().text_at(0, 0), Some("U"));
}

#[test]
fn equal_z_index_uses_source_order_as_a_stable_tie_breaker() {
    let first = frame("F", 1, 1, None);
    let second = frame("S", 1, 2, None);
    let composed = compose(
        1,
        1,
        &[
            PaintSurface::new(first, VisualLayer::Popover, 7).with_z_index(3),
            PaintSurface::new(second, VisualLayer::Popover, 7).with_z_index(3),
        ],
    )
    .expect("equal z-index ordering");

    assert_eq!(composed.screen().text_at(0, 0), Some("S"));
}

#[test]
fn clipped_background_fills_empty_cells_and_stays_behind_foreground_text() {
    let marker = 1_u64 << 63;
    let background = TextStyle::new(marker | (5 << 17));
    let foreground = TextStyle::new(marker | (8 << 8));
    let base = PaintSurface::new(frame("card", 4, foreground.id(), None), VisualLayer::Content, 0)
        .with_origin(0, 0)
        .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 2 }, background);
    let overlay = PaintSurface::new(frame("", 1, 0, None), VisualLayer::Popover, 0)
        .with_origin(0, 0)
        .with_background(LayoutRect { x: 1, y: 0, width: 3, height: 2 }, background)
        .with_clip(CompositeClip::new(2, 0, 2, 2));

    let composed = compose(4, 2, &[base, overlay]).expect("background composition");

    assert_eq!(
        composed.screen().cell(0, 0).expect("text").style().id(),
        marker | (8 << 8) | (5 << 17)
    );
    assert_eq!(composed.screen().text_at(0, 1), Some("a"));
    assert_eq!(composed.screen().text_at(0, 2), None);
    assert_eq!(composed.screen().cell(1, 3).expect("padding").style(), background);
}

#[test]
fn opaque_surface_replaces_underlay_before_clipped_child_content() {
    let marker = 1_u64 << 63;
    let base = TextStyle::new(marker | 1 | (2 << 8) | (5 << 17));
    let background = TextStyle::new(marker | (13 << 17));
    let child = TextStyle::new(marker | (8 << 8));
    let composed = compose(
        6,
        1,
        &[
            PaintSurface::new(frame("abcdef", 6, base.id(), None), VisualLayer::Content, 0),
            PaintSurface::new(frame("", 1, 0, None), VisualLayer::Popover, 0)
                .with_origin(0, 0)
                .with_background(LayoutRect { x: 0, y: 0, width: 6, height: 1 }, background)
                .with_background_clip(CompositeClip::new(1, 0, 4, 1)),
            PaintSurface::new(frame("C", 1, child.id(), None), VisualLayer::Popover, 1)
                .with_origin(3, 0),
        ],
    )
    .expect("clipped opaque surface");

    assert_eq!(composed.screen().text_at(0, 0), Some("a"));
    assert_eq!(composed.screen().cell(0, 0).expect("base").style(), base);
    assert_eq!(composed.screen().text_at(0, 1), None);
    assert_eq!(composed.screen().cell(0, 1).expect("fill").style(), background);
    assert_eq!(composed.screen().text_at(0, 3), Some("C"));
    assert_eq!(composed.screen().cell(0, 3).expect("child").style().id(), child.id() | (13 << 17));
    assert_eq!(composed.screen().text_at(0, 5), Some("f"));
    assert_eq!(composed.screen().cell(0, 5).expect("base").style(), base);
}

#[test]
fn transparent_surface_preserves_uncovered_underlay() {
    let marker = 1_u64 << 63;
    let base = TextStyle::new(marker | 1 | (2 << 8) | (5 << 17));
    let child = TextStyle::new(marker | (8 << 8));
    let composed = compose(
        4,
        1,
        &[
            PaintSurface::new(frame("base", 4, base.id(), None), VisualLayer::Content, 0),
            PaintSurface::new(frame("OK", 2, child.id(), None), VisualLayer::Popover, 0)
                .with_origin(1, 0),
        ],
    )
    .expect("transparent surface");

    assert_eq!(composed.screen().text_at(0, 0), Some("b"));
    assert_eq!(composed.screen().cell(0, 0).expect("base").style(), base);
    assert_eq!(composed.screen().text_at(0, 1), Some("O"));
    assert_eq!(composed.screen().cell(0, 1).expect("child").style().id(), child.id() | (5 << 17));
    assert_eq!(composed.screen().text_at(0, 3), Some("e"));
    assert_eq!(composed.screen().cell(0, 3).expect("base").style(), base);
}

#[test]
fn maximum_overlapping_background_placements_fail_before_cell_writes() {
    let background = TextStyle::new((1_u64 << 63) | (5 << 17));
    let empty = frame("", 1, 0, None);
    let surfaces = (0..MAX_LAYOUT_NODES)
        .map(|order| {
            PaintSurface::new(
                empty.clone(),
                VisualLayer::Content,
                u64::try_from(order).expect("paint order"),
            )
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 1, height: 1 }, background)
        })
        .collect::<Vec<_>>();

    let error = compose(1, 1, &surfaces).expect_err("background overdraw must be bounded");

    assert_eq!(
        error,
        CompositorError::BackgroundCellLimitExceeded {
            actual: MAX_COMPOSITE_BACKGROUND_OVERDRAW + 1,
            maximum: MAX_COMPOSITE_BACKGROUND_OVERDRAW,
        }
    );
}
