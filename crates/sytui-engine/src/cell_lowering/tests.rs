use super::*;
use crate::style_ir::{
    CellGradientFallback, CellOpacityFallback, CellShadowFallback, OpacityIntent, StyleBorder,
    StyleIR, StyleLayout, StylePaint,
};
use crate::{
    CompositeClip, NativeTextPolicy, NativeTextSource, PaintColor, PaintIR, PaintNode,
    PaintNodeKind, PaintPoint, PaintRect, PaintResourceRef, PaintTransform,
    RasterPromotionMetadata, RasterPromotionReason, StackingMetadata,
};
use crate::{
    CursorShape, LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow, PaintClip, PaintClipChain,
    PaintClipChainBuilder, TextCursor, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    compose, default_unicode_profile,
};
use std::collections::BTreeMap;
use sytui_protocol::{StyleGradientStop, StyleGradientValue, StyleShadowValue};

fn rect() -> PaintRect {
    PaintRect::new(0, 0, 4, 2)
}

fn native_resource(value: u64) -> PaintResourceRef {
    PaintResourceRef::native_text(value, 1).expect("native resource")
}

fn cell_resource(value: u64) -> PaintResourceRef {
    PaintResourceRef::cell_surface(value, 1).expect("cell resource")
}

fn image_resource(value: u64) -> PaintResourceRef {
    PaintResourceRef::image(value, 1).expect("image resource")
}

fn valid_style() -> StyleIR {
    let layout = StyleLayout::try_new(
        LayoutAxis::Row,
        LayoutLength::Fixed(4),
        LayoutLength::Fixed(2),
        1,
        LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
    )
    .expect("layout");
    let border = StyleBorder::try_new(
        LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
        PaintColor::rgb(5, 6, 7),
    )
    .expect("border");
    let gradient = StyleGradientValue::new(vec![
        StyleGradientStop::new(0, PaintColor::rgb(8, 9, 10).into()).expect("stop"),
        StyleGradientStop::new(10_000, PaintColor::rgb(11, 12, 13).into()).expect("stop"),
    ])
    .expect("gradient");
    let shadow = StyleShadowValue::new(1, 1, 0, 0, PaintColor::rgba(20, 21, 22, 128).into())
        .expect("shadow");
    let paint = StylePaint::try_new(
        PaintColor::rgb(1, 2, 3),
        PaintColor::rgb(4, 5, 6),
        border,
        1,
        Some(gradient),
        Some(shadow),
        OpacityIntent::group(128),
    )
    .expect("paint");
    StyleIR::try_new(
        layout,
        paint,
        LayoutOverflow::Clip,
        StackingMetadata::isolated(2, 3),
        NativeTextPolicy::Preferred,
    )
    .expect("style")
}

#[test]
fn style_lowering_retains_every_cell_fallback_field() {
    let style = valid_style();
    let fallback = lower_style(&style).expect("style lowers");
    assert_eq!(fallback.layout(), style.layout());
    assert_eq!(fallback.overflow(), LayoutOverflow::Clip);
    assert_eq!(fallback.stacking(), StackingMetadata::isolated(2, 3));
    assert_eq!(fallback.text(), NativeTextPolicy::Preferred);
    assert_eq!(fallback.paint().background(), PaintColor::rgb(4, 5, 6));
    assert_eq!(fallback.paint().gradient(), CellGradientFallback::Solid(PaintColor::rgb(4, 5, 6)));
    assert_eq!(
        fallback.paint().shadow(),
        CellShadowFallback::Hard {
            offset: PaintPoint::new(1, 1),
            color: PaintColor::rgba(20, 21, 22, 128),
        }
    );
    assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Preblend(128));
}

