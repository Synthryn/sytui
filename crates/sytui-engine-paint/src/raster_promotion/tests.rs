use super::*;
use crate::{
    NativeTextPolicy, NativeTextSource, PaintContextId, PaintIR, PaintNode, PaintRect,
    PaintResourceRef, PaintStackingContextKind, PaintTransform, RasterPromotionReason,
    TextSelection,
};

fn text_resource(id: u64) -> PaintResourceRef {
    PaintResourceRef::native_text(id, 1).expect("resource")
}

fn image_resource(id: u64) -> PaintResourceRef {
    PaintResourceRef::image(id, 1).expect("resource")
}

fn bounds() -> PaintRect {
    PaintRect::new(0, 0, 8, 4)
}

fn text(id: u64, bounds: PaintRect) -> PaintNode {
    PaintNode::native_text_with_source(
        text_resource(id),
        bounds,
        NativeTextSource::new("semantic").expect("source"),
    )
}

#[test]
fn common_text_and_panels_stay_native() {
    let paint = PaintIR::from_nodes(vec![
        PaintNode::rect(bounds(), crate::PaintColor::rgb(1, 2, 3)),
        text(1, bounds()),
    ])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert!(plan.is_empty());
    assert!(plan.is_representable());
}

#[test]
fn opacity_selects_the_opacity_context_and_retains_source() {
    let paint =
        PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![text(2, bounds())])])
            .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.kind(), PaintStackingContextKind::Opacity);
    assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Opacity]);
    assert_eq!(promotion.texts()[0].semantic_text(), "semantic");
    assert_eq!(promotion.bounds(), bounds());
    assert_eq!(promotion.source_orders(), &[1]);
}

#[test]
fn promoted_text_copy_and_search_use_retained_unicode_source_metadata() {
    let source = NativeTextSource::from_parts(
        "x",
        "界😀",
        "界 copy",
        "界 search",
        [crate::PaintTextRange::new(0, 1, 0, "界".len()).expect("range")],
    )
    .expect("source");
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::native_text_with_source(text_resource(36), bounds(), source)],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promoted = plan.promoted_texts().next().expect("promoted text");

    assert_eq!(promoted.source_text(), "界😀");
    assert_eq!(promoted.copy_text(), "界 copy");
    assert_eq!(promoted.search_text(), "界 search");
    assert_eq!(promoted.source_ranges(), &[crate::PaintTextRange::new(0, 1, 0, 3).expect("range")]);
    assert_eq!(promoted.source_utf16_range(0), Some((0, 1)));
    assert!(!promoted.supports_native_selection());
    assert!(promoted.requires_explicit_copy());
    assert_eq!(plan.copy_text_for(promoted.source_order()), Some("界 copy"));
    assert_eq!(plan.search_text_for(promoted.source_order()), Some("界 search"));
}

#[test]
fn native_and_promoted_copy_routes_keep_source_order_without_duplicate_text() {
    let native = PaintNode::native_text_with_source(
        text_resource(37),
        bounds(),
        NativeTextSource::from_parts(
            "native display",
            "native semantic",
            "native copy",
            "native search",
            std::iter::empty(),
        )
        .expect("native source"),
    );
    let promoted = PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::native_text_with_source(
            text_resource(38),
            bounds(),
            NativeTextSource::from_parts(
                "raster display",
                "raster semantic",
                "raster copy",
                "raster search",
                std::iter::empty(),
            )
            .expect("promoted source"),
        )],
    );
    let paint = PaintIR::from_nodes(vec![native, promoted]).expect("paint");

    let sources = paint
        .native_text_sources()
        .map(|(source_order, source)| (source_order, source.copy(), source.search()))
        .collect::<Vec<_>>();
    assert_eq!(sources, [(0, "native copy", "native search"), (2, "raster copy", "raster search")]);

    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.copy_texts().collect::<Vec<_>>(), ["raster copy"]);
    assert_eq!(plan.search_texts().collect::<Vec<_>>(), ["raster search"]);
    assert_eq!(paint.copy_text_for(0), Some("native copy"));
    assert_eq!(paint.copy_text_for(2), Some("raster copy"));
    assert_eq!(paint.search_text_for(0), Some("native search"));
    assert_eq!(paint.search_text_for(2), Some("raster search"));
}

