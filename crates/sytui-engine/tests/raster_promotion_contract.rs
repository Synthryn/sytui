#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    NativeTextPolicy, NativeTextSource, PaintNode, PaintRect, PaintResourceRef, PaintTextRange,
    RasterPromotionReason, TextSelection,
};

fn text_resource(id: u64) -> PaintResourceRef {
    PaintResourceRef::native_text(id, 1).expect("text resource")
}

fn bounds() -> PaintRect {
    PaintRect::new(0, 0, 8, 4)
}

#[test]
fn public_promotion_command_route_copies_source_without_duplicate_terminal_text() {
    let source = NativeTextSource::from_parts(
        "x",
        "a界😀",
        "copy text",
        "a界😀",
        [PaintTextRange::new(0, 1, 1, 4).expect("source range")],
    )
    .expect("source");
    let paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::native_text_with_source(text_resource(1), bounds(), source)],
    )])
    .expect("paint");

    let plan = paint.plan_raster_promotions().expect("promotion plan");
    assert_eq!(plan.promotions().len(), 1);
    assert_eq!(plan.promotions()[0].reasons().reasons(), &[RasterPromotionReason::Opacity]);
    let source_order = plan.promoted_texts().next().expect("promoted text").source_order();
    let selection = TextSelection::new(1, 4).expect("semantic selection");
    assert_eq!(plan.copy_selection(&[(source_order, selection)]).expect("semantic copy"), "界");
    assert_eq!(plan.search("😀").expect("semantic search").len(), 1);
    assert_eq!(
        paint.ordered().filter(|node| matches!(node, PaintNode::NativeTextAnchor(_))).count(),
        1,
        "promotion planning must not add hidden duplicate text"
    );
}

#[test]
fn native_required_source_stays_on_the_native_fallback_route() {
    let required = PaintNode::native_text_with_source(
        text_resource(2),
        bounds(),
        NativeTextSource::new("required").expect("source"),
    )
    .with_native_text_policy(NativeTextPolicy::Required);
    let paint = sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![required],
    )])
    .expect("paint");
    let plan = paint.plan_raster_promotions().expect("promotion plan");
    let fallback = &plan.fallbacks()[0];
    let selection = TextSelection::new(0, "required".len()).expect("selection");

    assert_eq!(fallback.reason().code(), "native_required");
    assert_eq!(
        plan.copy_selection(&[(fallback.source_order(), selection)]).expect("semantic copy"),
        "required"
    );
}