#[test]
fn style_shadow_omission_does_not_conflate_with_no_shadow() {
    let no_shadow = StyleIR::try_new(
        StyleLayout::default(),
        StylePaint::default(),
        LayoutOverflow::Visible,
        StackingMetadata::default(),
        NativeTextPolicy::Preferred,
    )
    .expect("style");
    let shadow =
        StyleShadowValue::new(0, 0, 1, 0, PaintColor::rgb(1, 2, 3).into()).expect("shadow");
    let paint = StylePaint::try_new(
        PaintColor::default(),
        PaintColor::default(),
        StyleBorder::none(),
        0,
        None,
        Some(shadow),
        OpacityIntent::Opaque,
    )
    .expect("paint");
    let blurred = StyleIR::try_new(
        StyleLayout::default(),
        paint,
        LayoutOverflow::Visible,
        StackingMetadata::default(),
        NativeTextPolicy::Preferred,
    )
    .expect("style");
    let no_shadow_result = lower(Some(&no_shadow), &PaintIR::default()).expect("lower");
    let blurred_result = lower(Some(&blurred), &PaintIR::default()).expect("lower");
    assert!(no_shadow_result.style_omissions().is_empty());
    assert_eq!(blurred_result.style_omissions(), &[CellOmissionReason::BlurredShadow]);
    assert_eq!(
        no_shadow_result.style().expect("fallback").paint().shadow(),
        CellShadowFallback::None
    );
    assert_eq!(
        blurred_result.style().expect("fallback").paint().shadow(),
        CellShadowFallback::None
    );
}