#[test]
fn partial_clip_and_multiple_anchors_retain_all_copy_sources() {
    let first = PaintNode::native_text_with_source(
        text_resource(39),
        bounds(),
        NativeTextSource::new("first").expect("source"),
    );
    let second = PaintNode::native_text_with_source(
        text_resource(40),
        PaintRect::new(4, 0, 4, 4),
        NativeTextSource::new("second").expect("source"),
    );
    let paint = PaintIR::from_nodes(vec![PaintNode::clip(
        PaintRect::new(2, 0, 4, 4),
        vec![PaintNode::opacity_group(bounds(), 128, vec![first, second])],
    )])
    .expect("paint");

    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.bounds(), PaintRect::new(2, 0, 4, 4));
    assert_eq!(promotion.copy_texts().collect::<Vec<_>>(), ["first", "second"]);
    assert_eq!(promotion.search_texts().collect::<Vec<_>>(), ["first", "second"]);
    assert_eq!(
        promotion.texts().iter().map(RasterPromotionText::source_order).collect::<Vec<_>>(),
        [2, 3]
    );
}

#[test]
fn selection_resolves_source_utf8_utf16_and_display_ranges() {
    let source = NativeTextSource::from_parts(
        "x",
        "a界😀",
        "copy",
        "search",
        [crate::PaintTextRange::new(0, 1, 1, 4).expect("range")],
    )
    .expect("source");
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::native_text_with_source(text_resource(41), bounds(), source)],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let selection = TextSelection::new(1, 4).expect("selection");
    let resolved = plan
        .promoted_texts()
        .next()
        .expect("promoted text")
        .resolve_selection(selection)
        .expect("resolved selection");

    assert_eq!(resolved.source_range(), (1, 4));
    assert_eq!(resolved.source_utf16_range(), (1, 2));
    assert_eq!(resolved.display_range(), Some((0, 1)));
}

#[test]
fn partial_and_multi_anchor_copy_use_semantic_source_once_in_source_order() {
    let first = PaintNode::native_text_with_source(
        text_resource(42),
        bounds(),
        NativeTextSource::from_parts("a😀b", "a😀b", "first copy", "a😀b", std::iter::empty())
            .expect("first source"),
    );
    let second = PaintNode::native_text_with_source(
        text_resource(43),
        bounds(),
        NativeTextSource::from_parts("界", "界", "second copy", "界 second", std::iter::empty())
            .expect("second source"),
    );
    let paint =
        PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![first, second])])
            .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let selections = [
        (2, TextSelection::new(0, 3).expect("second selection")),
        (1, TextSelection::new(1, 5).expect("first selection")),
    ];
    let resolved = plan.resolve_selections(&selections).expect("selections");
    assert_eq!(
        resolved.iter().map(|selection| selection.source_order()).collect::<Vec<_>>(),
        [1, 2]
    );
    assert_eq!(plan.copy_selection(&selections).expect("copy"), "😀\nsecond copy");

    let duplicate = [
        (1, TextSelection::new(1, 5).expect("selection")),
        (1, TextSelection::new(1, 5).expect("selection")),
    ];
    assert_eq!(
        plan.resolve_selections(&duplicate)
            .expect_err("duplicate anchor must not publish twice")
            .kind(),
        RasterPromotionErrorKind::InvalidInput
    );
}

#[test]
fn required_native_fallback_remains_copyable_without_duplicate_cell_text() {
    let required = PaintNode::native_text_with_source(
        text_resource(44),
        bounds(),
        NativeTextSource::new("required").expect("source"),
    )
    .with_native_text_policy(NativeTextPolicy::Required);
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![required])])
        .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    let source_order = plan.fallbacks()[0].source_order();
    let selection = TextSelection::new(0, "required".len()).expect("selection");
    assert_eq!(plan.copy_selection(&[(source_order, selection)]).expect("copy"), "required");
    assert_eq!(plan.search("required").expect("search").len(), 1);
}

#[test]
fn search_reports_unicode_source_and_utf16_ranges() {
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::native_text_with_source(
            text_resource(45),
            bounds(),
            NativeTextSource::new("a😀界").expect("source"),
        )],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let matches = plan.search("😀界").expect("search");
    assert_eq!(matches.len(), 1);
    assert_eq!(matches[0].search_range(), (1, 8));
    assert_eq!(matches[0].source_range(), Some((1, 8)));
    assert_eq!(matches[0].source_utf16_range(), Some((1, 4)));
}

