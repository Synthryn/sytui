#[cfg(test)]
mod tests {
    use super::*;

    fn resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::new(value).expect("resource")
    }

    fn rect() -> PaintRect {
        PaintRect::new(0, 0, 8, 4)
    }

    #[test]
    fn constructs_every_node_kind_and_preserves_preorder() {
        let color = PaintColor::rgba(10, 20, 30, 255);
        let child = PaintNode::rect(rect(), color);
        let nodes = vec![
            PaintNode::native_text_anchor(resource(1), rect()),
            PaintNode::cell_surface(resource(2), rect()),
            PaintNode::rect(rect(), color),
            PaintNode::rounded_rect(rect(), 1, color),
            PaintNode::gradient(
                rect(),
                PaintPoint::new(0, 0),
                PaintPoint::new(8, 0),
                vec![GradientStop::new(0, color), GradientStop::new(10_000, color)],
            ),
            PaintNode::shadow(rect(), PaintPoint::new(1, 1), 2, 0, color),
            PaintNode::image(resource(3), rect()),
            PaintNode::clip(rect(), vec![child.clone()]),
            PaintNode::transform(rect(), PaintTransform::identity(), vec![child]),
        ];
        let list = PaintList::from_nodes(nodes).expect("all nodes are valid");
        let kinds = list.ordered().map(PaintNode::kind).collect::<Vec<_>>();
        assert_eq!(kinds.len(), 11);
        assert_eq!(kinds[0], PaintNodeKind::NativeTextAnchor);
        assert_eq!(kinds[7], PaintNodeKind::Clip);
        assert_eq!(kinds[8], PaintNodeKind::Rect);
        assert_eq!(kinds[9], PaintNodeKind::Transform);
        assert_eq!(kinds[10], PaintNodeKind::Rect);
        assert_eq!(list.resource_count(), 3);
    }

    #[test]
    fn rejected_nodes_do_not_change_order_or_counts() {
        let limits = PaintLimits::new(2, 2, 32).expect("limits");
        let mut list = PaintList::with_limits(limits).expect("list");
        assert_eq!(list.push(PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3))), Ok(0));
        let error = list
            .push(PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]))
            .expect_err("third node exceeds list limit");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 1);
        assert_eq!(list.nodes()[0].kind(), PaintNodeKind::Rect);
    }

    #[test]
    fn geometry_and_recursion_limits_reject_malformed_nodes() {
        let bad_rect = PaintNode::rect(PaintRect::new(0, 0, 0, 2), PaintColor::default());
        let error = PaintList::from_nodes(vec![bad_rect]).expect_err("empty geometry is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);

        let limits = PaintLimits::new(8, 1, 32).expect("limits");
        let nested = PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]);
        let mut list = PaintList::with_limits(limits).expect("list");
        let error = list.push(nested).expect_err("nested depth exceeds one");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);

        let unsorted = PaintNode::gradient(
            rect(),
            PaintPoint::new(0, 0),
            PaintPoint::new(8, 0),
            vec![
                GradientStop::new(9_000, PaintColor::default()),
                GradientStop::new(1, PaintColor::default()),
            ],
        );
        let error = PaintList::from_nodes(vec![unsorted]).expect_err("stop order is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn debug_serialization_is_deterministic_and_renderer_neutral() {
        let list = PaintList::from_nodes(vec![PaintNode::image(resource(7), rect())])
            .expect("image is valid");
        let debug = list.serialize_debug();
        assert_eq!(debug, list.debug_string());
        assert!(!debug.contains('\u{1b}'));
        assert!(debug.contains("PaintResourceRef"));
        assert!(debug.contains("Image"));
    }

    #[test]
    fn transform_and_resource_validation_are_bounded() {
        assert_eq!(
            PaintResourceRef::new(0).expect_err("zero is malformed").kind(),
            PaintErrorKind::InvalidResource
        );
        assert!(PaintTransform::translation(1, 2).validate().is_ok());
        let node = PaintNode::transform(
            PaintRect::new(0, 0, MAX_PAINT_DIMENSION, 1),
            PaintTransform::scale(2, 2),
            vec![PaintNode::rect(rect(), PaintColor::default())],
        );
        let error = PaintList::from_nodes(vec![node]).expect_err("transformed bounds exceed limit");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn wide_tree_stops_at_the_node_budget_without_partial_admission() {
        let limits = PaintLimits::new(4, 2, 32).expect("limits");
        let children = (0..32).map(|_| PaintNode::rect(rect(), PaintColor::default())).collect();
        let mut list = PaintList::with_limits(limits).expect("list");
        let error = list
            .push(PaintNode::clip(rect(), children))
            .expect_err("wide tree exceeds node budget");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 0);
        assert!(list.is_empty());
    }

    #[test]
    fn max_list_admits_exactly_the_configured_number_of_nodes() {
        let limits = PaintLimits::new(3, 1, 32).expect("limits");
        let mut list = PaintList::with_limits(limits).expect("list");
        for _ in 0..3 {
            list.push(PaintNode::rect(rect(), PaintColor::default())).expect("node fits");
        }
        let error = list
            .push(PaintNode::rect(rect(), PaintColor::default()))
            .expect_err("fourth node exceeds budget");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 3);
    }

    #[test]
    fn effective_bounds_compose_nested_transforms() {
        let inner = PaintNode::transform(
            PaintRect::new(0, 0, 4, 4),
            PaintTransform::scale(2, 2),
            vec![PaintNode::rect(PaintRect::new(0, 0, 4, 4), PaintColor::default())],
        );
        let outer = PaintNode::transform(
            PaintRect::new(0, 0, 8, 8),
            PaintTransform::translation(2, 3),
            vec![inner],
        );
        assert_eq!(
            outer.effective_bounds().expect("nested transform is valid"),
            Some(PaintRect::new(2, 3, 8, 8))
        );
    }

    #[test]
    fn shadow_effective_bounds_include_offset_blur_and_spread() {
        let shadow = PaintNode::shadow(
            PaintRect::new(10, 10, 4, 4),
            PaintPoint::new(2, -1),
            3,
            1,
            PaintColor::default(),
        );
        assert_eq!(
            shadow.effective_bounds().expect("shadow is valid"),
            Some(PaintRect::new(8, 5, 12, 12))
        );

        let edge = PaintNode::shadow(
            PaintRect::new(i32::try_from(MAX_PAINT_DIMENSION - 2).expect("dimension"), 0, 2, 2),
            PaintPoint::new(0, 0),
            1,
            0,
            PaintColor::default(),
        );
        let error = edge.effective_bounds().expect_err("shadow expansion exceeds edge");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn structural_events_have_scope_depth_and_unique_source_order() {
        let child_a = PaintNode::Rect(
            Rect::new(rect(), PaintColor::default()).with_stacking(StackingMetadata {
                z_index: 1,
                order: 7,
                context: false,
            }),
        );
        let child_b = PaintNode::Rect(
            Rect::new(rect(), PaintColor::default()).with_stacking(StackingMetadata {
                z_index: 1,
                order: 7,
                context: false,
            }),
        );
        let list = PaintList::from_nodes(vec![PaintNode::clip(rect(), vec![child_a, child_b])])
            .expect("scope is valid");
        let events = list.events().collect::<Vec<_>>();
        assert_eq!(events.len(), 6);
        assert!(events[0].is_enter());
        assert!(events[3].is_enter());
        assert!(events[5].is_exit());
        assert_eq!(events[0].depth(), 0);
        assert_eq!(events[1].depth(), 1);
        assert_eq!(events[3].depth(), 1);
        assert_eq!(events[0].source_order(), 0);
        assert_eq!(events[1].source_order(), 1);
        assert_eq!(events[2].source_order(), 1);
        assert_eq!(events[3].source_order(), 2);
        assert_eq!(events[4].source_order(), 2);
        assert_eq!(events[5].source_order(), 0);
        assert_eq!(
            events
                .iter()
                .filter(|event| event.is_enter())
                .map(|event| event.source_order())
                .collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
    }

    #[test]
    fn resource_kind_generation_and_missing_entries_are_rejected() {
        let text = PaintResourceRef::native_text(9, 1).expect("text resource");
        let image = PaintResourceRef::image(9, 1).expect("image resource");
        let stale = PaintResourceRef::native_text(9, 2).expect("stale resource");
        let mut table = PaintResourceTable::new();
        table.register(text).expect("text registers");
        table.register(image).expect("different kind does not collide");
        assert_eq!(table.len(), 2);
        assert!(table.require(text).is_ok());
        assert!(table.require(stale).is_err());
        assert!(table.require(PaintResourceRef::image(10, 1).expect("missing")).is_err());
        table.register(stale).expect("new generation replaces the active one");
        assert!(table.require(text).is_err());
        assert!(table.require(stale).is_ok());

        let mut list = PaintList::new();
        list.push(PaintNode::native_text_anchor(text, rect())).expect("text node");
        let error = list
            .push(PaintNode::native_text_anchor(stale, rect()))
            .expect_err("stale generation is rejected");
        assert_eq!(error.kind(), PaintErrorKind::InvalidResource);
        let error = list
            .push(PaintNode::image(stale, rect()))
            .expect_err("cross-kind stale identity is rejected");
        assert_eq!(error.kind(), PaintErrorKind::InvalidResource);
        let wrong_kind = PaintNode::image(text, rect());
        assert_eq!(
            PaintList::from_nodes(vec![wrong_kind])
                .expect_err("text reference cannot back an image")
                .kind(),
            PaintErrorKind::InvalidResource
        );
    }

    #[test]
    fn native_text_defaults_to_preferred_without_promotion() {
        let node = PaintNode::native_text_anchor(resource(1), rect());
        assert_eq!(node.native_text_policy(), Some(NativeTextPolicy::Preferred));
        assert!(node.raster_promotion().is_none());

        assert!(NativeTextPolicy::Required.requires_native());
        assert!(!NativeTextPolicy::Required.allows_raster());
        assert!(NativeTextPolicy::Preferred.prefers_native());
        assert!(NativeTextPolicy::Preferred.allows_raster());
        assert!(!NativeTextPolicy::Allowed.prefers_native());
    }

    #[test]
    fn promotion_reasons_are_bounded_and_canonical() {
        let promotion = RasterPromotionMetadata::from_reasons([
            RasterPromotionReason::InterleavedStacking,
            RasterPromotionReason::Transform,
            RasterPromotionReason::Clipping,
            RasterPromotionReason::Opacity,
            RasterPromotionReason::Opacity,
        ])
        .expect("known reasons fit the bound");
        assert_eq!(
            promotion.reasons(),
            &[
                RasterPromotionReason::Transform,
                RasterPromotionReason::Opacity,
                RasterPromotionReason::Clipping,
                RasterPromotionReason::InterleavedStacking,
            ]
        );
        assert_eq!(
            promotion.reason_codes().collect::<Vec<_>>(),
            ["transform", "opacity", "clipping", "interleaved_stacking"]
        );
        assert_eq!(RasterPromotionReason::Transform.numeric_code(), 1);
        assert_eq!(
            RasterPromotionReason::try_from(4).expect("known reason"),
            RasterPromotionReason::InterleavedStacking
        );
        assert!(RasterPromotionReason::try_from(5).is_err());
    }

    #[test]
    fn promoted_text_retains_source_channels_and_unicode_byte_ranges() {
        let source = NativeTextSource::new("界面")
            .expect("source")
            .with_display_text("xy")
            .expect("display text")
            .with_copy_text("界面 copy")
            .expect("copy text")
            .with_search_text("界面 search")
            .expect("search text")
            .with_source_ranges(vec![PaintTextRange::new(0, 2, 0, 3).expect("range")])
            .expect("source range");
        assert_eq!(source.semantic(), "界面");
        assert_eq!(source.copy(), "界面 copy");
        assert_eq!(source.search(), "界面 search");
        assert_eq!(source.ranges()[0].source_range(), (0, 3));
        source.validate().expect("Unicode byte range is valid");

        let emoji = NativeTextSource::new("a😀b")
            .expect("emoji source")
            .with_source_ranges([PaintTextRange::new(0, 1, 1, 5).expect("emoji range")])
            .expect("emoji range");
        assert_eq!(emoji.source_utf16_range(0), Some((1, 3)));

        let promotion = RasterPromotionMetadata::new(RasterPromotionReason::Transform);
        let node = PaintNode::native_text_with_source(resource(2), rect(), source)
            .with_native_text_policy(NativeTextPolicy::Allowed)
            .with_raster_promotion(promotion.clone());
        assert_eq!(node.raster_promotion(), Some(&promotion));
        assert_eq!(node.text_source().expect("source").copy(), "界面 copy");
        PaintList::from_nodes(vec![node]).expect("promoted source is admitted");
    }

    #[test]
    fn required_native_text_rejects_promotion_and_invalid_source_ranges() {
        let node = PaintNode::native_text_anchor(resource(3), rect())
            .with_policy(NativeTextPolicy::Required)
            .with_promotion_reason(RasterPromotionReason::Opacity);
        let error = PaintList::from_nodes(vec![node]).expect_err("required text cannot promote");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);

        let source = NativeTextSource::new("界")
            .expect("source")
            .with_source_ranges(vec![PaintTextRange::new(0, 1, 0, 1).expect("range")]);
        let error = source.expect_err("range must end on a UTF-8 boundary");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn text_metadata_builders_are_fallible_and_bounded() {
        let oversized = "x".repeat(MAX_PAINT_TEXT_BYTES + 1);
        let error = NativeTextSource::new(&oversized).expect_err("oversized text is rejected");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);

        let range = PaintTextRange::new(0, 1, 0, 1).expect("range");
        let error = NativeTextSource::new("x")
            .expect("source")
            .with_source_ranges(std::iter::repeat(range).take(MAX_PAINT_TEXT_RANGES + 1))
            .expect_err("range iterator is capped before collection");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
    }

    #[test]
    fn source_ranges_require_display_utf8_boundaries_and_end_within_display_text() {
        let range = PaintTextRange::new(0, 1, 0, 1).expect("range");
        let error = NativeTextSource::new_with_display("界", "x")
            .expect("source")
            .with_source_ranges([range])
            .expect_err("display range splits a codepoint");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);

        let range = PaintTextRange::new(0, 4, 0, 1).expect("range");
        let error = NativeTextSource::new_with_display("abc", "x")
            .expect("source")
            .with_source_ranges([range])
            .expect_err("display range exceeds the display text");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn paint_list_rejects_cumulative_native_text_metadata_exhaustion() {
        let text = "x".repeat(MAX_PAINT_TEXT_METADATA_BYTES / 8);
        let source = NativeTextSource::new(text).expect("source");
        let source_bytes = source.display_len() * 4;
        assert_eq!(source_bytes * 2, MAX_PAINT_TEXT_LIST_BYTES);
        let mut list = PaintList::new();
        for id in [10, 11] {
            let node = PaintNode::native_text_with_source(resource(id), rect(), source.clone());
            list.push(node).expect("two anchors fit the aggregate budget");
        }
        assert_eq!(list.text_bytes(), MAX_PAINT_TEXT_LIST_BYTES);
        assert_eq!(list.text_range_count(), 0);

        let third = PaintNode::native_text_with_source(resource(12), rect(), source);
        let error = list.push(third).expect_err("aggregate text budget is bounded");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.len(), 2);
        assert_eq!(list.text_bytes(), MAX_PAINT_TEXT_LIST_BYTES);
    }

    #[test]
    fn debug_output_is_capped_with_a_deterministic_marker() {
        let children = (0..256).map(|_| PaintNode::rect(rect(), PaintColor::default())).collect();
        let list = PaintList::from_nodes(vec![PaintNode::clip(rect(), children)])
            .expect("wide debug fixture is valid");
        let debug = list.serialize_debug();
        assert!(debug.len() <= MAX_PAINT_DEBUG_BYTES);
        assert!(debug.ends_with(PAINT_DEBUG_TRUNCATION_MARKER));
        assert_eq!(debug, list.debug_string());
    }

    #[test]
    fn clip_chain_intersects_nested_rectangular_and_rounded_entries() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(PaintRect::new(0, 0, 10, 10)),
            PaintClip::rounded_rect(PaintRect::new(1, 2, 10, 10), 2)
                .with_parent(0)
                .with_transform(PaintTransform::translation(1, 1))
                .with_space(PaintClipSpace::Viewport),
        ])
        .expect("nested clips are valid");

        assert_eq!(chain.len(), 2);
        assert_eq!(chain.depth(), 2);
        assert_eq!(chain.parent(1), Some(0));
        assert_eq!(chain.clips()[1].kind(), PaintClipKind::RoundedRect);
        assert_eq!(chain.clips()[1].space(), PaintClipSpace::Viewport);
        assert_eq!(chain.effective_bounds_for(0), Some(PaintRect::new(0, 0, 10, 10)));
        assert_eq!(chain.effective_bounds_for(1), Some(PaintRect::new(2, 3, 8, 7)));
        assert_eq!(chain.effective_bounds(), Some(PaintRect::new(2, 3, 8, 7)));
        chain.validate().expect("immutable chain metadata is consistent");
    }

    #[test]
    fn clip_chain_preserves_empty_and_unbounded_states() {
        let empty = PaintClipChain::from_clip(PaintClip::empty()).expect("empty clip is valid");
        assert!(empty.is_empty());
        assert!(empty.is_effectively_empty());
        assert!(!empty.is_unbounded());
        assert_eq!(empty.effective_bounds(), None);

        let unbounded = PaintClipChain::new();
        assert!(unbounded.is_empty());
        assert!(unbounded.is_unbounded());
        assert!(!unbounded.is_effectively_empty());
        let node =
            PaintNode::clip_chain(unbounded, vec![PaintNode::rect(rect(), PaintColor::default())]);
        assert_eq!(node.effective_bounds().expect("unbounded chain is valid"), Some(rect()));

        let node =
            PaintNode::clip_chain(empty, vec![PaintNode::rect(rect(), PaintColor::default())]);
        assert_eq!(node.effective_bounds().expect("empty chain is valid"), None);
    }

    #[test]
    fn clip_chain_builder_is_linear_by_default_and_keeps_roots_explicit() {
        let mut builder = PaintClipChain::builder();
        assert_eq!(builder.push(PaintClip::rect(rect())).expect("root fits"), 0);
        assert_eq!(
            builder.push(PaintClip::rect(PaintRect::new(2, 1, 4, 2))).expect("child fits"),
            1
        );
        assert_eq!(
            builder.push_root(PaintClip::rect(PaintRect::new(10, 0, 2, 2))).expect("root fits"),
            2
        );
        let chain = builder.finish().expect("builder output is valid");

        assert_eq!(chain.parent(0), None);
        assert_eq!(chain.parent(1), Some(0));
        assert_eq!(chain.parent(2), None);
        assert_eq!(chain.effective_bounds(), None);

        let appended =
            chain.with_clip(PaintClip::rect(PaintRect::new(3, 1, 2, 1))).expect("append fits");
        assert_eq!(appended.parent(3), Some(2));
    }

    #[test]
    fn clip_chain_rejects_forward_parents_and_excessive_depth() {
        let forward = PaintClipChain::from_clips([PaintClip::rect(rect()).with_parent(1)])
            .expect_err("forward parent can never be admitted");
        assert_eq!(forward.kind(), PaintErrorKind::InvalidInput);

        let limits = PaintLimits::new(8, 2, 32).expect("limits");
        let mut builder = PaintClipChain::builder_with_limits(limits).expect("builder");
        builder.push(PaintClip::rect(rect())).expect("root fits");
        builder.push(PaintClip::rect(rect())).expect("child fits");
        builder.push(PaintClip::rect(rect())).expect("pending entry fits node budget");
        let error = builder.finish().expect_err("third nested entry exceeds depth");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
    }

    #[test]
    fn clip_chain_transforms_have_conservative_bounds_and_drive_paint_output() {
        let transformed = PaintClipChain::from_clip(
            PaintClip::rounded_rect(PaintRect::new(1, 2, 4, 3), 1)
                .with_transform(PaintTransform::scale(2, 2))
                .with_space(PaintClipSpace::Local),
        )
        .expect("transformed clip is valid");
        assert_eq!(transformed.effective_bounds(), Some(PaintRect::new(2, 4, 8, 6)));

        let collapsed = PaintClipChain::from_clip(
            PaintClip::rect(rect()).with_transform(PaintTransform::scale(0, 1)),
        )
        .expect("collapsed clip is an empty output");
        assert!(collapsed.is_effectively_empty());

        let node = PaintNode::clip_chain(
            transformed,
            vec![PaintNode::rect(PaintRect::new(0, 0, 32, 32), PaintColor::default())],
        );
        let list = PaintList::from_nodes(vec![node]).expect("clip chain node is valid");
        assert_eq!(list.effective_bounds(), Some(PaintRect::new(2, 4, 8, 6)));
        assert_eq!(
            list.ordered().map(PaintNode::kind).collect::<Vec<_>>(),
            vec![PaintNodeKind::ClipChain, PaintNodeKind::Rect,]
        );
    }

    #[test]
    fn clip_chain_nodes_retain_structural_events_and_resources() {
        let chain = PaintClipChain::from_clip(PaintClip::rect(rect())).expect("clip is valid");
        let list = PaintList::from_nodes(vec![PaintNode::clip_chain(
            chain,
            vec![PaintNode::image(resource(11), rect())],
        )])
        .expect("clip chain resource is valid");
        let events = list.events().collect::<Vec<_>>();

        assert_eq!(list.resource_count(), 1);
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].node().kind(), PaintNodeKind::ClipChain);
        assert_eq!(events[1].node().kind(), PaintNodeKind::Image);
        assert_eq!(events[1].depth(), 1);
        assert_eq!(events[2].source_order(), events[1].source_order());
        assert_eq!(events[3].source_order(), events[0].source_order());
    }

    #[test]
    fn paint_list_rejects_clip_work_after_the_aggregate_budget() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(rect()),
            PaintClip::rect(rect()).with_parent(0),
        ])
        .expect("two-entry chain is valid");
        let mut list = PaintList::new();
        let node = || PaintNode::clip_chain(chain.clone(), Vec::new());
        let accepted = MAX_PAINT_CLIPS / 2;
        for _ in 0..accepted {
            list.push(node()).expect("clip work fits aggregate budget");
        }
        assert_eq!(list.clip_count(), MAX_PAINT_CLIPS);
        let error = list.push(node()).expect_err("aggregate clip work is bounded");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.len(), accepted);
        assert_eq!(list.clip_count(), MAX_PAINT_CLIPS);
    }

    #[test]
    fn clip_transforms_use_the_supplied_dimension_before_empty_output() {
        let limits = PaintLimits::new(8, 2, 8).expect("small limits");
        let empty = PaintClipChain::from_clip(
            PaintClip::empty().with_transform(PaintTransform::translation(9, 0)),
        )
        .expect("default limits admit the empty shape");
        let error = empty
            .effective_bounds_for_limits(limits)
            .expect_err("empty clip transform exceeds the supplied dimension");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);

        let collapsed = PaintClipChain::from_clip(
            PaintClip::rect(rect()).with_transform(PaintTransform::new(0, 0, 0, 0, 9, 0)),
        )
        .expect("default limits admit the degenerate transform");
        let error = collapsed
            .effective_bounds_for_limits(limits)
            .expect_err("collapsed clip validates translation before early return");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }

    #[test]
    fn stacking_order_sorts_signed_z_and_uses_source_order_for_ties() {
        let first = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(1, 0, 0))
                .with_stacking(StackingMetadata::new(1, 4, false)),
        );
        let negative = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(0, 1, 0))
                .with_stacking(StackingMetadata::new(-2, 0, false)),
        );
        let tied = PaintNode::Rect(
            Rect::new(rect(), PaintColor::rgb(0, 0, 1))
                .with_stacking(StackingMetadata::new(1, 4, false)),
        );
        let list = PaintList::from_nodes(vec![first, negative, tied]).expect("order is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(
            order.entries().iter().map(|entry| entry.z_index).collect::<Vec<_>>(),
            vec![-2, 1, 1]
        );
        assert_eq!(
            order.entries().iter().map(|entry| entry.source_order).collect::<Vec<_>>(),
            vec![1, 0, 2]
        );
        assert_eq!(list.nodes()[0].stacking().z_index, 1);
        assert_eq!(list.nodes()[1].stacking().z_index, -2);
    }

    #[test]
    fn stacking_analysis_keeps_nested_opacity_and_transform_contexts() {
        let leaf = PaintNode::rect(rect(), PaintColor::default());
        let opacity = PaintNode::opacity_group(
            rect(),
            128,
            vec![PaintNode::transform(rect(), PaintTransform::translation(2, 3), vec![leaf])],
        );
        let list = PaintList::from_nodes(vec![opacity]).expect("contexts are valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 3);
        assert_eq!(order.root().child_contexts().collect::<Vec<_>>(), vec![PaintContextId::new(1)]);
        let opacity_context = order.context(PaintContextId::new(1)).expect("opacity context");
        assert_eq!(opacity_context.kind(), PaintStackingContextKind::Opacity);
        assert_eq!(opacity_context.opacity(), 128);
        assert!(opacity_context.is_isolated());
        assert_eq!(
            opacity_context.child_contexts().collect::<Vec<_>>(),
            vec![PaintContextId::new(2)]
        );
        let transform_context = order.context(PaintContextId::new(2)).expect("transform context");
        assert_eq!(transform_context.kind(), PaintStackingContextKind::Transform);
        assert_eq!(transform_context.transform(), PaintTransform::translation(2, 3));
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.entries()[0].kind(), PaintNodeKind::Rect);
    }

    #[test]
    fn unsupported_flattening_reports_the_context_instead_of_dropping_it() {
        let list = PaintList::from_nodes(vec![PaintNode::opacity_group(
            rect(),
            127,
            vec![PaintNode::rect(rect(), PaintColor::default())],
        )])
        .expect("opacity group is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert!(!order.is_representable());
        let error = order.flatten().expect_err("opacity cannot be flattened");
        assert_eq!(error.kind(), PaintOrderErrorKind::Unsupported);
        assert!(error.message().contains("Opacity"));
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.contexts()[1].opacity(), 127);
    }

    #[test]
    fn clip_and_clip_chain_scopes_keep_descendants_atomic_with_siblings() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(PaintRect::new(0, 0, 6, 4)),
            PaintClip::rect(PaintRect::new(1, 1, 4, 2)).with_parent(0),
        ])
        .expect("clip chain is valid");
        let clipped = PaintNode::clip(
            PaintRect::new(0, 0, 8, 4),
            vec![
                PaintNode::rect(rect(), PaintColor::default())
                    .with_stacking(StackingMetadata::new(3, 0, false)),
            ],
        )
        .with_stacking(StackingMetadata::new(1, 0, false));
        let chained = PaintNode::clip_chain(
            chain,
            vec![
                PaintNode::rect(rect(), PaintColor::default())
                    .with_stacking(StackingMetadata::new(-2, 0, false)),
            ],
        )
        .with_stacking(StackingMetadata::new(-1, 0, false));
        let sibling = PaintNode::rect(rect(), PaintColor::default())
            .with_stacking(StackingMetadata::new(0, 0, false));
        let list =
            PaintList::from_nodes(vec![clipped, sibling, chained]).expect("scopes are valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 3);
        assert_eq!(
            order.root().child_contexts().collect::<Vec<_>>(),
            vec![PaintContextId::new(2), PaintContextId::new(1),]
        );
        let clip_context = order.context(PaintContextId::new(1)).expect("clip context");
        assert_eq!(clip_context.kind(), PaintStackingContextKind::Clip);
        assert_eq!(clip_context.clip_rect(), Some(PaintRect::new(0, 0, 8, 4)));
        let chain_context = order.context(PaintContextId::new(2)).expect("chain context");
        assert_eq!(chain_context.kind(), PaintStackingContextKind::ClipChain);
        assert_eq!(chain_context.clip_chain().expect("chain scope").len(), 2);
        assert_eq!(
            order.nodes().map(PaintNode::kind).collect::<Vec<_>>(),
            vec![PaintNodeKind::Rect, PaintNodeKind::Rect, PaintNodeKind::Rect]
        );
        assert_eq!(order.entries()[0].z_index, -2);
        assert_eq!(order.entries()[1].z_index, 0);
        assert_eq!(order.entries()[2].z_index, 3);
        let error = order.flatten().expect_err("clip scopes cannot be dropped");
        assert_eq!(error.kind(), PaintOrderErrorKind::Unsupported);
        assert!(error.message().contains("Clip"));
    }

    #[test]
    fn translucent_image_keeps_intrinsic_opacity_without_a_synthetic_group() {
        let image = PaintNode::Image(Image::new(resource(12), rect()).with_opacity(127));
        let list = PaintList::from_nodes(vec![image]).expect("image is valid");
        let order = list.paint_order().expect("stacking analysis");

        assert_eq!(order.contexts().len(), 1);
        assert_eq!(order.entries().len(), 1);
        assert_eq!(order.entries()[0].context, PaintContextId::new(0));
        assert!(matches!(order.entries()[0].node, PaintNode::Image(image) if image.opacity == 127));
        assert!(order.linearized().is_ok());
        assert!(list.validate().is_ok());
    }
}