#[test]
fn every_paint_node_is_fallback_or_bounded_omission() {
    let native = PaintNode::native_text_anchor(native_resource(1), rect());
    let cell = PaintNode::cell_surface(cell_resource(2), rect());
    let solid = PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3));
    let rounded = PaintNode::rounded_rect(rect(), 1, PaintColor::rgb(4, 5, 6));
    let gradient = PaintNode::gradient(
        rect(),
        PaintPoint::new(0, 0),
        PaintPoint::new(4, 0),
        vec![
            crate::GradientStop::new(0, PaintColor::rgb(7, 8, 9)),
            crate::GradientStop::new(10_000, PaintColor::rgb(10, 11, 12)),
        ],
    );
    let hard_shadow =
        PaintNode::shadow(rect(), PaintPoint::new(1, 0), 0, 0, PaintColor::rgb(13, 14, 15));
    let blurred_shadow =
        PaintNode::shadow(rect(), PaintPoint::new(0, 1), 1, 0, PaintColor::rgb(16, 17, 18));
    let image = PaintNode::image(image_resource(3), rect());
    let clipped = PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]);
    let transformed = PaintNode::transform(
        rect(),
        PaintTransform::translation(1, 0),
        vec![PaintNode::rect(rect(), PaintColor::default())],
    );
    let opaque = PaintNode::opacity_group(rect(), u8::MAX, vec![solid.clone()]);
    let list = PaintIR::from_nodes(vec![
        native,
        cell,
        solid,
        rounded,
        gradient,
        hard_shadow,
        blurred_shadow,
        image,
        clipped,
        transformed,
        opaque,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    assert_eq!(lowered.nodes().len(), list.node_count());
    assert_eq!(lowered.ordered_nodes().count(), 11);
    assert_eq!(lowered.omissions().len(), 4);
    assert_eq!(
        lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
        vec![
            CellOmissionReason::BlurredShadow,
            CellOmissionReason::Image,
            CellOmissionReason::Transform,
            CellOmissionReason::Transform
        ]
    );
}

#[test]
fn promoted_text_falls_back_to_native_with_semantic_source() {
    let source = NativeTextSource::new("界面").expect("source");
    let text = PaintNode::NativeTextAnchor(
        crate::NativeTextAnchor::new(native_resource(4), rect())
            .with_baseline(1)
            .with_source(source.clone())
            .with_policy(NativeTextPolicy::Allowed)
            .with_promotion_reason(RasterPromotionReason::Transform),
    );
    let list = PaintIR::from_nodes(vec![text]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let CellLoweredOperation::NativeText { text, .. } = lowered.nodes()[0].operation() else {
        panic!("promoted text must remain a native cell fallback")
    };
    assert_eq!(text.baseline(), 1);
    assert_eq!(text.policy(), NativeTextPolicy::Allowed);
    assert_eq!(text.source(), Some(&source));
    assert_eq!(
        text.promotion()
            .map(RasterPromotionMetadata::reason_codes)
            .into_iter()
            .flatten()
            .collect::<Vec<_>>(),
        vec!["transform"]
    );
}

#[test]
fn required_native_text_protects_overlapping_graphics_above_its_span() {
    let below = PaintNode::rect(PaintRect::new(0, 0, 4, 2), PaintColor::rgb(1, 2, 3))
        .with_stacking(StackingMetadata::new(-1, 0, false));
    let required = PaintNode::native_text_anchor(native_resource(20), rect())
        .with_native_text_policy(NativeTextPolicy::Required)
        .with_stacking(StackingMetadata::new(0, 0, false));
    let above = PaintNode::rect(PaintRect::new(1, 0, 2, 2), PaintColor::rgb(4, 5, 6))
        .with_stacking(StackingMetadata::new(1, 0, false));
    let list = PaintIR::from_nodes(vec![below, required, above]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");

    let required_node = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("required text node");
    let CellLoweredOperation::NativeText { text, .. } = required_node.operation() else {
        panic!("required text must remain native in cell fallback")
    };
    assert_eq!(text.policy(), NativeTextPolicy::Required);

    let above_node = lowered
        .nodes()
        .iter()
        .find(|node| node.bounds() == PaintRect::new(1, 0, 2, 2))
        .expect("overlapping graphic node");
    assert_eq!(
        above_node.operation(),
        &CellLoweredOperation::Omitted { reason: CellOmissionReason::ProtectedNativeText }
    );
    assert!(
        lowered
            .omissions()
            .iter()
            .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
    );

    let below_node = lowered
        .nodes()
        .iter()
        .find(|node| {
            node.kind() == PaintNodeKind::Rect && node.bounds() == PaintRect::new(0, 0, 4, 2)
        })
        .expect("underlay graphic node");
    assert!(matches!(below_node.operation(), CellLoweredOperation::Solid { .. }));

    let frame = TextRunBuffer::new(
        &[TextRun::new("R", TextStyle::new(30)).expect("required text run")],
        default_unicode_profile(),
    )
    .expect("required text buffer")
    .layout(4, TextLayoutOptions::default())
    .expect("required text frame");
    let mut frames = BTreeMap::new();
    frames.insert(native_resource(20), frame);
    let surfaces = lowered.native_surfaces(&frames).expect("required text surface");
    let composed = compose(4, 2, &surfaces).expect("required text composition");
    assert_eq!(composed.screen().text_at(0, 0), Some("R"));

    let styled_text = PaintNode::native_text_anchor(native_resource(22), rect());
    let styled_graphic = PaintNode::rect(rect(), PaintColor::rgb(10, 11, 12))
        .with_stacking(StackingMetadata::new(1, 0, false));
    let styled_list = PaintIR::from_nodes(vec![styled_text, styled_graphic]).expect("paint list");
    let required_style = StyleIR::try_new(
        StyleLayout::default(),
        StylePaint::default(),
        LayoutOverflow::Visible,
        StackingMetadata::default(),
        NativeTextPolicy::Required,
    )
    .expect("required style");
    let styled_lowered = lower(Some(&required_style), &styled_list).expect("styled lowering");
    let styled_text = styled_lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("styled text node");
    let CellLoweredOperation::NativeText { text, .. } = styled_text.operation() else {
        panic!("styled required text must remain native")
    };
    assert_eq!(text.policy(), NativeTextPolicy::Required);
    assert!(
        styled_lowered
            .omissions()
            .iter()
            .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
    );
}

#[test]
fn ordinary_native_text_stays_native_when_graphics_fallback_is_misaligned() {
    let text = PaintNode::native_text_anchor(native_resource(21), rect())
        .with_native_text_policy(NativeTextPolicy::Preferred)
        .with_stacking(StackingMetadata::new(0, 0, false));
    let graphic = PaintNode::rect(rect(), PaintColor::rgb(7, 8, 9))
        .with_stacking(StackingMetadata::new(1, 0, false));
    let list = PaintIR::from_nodes(vec![text, graphic]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("ordinary text node");
    assert!(matches!(text.operation(), CellLoweredOperation::NativeText { .. }));
    assert!(
        !lowered
            .omissions()
            .iter()
            .any(|omission| { omission.reason() == CellOmissionReason::ProtectedNativeText })
    );
}

#[test]
fn disjoint_graphics_do_not_promote_native_text_for_interleaving() {
    let list = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(30), PaintRect::new(0, 0, 1, 1)),
        PaintNode::native_text_anchor(native_resource(31), PaintRect::new(1, 0, 1, 1)),
        PaintNode::image(image_resource(32), PaintRect::new(2, 0, 1, 1)),
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("disjoint graphics must not omit native text")
    };
    assert!(text.promotion().is_none());
}

#[test]
fn translated_graphics_use_world_footprints_for_interleaving() {
    let text_bounds = PaintRect::new(1, 0, 1, 1);
    let translated_in = PaintNode::transform(
        PaintRect::new(0, 0, 1, 1),
        PaintTransform::translation(1, 0),
        vec![PaintNode::image(image_resource(33), PaintRect::new(0, 0, 1, 1))],
    );
    let translated_after = PaintNode::transform(
        PaintRect::new(0, 0, 1, 1),
        PaintTransform::translation(1, 0),
        vec![PaintNode::image(image_resource(34), PaintRect::new(0, 0, 1, 1))],
    );
    let list = PaintIR::from_nodes(vec![
        translated_in,
        PaintNode::native_text_anchor(native_resource(35), text_bounds),
        translated_after,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("translated overlapping graphics must not omit native text")
    };
    assert!(text.promotion().is_some_and(|promotion| {
        promotion.contains(RasterPromotionReason::InterleavedStacking)
    }));
}

#[test]
fn translated_away_graphics_do_not_promote_native_text() {
    let text_bounds = PaintRect::new(1, 0, 1, 1);
    let before = PaintNode::transform(
        PaintRect::new(0, 0, 1, 1),
        PaintTransform::translation(-3, 0),
        vec![PaintNode::image(image_resource(36), PaintRect::new(0, 0, 1, 1))],
    );
    let after = PaintNode::transform(
        PaintRect::new(0, 0, 1, 1),
        PaintTransform::translation(3, 0),
        vec![PaintNode::image(image_resource(37), PaintRect::new(0, 0, 1, 1))],
    );
    let list = PaintIR::from_nodes(vec![
        before,
        PaintNode::native_text_anchor(native_resource(38), text_bounds),
        after,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("translated-away graphics must not omit native text")
    };
    assert!(text.promotion().is_none());
}

#[test]
fn fully_clipped_graphics_do_not_promote_native_text() {
    let clip = PaintRect::new(8, 0, 1, 1);
    let before = PaintNode::clip(
        clip,
        vec![PaintNode::image(image_resource(39), PaintRect::new(0, 0, 1, 1))],
    );
    let after = PaintNode::clip(
        clip,
        vec![PaintNode::image(image_resource(40), PaintRect::new(0, 0, 1, 1))],
    );
    let list = PaintIR::from_nodes(vec![
        before,
        PaintNode::native_text_anchor(native_resource(41), PaintRect::new(0, 0, 1, 1)),
        after,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("fully clipped graphics must not omit native text")
    };
    assert!(text.promotion().is_none());
}

#[test]
fn masked_or_rotated_graphics_promote_when_disjointness_is_unproven() {
    let mut clips = PaintClipChainBuilder::new();
    clips.push(PaintClip::rounded_rect(PaintRect::new(0, 0, 2, 2), 1)).expect("rounded clip");
    let chain = clips.finish().expect("clip chain");
    let rounded_before = PaintNode::clip_chain(
        chain,
        vec![PaintNode::image(image_resource(42), PaintRect::new(0, 0, 2, 2))],
    );
    let rotated_after = PaintNode::transform(
        PaintRect::new(0, 0, 1, 1),
        PaintTransform::new(0, 1, -1, 0, 2, 0),
        vec![PaintNode::image(image_resource(43), PaintRect::new(0, 0, 1, 1))],
    );
    let list = PaintIR::from_nodes(vec![
        rounded_before,
        PaintNode::native_text_anchor(native_resource(44), PaintRect::new(1, 0, 1, 1)),
        rotated_after,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("masked graphics must not omit native text")
    };
    assert!(text.promotion().is_some_and(|promotion| {
        promotion.contains(RasterPromotionReason::InterleavedStacking)
    }));
}

#[test]
fn shadow_effective_bounds_drive_interleaving_promotion() {
    let before = PaintNode::shadow(
        PaintRect::new(0, 0, 1, 1),
        PaintPoint::new(1, 0),
        0,
        0,
        PaintColor::rgb(1, 2, 3),
    );
    let after = PaintNode::shadow(
        PaintRect::new(0, 0, 1, 1),
        PaintPoint::new(1, 0),
        0,
        0,
        PaintColor::rgb(4, 5, 6),
    );
    let list = PaintIR::from_nodes(vec![
        before,
        PaintNode::native_text_anchor(native_resource(45), PaintRect::new(1, 0, 1, 1)),
        after,
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("overlapping shadow graphics must not omit native text")
    };
    assert!(text.promotion().is_some_and(|promotion| {
        promotion.contains(RasterPromotionReason::InterleavedStacking)
    }));
}

#[test]
fn nested_graphical_siblings_mark_text_interleaving_without_reordering_cells() {
    let text = PaintNode::native_text_anchor(native_resource(8), rect());
    let list = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(9), rect()),
        PaintNode::clip(rect(), vec![text]),
        PaintNode::image(image_resource(10), rect()),
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("text must remain a native fallback")
    };
    assert!(text.promotion().is_some_and(|promotion| {
        promotion.contains(RasterPromotionReason::InterleavedStacking)
    }));
}

#[test]
fn non_native_contexts_omit_cell_surfaces_with_stable_reasons() {
    let cell = PaintNode::cell_surface(cell_resource(11), rect());
    let transformed =
        PaintNode::transform(rect(), PaintTransform::translation(1, 0), vec![cell.clone()]);
    let opacity = PaintNode::opacity_group(rect(), 128, vec![cell]);
    let list = PaintIR::from_nodes(vec![transformed, opacity]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    assert_eq!(
        lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
        vec![
            CellOmissionReason::Transform,
            CellOmissionReason::Transform,
            CellOmissionReason::Opacity,
            CellOmissionReason::Opacity
        ]
    );
}

#[test]
fn empty_visual_clip_keeps_promoted_text_metadata_but_materializes_no_surface() {
    let mut builder = PaintClipChainBuilder::new();
    builder.push(PaintClip::rect(PaintRect::new(0, 0, 1, 1))).expect("first clip");
    builder.push(PaintClip::rect(PaintRect::new(3, 0, 1, 1))).expect("second clip");
    let chain = builder.finish().expect("clip chain");
    let source = NativeTextSource::new("semantic").expect("source");
    let resource = native_resource(12);
    let text = PaintNode::NativeTextAnchor(
        crate::NativeTextAnchor::new(resource, PaintRect::new(0, 0, 1, 1))
            .with_baseline(1)
            .with_source(source.clone())
            .with_policy(NativeTextPolicy::Allowed)
            .with_promotion_reason(RasterPromotionReason::Opacity),
    );
    let list =
        PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    assert!(!text.visible());
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("empty clip must retain the native text fallback")
    };
    assert_eq!(text.baseline(), 1);
    assert_eq!(text.source(), Some(&source));
    assert!(
        text.promotion()
            .is_some_and(|promotion| promotion.contains(RasterPromotionReason::Opacity))
    );
    let frames = BTreeMap::new();
    assert!(lowered.native_surfaces(&frames).expect("no visual surface").is_empty());
}

#[test]
fn non_axis_aligned_clip_omits_native_text_in_cell_lowering() {
    for transform in [PaintTransform::new(1, 1, 0, 1, 0, 0), PaintTransform::new(0, 1, -1, 0, 0, 0)]
    {
        let chain = PaintClipChain::from_clip(PaintClip::rect(rect()).with_transform(transform))
            .expect("clip chain");
        let text = PaintNode::native_text_anchor(native_resource(21), rect());
        let list = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])])
            .expect("paint list");
        let lowered = lower_paint(&list).expect("paint lowers");
        let text = lowered
            .nodes()
            .iter()
            .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
            .expect("text node");
        assert!(text.is_omitted());
        assert_eq!(
            text.operation(),
            &CellLoweredOperation::Omitted { reason: CellOmissionReason::Transform }
        );
    }
}

#[test]
fn rounded_clip_propagates_conservative_bounds_and_clipping_reason() {
    let mut builder = PaintClipChainBuilder::new();
    builder.push(PaintClip::rounded_rect(rect(), 1)).expect("clip entry");
    let chain = builder.finish().expect("clip chain");
    let text = PaintNode::native_text_anchor(native_resource(5), rect());
    let list =
        PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    assert_eq!(text.clip(), Some(CompositeClip::new(0, 0, 4, 2)));
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("text must remain a native fallback")
    };
    assert!(
        text.promotion()
            .is_some_and(|promotion| promotion.contains(RasterPromotionReason::Clipping))
    );
}