#[test]
fn nested_effects_choose_the_outermost_required_context_once() {
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![PaintNode::transform(
            bounds(),
            PaintTransform::translation(1, 0),
            vec![text(12, bounds())],
        )],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotions = plan.promotions();
    assert_eq!(promotions.len(), 1);
    assert_eq!(promotions[0].kind(), PaintStackingContextKind::Opacity);
    assert_eq!(promotions[0].texts().len(), 1);
    assert_eq!(
        promotions[0].reasons().reasons(),
        &[RasterPromotionReason::Transform, RasterPromotionReason::Opacity]
    );
}

#[test]
fn interleaving_selects_the_smallest_common_context() {
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(3), bounds()),
        text(4, bounds()),
        PaintNode::image(image_resource(5), bounds()),
    ])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.context(), PaintContextId::new(0));
    assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
    assert_eq!(promotion.source_orders(), &[0, 1, 2]);
}

#[test]
fn vector_paths_are_graphical_interleaving_footprints() {
    use crate::{PaintColor, Path, PathCommand, PathFill, PathFillRule};
    let mut path = Path::new(
        bounds(),
        vec![
            PathCommand::MoveTo(0, 0),
            PathCommand::LineTo(2048, 0),
            PathCommand::LineTo(0, 1024),
            PathCommand::Close,
        ],
    );
    path.fill =
        Some(PathFill { color: PaintColor::rgb(255, 255, 255), rule: PathFillRule::NonZero });
    let paint = PaintIR::from_nodes(vec![
        PaintNode::Path(path.clone()),
        text(51, bounds()),
        PaintNode::Path(path),
    ])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotion = &plan.promotions()[0];
    assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
    assert_eq!(promotion.source_orders(), &[0, 1, 2]);
    assert_eq!(promotion.bounds(), bounds());
}

#[test]
fn profile_decides_which_effects_promote() {
    let cases = [
        (
            PaintNode::opacity_group(bounds(), 128, vec![text(17, bounds())]),
            RasterPromotionProfile::supported(),
            false,
        ),
        (
            PaintNode::transform(
                bounds(),
                PaintTransform::translation(1, 0),
                vec![text(18, bounds())],
            ),
            RasterPromotionProfile::conservative(),
            true,
        ),
        (
            PaintNode::opacity_group(bounds(), 128, vec![text(19, bounds())]),
            RasterPromotionProfile::conservative(),
            true,
        ),
    ];
    for (node, profile, promoted) in cases {
        let paint = PaintIR::from_nodes(vec![node]).expect("paint");
        let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
        assert_eq!(!plan.promotions().is_empty(), promoted);
    }
}

#[test]
fn proven_cell_background_order_does_not_force_text_promotion() {
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(20), bounds()),
        text(21, bounds()),
        PaintNode::image(image_resource(22), bounds()),
    ])
    .expect("paint");
    let profile = RasterPromotionProfile::conservative()
        .with_cell_background(RasterPromotionCapability::Supported);
    let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
    assert!(plan.is_empty());
}

#[test]
fn plan_limits_reject_checked_pixel_byte_and_comparison_work() {
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(29), bounds()),
        text(30, bounds()),
        PaintNode::image(image_resource(31), bounds()),
    ])
    .expect("paint");
    let pixel_limited = RasterPromotionPlanner::new()
        .with_limits(RasterPromotionLimits { max_pixels: 1, ..RasterPromotionLimits::default() });
    assert_eq!(
        pixel_limited.plan(&paint).expect_err("pixels must be bounded").kind(),
        RasterPromotionErrorKind::LimitExceeded
    );

    let byte_limited = RasterPromotionPlanner::new()
        .with_limits(RasterPromotionLimits { max_bytes: 4, ..RasterPromotionLimits::default() });
    assert_eq!(
        byte_limited.plan(&paint).expect_err("bytes must be bounded").kind(),
        RasterPromotionErrorKind::LimitExceeded
    );

    let comparison_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
        max_comparisons: 1,
        ..RasterPromotionLimits::default()
    });
    assert_eq!(
        comparison_limited.plan(&paint).expect_err("comparisons must be bounded").kind(),
        RasterPromotionErrorKind::LimitExceeded
    );
}

