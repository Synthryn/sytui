#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    Engine, FramePipelineOptions, HitRegion, InteractionRect, LayoutRect, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}
fn property(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(id), name: text(name), value }
}
fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}
fn integer(id: u64, name: &str, value: i64) -> Mutation {
    style(id, name, PropertyValue::Integer(value))
}
fn batch(mut mutations: Vec<Mutation>, transaction: u64) -> MutationBatch {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch")
}
fn scene(fallback: bool) -> Engine {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("RICH") },
        Mutation::CreateView { handle: handle(4), parent: handle(1) },
        integer(1, "width", 20),
        integer(1, "height", 8),
        integer(2, "width", 10),
        integer(2, "height", 4),
        integer(2, "padding", 1),
        integer(2, "radius", 8),
        style(2, "background", PropertyValue::Text(text("blue"))),
        integer(4, "width", 10),
        integer(4, "height", 1),
    ];
    if fallback {
        mutations.extend([
            Mutation::CreateView { handle: handle(5), parent: handle(2) },
            Mutation::CreateText { handle: handle(6), parent: handle(5), text: text("FALLBACK") },
            property(5, "cellFallback", PropertyValue::Bool(true)),
            integer(5, "width", 100),
            integer(5, "height", 100),
            style(6, "focusable", PropertyValue::Bool(true)),
        ]);
    }
    let mut engine = Engine::new();
    engine.apply_batch(&batch(mutations, 1)).expect("scene");
    engine
}
fn viewport() -> LayoutViewport {
    LayoutViewport { columns: 20, rows: 8 }
}
fn rect(engine: &mut Engine, id: u64) -> LayoutRect {
    engine
        .layout(viewport())
        .expect("layout")
        .placements
        .all()
        .iter()
        .find(|p| p.id == id)
        .expect("placement")
        .rect
}
fn plain(frame: &sytui_engine::CommittedFrame) -> String {
    let bytes = String::from_utf8_lossy(frame.ansi().bytes());
    let mut chars = bytes.chars();
    let mut result = String::new();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.next() == Some('[') {
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
        } else {
            result.push(ch);
        }
    }
    result
}

#[test]
fn fallback_fills_parent_content_without_affecting_siblings_or_scroll_extent() {
    let mut baseline = scene(false);
    let mut fallback = scene(true);
    let normal = baseline.layout(viewport()).expect("normal layout");
    let with_fallback = fallback.layout(viewport()).expect("fallback layout");
    for id in 1..=4 {
        let a = normal.placements.all().iter().find(|p| p.id == id).expect("normal");
        let b = with_fallback.placements.all().iter().find(|p| p.id == id).expect("fallback");
        assert_eq!(
            (a.rect, a.content_rect, a.scroll_extent),
            (b.rect, b.content_rect, b.scroll_extent)
        );
    }
    assert_eq!(rect(&mut fallback, 5), LayoutRect { x: 1, y: 1, width: 8, height: 2 });
    let output = fallback.commit_frame_with_options(FramePipelineOptions::new(20)).expect("cells");
    assert!(plain(&output).contains("FALLBACK"));
    assert!(!plain(&output).contains("RICH"));
}

#[test]
fn a_pending_graphics_frame_leaves_the_fallback_space_blank() {
    let mut fallback = scene(true);
    fallback.layout(viewport()).expect("fallback layout");
    let pending = FramePipelineOptions { graphics_pending: true, ..FramePipelineOptions::new(20) };
    let output = fallback.commit_frame_with_options(pending).expect("pending cells");
    assert!(!plain(&output).contains("FALLBACK"));
    // The same revision shows its fallback once the proof settles without graphics.
    let settled = fallback.commit_frame_with_options(FramePipelineOptions::new(20)).expect("cells");
    assert!(plain(&settled).contains("FALLBACK"));
}

#[test]
fn fallback_nodes_never_receive_hits() {
    let mut engine = scene(true);
    assert!(engine.is_cell_fallback_node(handle(5)).expect("container"));
    assert!(engine.is_cell_fallback_node(handle(6)).expect("descendant"));
    assert!(!engine.is_cell_fallback_node(handle(3)).expect("rich child"));
    let rect = InteractionRect::new(0, 0, 10, 4);
    engine
        .replace_hit_regions(&[
            HitRegion::new(handle(2), handle(2), rect),
            HitRegion::new(handle(6), handle(5), rect),
        ])
        .expect("hit map");
    assert_eq!(engine.hit_region_count(), 1);
    assert_eq!(engine.hit_test(1, 1).expect("hit").expect("parent").target(), handle(2));
    assert!(engine.capture_pointer(1, handle(6)).is_err());
}