#[test]
fn rounded_clip_uses_exact_atomic_cell_admission_for_required_text() {
    let bounds = PaintRect::new(0, 0, 8, 8);
    let chain =
        PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 2)).expect("rounded clip");
    let source = NativeTextSource::new("界").expect("semantic source");
    let resource = native_resource(31);
    let text = PaintNode::NativeTextAnchor(
        crate::NativeTextAnchor::new(resource, bounds)
            .with_policy(NativeTextPolicy::Required)
            .with_source(source.clone()),
    );
    let list =
        PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    assert!(text.visible());
    assert!(text.mask().is_some_and(|mask| !mask.is_empty()));
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("required text remains native when exact mask is available")
    };
    assert_eq!(text.source(), Some(&source));
    assert!(text.promotion().is_none());

    let frame = TextRunBuffer::new(
        &[TextRun::new("\n界", TextStyle::new(1)).expect("run")],
        default_unicode_profile(),
    )
    .expect("buffer")
    .layout(4, TextLayoutOptions::default())
    .expect("frame");
    let mut frames = BTreeMap::new();
    frames.insert(resource, frame);
    let surfaces = lowered.native_surfaces(&frames).expect("exact surface");
    let composed = compose(4, 4, &surfaces).expect("exact composition");
    assert_eq!(composed.screen().text_at(1, 0), Some("界"));
    assert_eq!(composed.screen().text_at(1, 1), Some("界"));
    assert!(composed.screen().text_at(0, 0).is_none());
}