#[test]
fn plan_limits_reject_source_bytes_and_analysis_work() {
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![text(32, bounds())],
    )])
    .expect("paint");
    let bytes_limited = RasterPromotionPlanner::new().with_limits(RasterPromotionLimits {
        max_text_bytes: 1,
        ..RasterPromotionLimits::default()
    });
    assert_eq!(
        bytes_limited.plan(&paint).expect_err("source bytes must be bounded").kind(),
        RasterPromotionErrorKind::LimitExceeded
    );

    let work_limited = RasterPromotionPlanner::new()
        .with_limits(RasterPromotionLimits { max_work: 1, ..RasterPromotionLimits::default() });
    assert_eq!(
        work_limited.plan(&paint).expect_err("analysis work must be bounded").kind(),
        RasterPromotionErrorKind::LimitExceeded
    );
}

#[test]
fn one_context_retains_all_promoted_sources_in_source_order() {
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![text(13, PaintRect::new(0, 0, 2, 1)), text(14, PaintRect::new(2, 0, 2, 1))],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(
        promotion.texts().iter().map(RasterPromotionText::resource).collect::<Vec<_>>(),
        [text_resource(13), text_resource(14),]
    );
}

#[test]
fn required_native_text_is_not_promoted() {
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![text(6, bounds()).with_native_text_policy(NativeTextPolicy::Required)],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::NativeRequired);
}

#[test]
fn required_text_protects_an_overlapping_allowed_promotion() {
    let required = text(25, bounds()).with_native_text_policy(NativeTextPolicy::Required);
    let allowed = text(26, bounds());
    let paint =
        PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![required, allowed])])
            .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
}

#[test]
fn source_less_text_is_protected_before_an_overlapping_promotion() {
    let source_less = PaintNode::native_text_anchor(text_resource(27), bounds());
    let allowed = text(28, bounds());
    let paint = PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds(),
        128,
        vec![source_less, allowed],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    assert!(
        plan.fallbacks()
            .iter()
            .any(|fallback| fallback.reason() == RasterPromotionFallbackReason::MissingSource)
    );
    assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
}

#[test]
fn protected_descendant_suppresses_an_ancestor_promotion() {
    let required = text(33, bounds())
        .with_native_text_policy(NativeTextPolicy::Required)
        .with_stacking(crate::StackingMetadata::isolated(1, 0));
    let allowed = text(34, bounds());
    let paint =
        PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![required, allowed])])
            .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    assert!(plan.fallbacks().iter().any(
            |fallback| fallback.reason() == RasterPromotionFallbackReason::ProtectedConstraint
        ));
}

#[test]
fn unsupported_profile_reports_fallback_without_promotion() {
    let paint =
        PaintIR::from_nodes(vec![PaintNode::opacity_group(bounds(), 128, vec![text(7, bounds())])])
            .expect("paint");
    let plan = plan_raster_promotions_with_profile(&paint, RasterPromotionProfile::unsupported())
        .expect("plan");
    assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::UnsupportedProfile);
}

#[test]
fn rounded_clip_can_remain_native_when_exact_support_is_proven() {
    let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
        .expect("clip");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(8, bounds())])])
        .expect("paint");
    let plan = plan_raster_promotions_with_profile(&paint, RasterPromotionProfile::supported())
        .expect("plan");
    assert!(plan.is_empty());
}

#[test]
fn rounded_clip_without_mask_proof_promotes_allowed_text() {
    let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
        .expect("clip");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(23, bounds())])])
        .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 1);
    assert!(plan.promotions()[0].reasons().contains(RasterPromotionReason::Clipping));
}

#[test]
fn rounded_clip_without_mask_proof_falls_back_for_required_text() {
    let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
        .expect("clip");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(
        chain,
        vec![text(24, bounds()).with_native_text_policy(NativeTextPolicy::Required)],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 0);
    assert_eq!(plan.fallbacks()[0].reason(), RasterPromotionFallbackReason::NativeRequired);
}