#[test]
fn kitty_ownership_selects_fallback_only_after_actual_raster_admission() {
    for (profile, owns) in [
        (RasterPromotionProfile::conservative(), true),
        (RasterPromotionProfile::unsupported(), false),
    ] {
        let mut engine = scene(true);
        let layout = engine.layout(viewport()).expect("layout");
        let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
        let observed = |width, height| {
            PixelGeometryEvidence::observed(
                PixelDimensions::try_new(width, height).expect("dimensions"),
                generation.clone(),
            )
        };
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            observed(8, 16),
            observed(160, 128),
        )
        .expect("witness");
        let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("geometry")
            .expect("proved");
        let frame = engine
            .commit_frame_with_pixel_geometry_profile(
                FramePipelineOptions::new(20),
                geometry,
                profile,
            )
            .expect("frame");
        assert_eq!(!frame.graphics().placements().is_empty(), owns);
        assert_eq!(plain(&frame).contains("FALLBACK"), !owns);
        // No anchor from the fallback subtree may enter the pixel paint list.
        let fallback_order =
            layout.placements.all().iter().find(|p| p.id == 6).expect("fallback").source_order
                as u64;
        assert!(
            !frame
                .graphics()
                .paint()
                .expect("paint")
                .iter()
                .any(|node| node.stacking().order == fallback_order)
        );
    }
}

#[test]
fn invalid_markers_and_nesting_are_rejected_atomically() {
    for (mutations, message) in [
        (vec![property(6, "cellFallback", PropertyValue::Bool(true))], "child View"),
        (vec![property(4, "cellFallback", PropertyValue::Integer(1))], "boolean"),
        (
            vec![
                Mutation::CreateView { handle: handle(7), parent: handle(2) },
                property(7, "cellFallback", PropertyValue::Bool(true)),
            ],
            "at most one",
        ),
        (
            vec![
                Mutation::CreateView { handle: handle(7), parent: handle(5) },
                property(7, "cellFallback", PropertyValue::Bool(true)),
            ],
            "cannot nest",
        ),
        (vec![property(6, "overlay", PropertyValue::Bool(true))], "overlays"),
    ] {
        let mut engine = scene(true);
        let count = engine.node_count();
        let error = engine.apply_batch(&batch(mutations, 2)).expect_err("invalid fallback");
        assert!(error.to_string().contains(message), "{message}: {error}");
        assert_eq!(engine.node_count(), count);
        assert!(!engine.is_cell_fallback_node(handle(3)).expect("unchanged"));
    }
}

#[test]
fn a_fallback_is_checked_again_when_only_what_is_below_or_beside_it_changes() {
    let overlay = || {
        vec![
            Mutation::CreateText { handle: handle(900), parent: handle(5), text: text("late") },
            property(900, "overlay", PropertyValue::Bool(true)),
        ]
    };
    let mut engine = scene(true);
    let many = (10..800)
        .map(|id| Mutation::CreateView { handle: handle(id), parent: handle(4) })
        .collect();
    engine.apply_batch(&batch(many, 2)).expect("siblings");
    let error = engine.apply_batch(&batch(overlay(), 3)).expect_err("overlay in a fallback");
    assert!(error.to_string().contains("overlays"), "{error}");
    engine
        .apply_batch(&batch(vec![property(5, "cellFallback", PropertyValue::Bool(false))], 3))
        .expect("unmarked");
    engine.apply_batch(&batch(overlay(), 4)).expect("overlay outside a fallback");
    let error = engine
        .apply_batch(&batch(vec![property(5, "cellFallback", PropertyValue::Bool(true))], 5))
        .expect_err("marked around an overlay");
    assert!(error.to_string().contains("overlays"), "{error}");
}

#[test]
fn fallback_containers_and_descendants_are_inert_to_native_focus_geometry() {
    use sytui_engine::{FocusDirection, FocusGeometry, FocusQuery, FocusTarget};
    let mut engine = scene(true);
    let layout = engine.layout(viewport()).expect("layout");
    let targets: Vec<_> = [3, 4, 5, 6].into_iter().map(FocusTarget::new).collect();
    let query = FocusQuery::new(layout.placements.all(), &targets, 4, FocusDirection::Up);
    let candidates = FocusGeometry::candidates(&query).expect("focus candidates");
    assert!(candidates.iter().any(|candidate| candidate.id == 3));
    assert!(candidates.iter().all(|candidate| ![5, 6].contains(&candidate.id)));
    let fallback_source =
        FocusQuery::new(layout.placements.all(), &targets, 6, FocusDirection::Down);
    FocusGeometry::candidates(&fallback_source).unwrap_err();
}