#[test]
fn rounded_clip_does_not_promote_text_that_is_interior_only() {
    let bounds = PaintRect::new(0, 0, 8, 8);
    let chain =
        PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, 2)).expect("rounded clip");
    let resource = native_resource(32);
    let text = PaintNode::native_text_anchor(resource, PaintRect::new(2, 2, 1, 1));
    let list =
        PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text])]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let text = lowered
        .nodes()
        .iter()
        .find(|node| node.kind() == PaintNodeKind::NativeTextAnchor)
        .expect("text node");
    assert!(text.visible());
    assert!(text.mask().is_none());
    let CellLoweredOperation::NativeText { text, .. } = text.operation() else {
        panic!("interior text remains native")
    };
    assert!(text.promotion().is_none());
}

#[test]
fn native_surfaces_use_existing_compositor_without_rewriting_the_frame() {
    let resource = native_resource(6);
    let list = PaintIR::from_nodes(vec![PaintNode::native_text_anchor(
        resource,
        PaintRect::new(0, 0, 1, 1),
    )])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let run = TextRun::new("X", TextStyle::new(9)).expect("run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let mut frames = BTreeMap::new();
    frames.insert(resource, frame);
    let surfaces = lowered.native_surfaces(&frames).expect("native surface");
    let composed = compose(1, 1, &surfaces).expect("compose");
    assert_eq!(composed.screen().text_at(0, 0), Some("X"));
    assert_eq!(composed.screen().cell(0, 0).expect("cell").style().id(), 9);
}

#[test]
fn native_surfaces_clip_oversized_frames_and_cursors_to_node_bounds() {
    let resource = native_resource(13);
    let list = PaintIR::from_nodes(vec![PaintNode::native_text_anchor(
        resource,
        PaintRect::new(0, 0, 1, 1),
    )])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let run = TextRun::new("XYZ", TextStyle::new(10)).expect("run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("buffer")
        .layout(
            4,
            TextLayoutOptions {
                cursor: Some(TextCursor::new(2, CursorShape::Bar, true)),
                ..TextLayoutOptions::default()
            },
        )
        .expect("frame");
    let mut frames = BTreeMap::new();
    frames.insert(resource, frame);
    let surfaces = lowered.native_surfaces(&frames).expect("surface");
    let composed = compose(4, 1, &surfaces).expect("compose");
    assert_eq!(composed.screen().text_at(0, 0), Some("X"));
    assert_eq!(composed.screen().text_at(0, 1), None);
    assert_eq!(composed.screen().text_at(0, 2), None);
    assert_eq!(composed.cursor(), None);
}

#[test]
fn resolved_paint_order_wins_over_leaf_z_index_in_surface_materialization() {
    let child_resource = native_resource(14);
    let sibling_resource = native_resource(15);
    let child = PaintNode::native_text_anchor(child_resource, PaintRect::new(0, 0, 1, 1))
        .with_stacking(StackingMetadata::new(-10, 0, false));
    let grouped = PaintNode::clip(PaintRect::new(0, 0, 1, 1), vec![child])
        .with_stacking(StackingMetadata::isolated(10, 0));
    let sibling = PaintNode::native_text_anchor(sibling_resource, PaintRect::new(0, 0, 1, 1))
        .with_stacking(StackingMetadata::new(0, 1, false));
    let list = PaintIR::from_nodes(vec![grouped, sibling]).expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");
    let child_run = TextRun::new("C", TextStyle::new(14)).expect("run");
    let sibling_run = TextRun::new("S", TextStyle::new(15)).expect("run");
    let child_frame = TextRunBuffer::new(&[child_run], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let sibling_frame = TextRunBuffer::new(&[sibling_run], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let mut frames = BTreeMap::new();
    frames.insert(child_resource, child_frame);
    frames.insert(sibling_resource, sibling_frame);
    let surfaces = lowered.native_surfaces(&frames).expect("surfaces");
    let composed = compose(1, 1, &surfaces).expect("compose");
    assert_eq!(composed.screen().text_at(0, 0), Some("C"));
}

#[test]
fn lowering_retains_independent_stacking_and_operation_contracts() {
    let list = PaintIR::from_nodes(vec![
        PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3))
            .with_stacking(StackingMetadata::new(2, 8, false)),
        PaintNode::image(image_resource(7), rect())
            .with_stacking(StackingMetadata::new(1, 3, false)),
        PaintNode::rect(rect(), PaintColor::rgb(4, 5, 6))
            .with_stacking(StackingMetadata::new(2, 1, false)),
    ])
    .expect("paint list");
    let lowered = lower_paint(&list).expect("paint lowers");

    assert_eq!(
        lowered.ordered_nodes().map(CellLoweredNode::source_order).collect::<Vec<_>>(),
        vec![1, 2, 0]
    );
    assert_eq!(
        lowered.nodes().iter().map(CellLoweredNode::operation).collect::<Vec<_>>(),
        vec![
            &CellLoweredOperation::Solid {
                color: PaintColor::rgb(1, 2, 3),
                opacity: CellOpacityFallback::Opaque,
                radius: None,
            },
            &CellLoweredOperation::Omitted { reason: CellOmissionReason::Image },
            &CellLoweredOperation::Solid {
                color: PaintColor::rgb(4, 5, 6),
                opacity: CellOpacityFallback::Opaque,
                radius: None,
            },
        ]
    );
}

fn custom_paint_list(
    fallback: crate::CustomPaintFallback,
    geometry: crate::CustomPaintGeometry,
) -> PaintIR {
    let registration = crate::CustomPaintRegistration::new(
        "charts.sparkline",
        crate::CURRENT_CUSTOM_PAINT_REVISION,
        crate::CustomPaintPayloadKind::Solid,
        fallback,
    )
    .expect("registration");
    let mut registry = crate::CustomPaintRegistry::new();
    registry.register(registration).expect("registered");
    let semantics =
        crate::CustomPaintSemantics::with_role(crate::CustomPaintSemanticRole::Graphic, "spark")
            .expect("semantics");
    let node = registry
        .instantiate(
            "charts.sparkline",
            crate::CURRENT_CUSTOM_PAINT_REVISION,
            crate::CustomPaintPayload::Solid { color: PaintColor::rgb(4, 5, 6) },
            geometry,
            semantics,
        )
        .expect("custom node");
    PaintIR::from_nodes(vec![PaintNode::custom(node)]).expect("paint list")
}

#[test]
fn custom_paint_lowers_to_its_cell_fallback_or_an_explicit_omission() {
    let fallback = crate::CustomPaintFallback::cell(crate::CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    ));
    let clipped = crate::CustomPaintGeometry::new(
        PaintRect::new(0, 0, 8, 4),
        Some(PaintRect::new(2, 1, 4, 2)),
        PaintRect::new(0, 0, 8, 4),
    );
    let lowered = lower_paint(&custom_paint_list(fallback, clipped)).expect("paint lowers");
    let node = &lowered.nodes()[0];
    assert!(matches!(node.operation(), CellLoweredOperation::CustomFallback { .. }));
    assert_eq!(node.clip(), Some(crate::CompositeClip::new(2, 1, 4, 2)));

    // A capability-only node is never silently dropped.
    let unsupported =
        crate::CustomPaintFallback::unsupported(crate::CustomPaintCapability::KittyGraphics);
    let whole = crate::CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4));
    let lowered = lower_paint(&custom_paint_list(unsupported, whole)).expect("paint lowers");
    assert_eq!(
        lowered.omissions().iter().map(|omission| omission.reason()).collect::<Vec<_>>(),
        vec![CellOmissionReason::CustomPaint]
    );
}