#[test]
fn empty_world_visibility_skips_promotion_and_fallback() {
    let paint = PaintIR::from_nodes(vec![PaintNode::clip(
        PaintRect::new(20, 20, 1, 1),
        vec![PaintNode::opacity_group(bounds(), 128, vec![text(35, bounds())])],
    )])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert!(plan.is_empty());
}

#[test]
fn unsupported_rounded_clip_promotes_only_its_clip_context() {
    let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
        .expect("clip");
    let paint = PaintIR::from_nodes(vec![PaintNode::clip_chain(chain, vec![text(15, bounds())])])
        .expect("paint");
    let profile = RasterPromotionProfile::conservative()
        .with_rounded_clipping(RasterPromotionCapability::Unsupported);
    let plan = plan_raster_promotions_with_profile(&paint, profile).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.kind(), PaintStackingContextKind::ClipChain);
    assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Clipping]);
}

#[test]
fn unsupported_modal_boundary_stays_atomic() {
    let modal_text = text(16, bounds()).with_stacking(crate::StackingMetadata::isolated(10, 0));
    let paint = PaintIR::from_nodes(vec![modal_text]).expect("paint");
    let profile =
        RasterPromotionProfile::conservative().with_modal(RasterPromotionCapability::Unsupported);
    let context = paint.analyze_stacking().expect("order").contexts()[1].id();
    let marker = RasterPromotionModalMarker::new([context]).expect("marker");
    assert!(
        plan_raster_promotions_with_profile(&paint, profile).expect("unmarked plan").is_empty()
    );
    let plan = plan_raster_promotions_with_modal_marker(&paint, profile, &marker).expect("plan");
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.kind(), PaintStackingContextKind::Explicit);
    assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
}

#[test]
fn repeated_plans_are_deterministic() {
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(9), bounds()),
        text(10, bounds()),
        PaintNode::image(image_resource(11), bounds()),
    ])
    .expect("paint");
    assert_eq!(
        plan_raster_promotions(&paint).expect("first"),
        plan_raster_promotions(&paint).expect("second")
    );
}

fn rounded_card(nodes: Vec<PaintNode>) -> PaintNode {
    let chain = crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds(), 1))
        .expect("clip");
    PaintNode::clip_chain(chain, nodes)
}

fn unproven_rounded_clip() -> RasterPromotionProfile {
    RasterPromotionProfile::conservative()
        .with_rounded_clipping(RasterPromotionCapability::Unsupported)
}

#[test]
fn graphics_the_promoted_surface_owns_do_not_widen_it() {
    // A promoted card holds its own image under its text; a dialog image
    // paints later. The card surface already orders its image below its text
    // and the dialog stacks above the whole surface.
    let paint = PaintIR::from_nodes(vec![
        rounded_card(vec![PaintNode::image(image_resource(60), bounds()), text(61, bounds())]),
        PaintNode::image(image_resource(62), bounds()),
    ])
    .expect("paint");
    let plan = plan_raster_promotions_with_profile(&paint, unproven_rounded_clip()).expect("plan");
    assert_eq!(plan.promotions().len(), 1);
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.kind(), PaintStackingContextKind::ClipChain);
    assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Clipping]);
    assert_eq!(promotion.source_orders(), &[1, 2]);
}

#[test]
fn graphics_on_both_sides_of_promoted_text_do_not_widen_its_surface() {
    // The promoted card is an image: it stacks between the images before and
    // after it by painter order, so only cell text needs a shared surface.
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(63), bounds()),
        rounded_card(vec![text(64, bounds())]),
        PaintNode::image(image_resource(65), bounds()),
    ])
    .expect("paint");
    let plan = plan_raster_promotions_with_profile(&paint, unproven_rounded_clip()).expect("plan");
    assert_eq!(plan.promotions().len(), 1);
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.kind(), PaintStackingContextKind::ClipChain);
    assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::Clipping]);
    assert_eq!(promotion.source_orders(), &[2]);
}

#[test]
fn a_dialog_over_a_faded_or_moved_label_does_not_take_the_page_into_one_surface() {
    let label = |id| PaintNode::image(image_resource(id), bounds());
    for (group, kind) in [
        (
            PaintNode::opacity_group(bounds(), 128, vec![text(67, bounds())]),
            PaintStackingContextKind::Opacity,
        ),
        (
            PaintNode::transform(
                bounds(),
                PaintTransform::translation(1, 0),
                vec![text(67, bounds())],
            ),
            PaintStackingContextKind::Transform,
        ),
    ] {
        let paint = PaintIR::from_nodes(vec![label(66), group, label(68)]).expect("paint");
        let plan = plan_raster_promotions(&paint).expect("plan");
        assert_eq!(plan.promotions().len(), 1);
        assert_eq!(plan.promotions()[0].kind(), kind);
        assert_eq!(plan.promotions()[0].source_orders(), &[2], "{kind:?}: the label only");
    }
}

/// Text over an image, with the shadow of the box below it spreading `spread` rows up into it.
fn text_under_a_neighbouring_shadow(spread: i32) -> RasterPromotionPlan {
    use crate::{PaintColor, PaintPoint, Shadow};
    let below = PaintRect::new(0, 4, 8, 4);
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(70), bounds()),
        text(71, bounds()),
        PaintNode::Shadow(Shadow::new(
            below,
            PaintPoint::new(0, 0),
            0,
            spread,
            PaintColor::rgb(1, 2, 3),
        )),
    ])
    .expect("paint");
    plan_raster_promotions(&paint).expect("plan")
}

#[test]
fn a_decoration_that_only_grazes_text_does_not_promote_it() {
    // A focus ring on the next row spreads a sliver into this text box: glyphs do not ink there.
    assert!(text_under_a_neighbouring_shadow(1).is_empty());
    // Half the box under a later shadow is real interleaving.
    let plan = text_under_a_neighbouring_shadow(2);
    assert!(plan.promotions()[0].reasons().contains(RasterPromotionReason::InterleavedStacking));
}

#[test]
fn a_graphic_over_cell_text_does_not_pull_its_context_into_the_text_surface() {
    // A card holds an image under its cell text; a dialog image paints later, over both.
    // The card becomes one surface and the dialog stacks above it as its own image. The
    // dialog's context (the root, so the whole screen) is not rasterized with the card.
    let card = PaintNode::clip(
        bounds(),
        vec![PaintNode::image(image_resource(80), bounds()), text(81, bounds())],
    );
    let paint = PaintIR::from_nodes(vec![card, PaintNode::image(image_resource(82), bounds())])
        .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 1);
    let promotion = &plan.promotions()[0];
    assert!(promotion.reasons().contains(RasterPromotionReason::InterleavedStacking));
    assert_ne!(promotion.context(), PaintContextId::new(0), "the root is not promoted");
    assert_eq!(promotion.source_orders(), &[1, 2], "the card's image and text only");
}

#[test]
fn a_moved_flat_box_over_cell_text_does_not_promote_it() {
    // A rounded card's fill under a label, then another fill over the label.
    let plan = |radius| {
        let fill = |radius, blue| {
            let color = crate::PaintColor::rgb(1, 2, blue);
            PaintNode::RoundedRect(crate::RoundedRect::new(bounds(), radius, color))
        };
        let paint = PaintIR::from_nodes(vec![fill(1, 3), text(90, bounds()), fill(radius, 4)])
            .expect("paint");
        plan_raster_promotions(&paint).expect("plan")
    };
    assert!(plan(1).promotions()[0].reasons().contains(RasterPromotionReason::InterleavedStacking));
    // Without arcs the later fill is a flat box a transform moved: a surface of its own.
    assert!(plan(0).is_empty());
}

#[test]
fn display_typography_text_between_graphics_is_its_own_surface() {
    // Pixel text is an image: it stacks between the images before and after it by painter
    // order, so a graphic over it (a modal scrim, in the root) must not pull the root in.
    let paint = PaintIR::from_nodes(vec![
        PaintNode::image(image_resource(100), bounds()),
        PaintNode::clip(
            bounds(),
            vec![
                text(101, bounds()).with_promotion_reason(RasterPromotionReason::DisplayTypography),
            ],
        ),
        PaintNode::image(image_resource(102), bounds()),
    ])
    .expect("paint");
    let plan = plan_raster_promotions(&paint).expect("plan");
    assert_eq!(plan.promotions().len(), 1);
    let promotion = &plan.promotions()[0];
    assert_eq!(promotion.reasons().reasons(), &[RasterPromotionReason::DisplayTypography]);
    assert_eq!(promotion.source_orders(), &[2], "the text only, not the images around it");
}
