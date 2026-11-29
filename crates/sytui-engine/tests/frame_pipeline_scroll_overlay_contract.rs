#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Part of the `frame_pipeline_contract` contract, group `scroll_overlay`; shared fixtures live in `frame_pipeline_common`.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{
    AnsiEncodeOptions, CellRole, Engine, EngineErrorKind, FramePipelineError, FramePipelineOptions,
    LayoutErrorKind, LayoutOverlay, LayoutRect, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

#[test]
fn native_pipeline_fills_styled_container_padding_without_losing_text_color() {
    let root = handle(1);
    let card = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            Mutation::CreateText { handle: text_node, parent: card, text: text("card") },
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(4)),
            style(card, "width", PropertyValue::Integer(8)),
            style(card, "height", PropertyValue::Integer(4)),
            style(card, "padding", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("truecolor:eeeeee"))),
            style(text_node, "foreground", PropertyValue::Text(text("ansi256:7"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 8, rows: 4 }).expect("layout");

    let frame = engine.commit_frame(8).expect("frame");
    let background_mask = 0x1ff_ffff_u64 << 33;
    let background = ((1_u64 << 24) | 0x00ee_eeee) << 33;
    let wrong_background = ((1_u64 << 24) | 0x00ff_ffff) << 33;
    let foreground = 24_u64 << 8;
    for (index, cell) in frame.screen().cells().iter().enumerate() {
        assert_eq!(cell.style().id() & background_mask, background, "cell {index}");
    }
    let text_cell = frame.screen().cell(1, 1).expect("card text cell");
    assert_eq!(text_cell.style().id() & foreground, foreground);
    let top_padding = frame.screen().cell(0, 0).expect("top padding");
    assert_eq!(top_padding.role(), CellRole::Empty);
    assert_ne!(top_padding.style().id() & background_mask, wrong_background);
    assert_eq!(frame.screen().cell(3, 7).expect("bottom padding").role(), CellRole::Empty);
}

#[test]
fn cell_opacity_composites_against_the_authored_root_backdrop() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("truecolor:2472c8"))),
            style(child, "width", PropertyValue::Integer(2)),
            style(child, "height", PropertyValue::Integer(1)),
            style(child, "background", PropertyValue::Text(text("truecolor:cd3131"))),
            style(child, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let frame = engine.commit_frame(4).expect("opacity over a known backdrop is composited");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes()).into_owned();
    // 0x2472c8 = (36, 114, 200) behind 0xcd3131 = (205, 49, 49) at 128/255:
    // channel = (over * 128 + under * 127 + 127) / 255 = (121, 81, 124).
    assert!(ansi.contains("48;2;121;81;124m"), "{ansi:?}");
    assert!(ansi.contains("48;2;36;114;200m"), "uncovered root cells keep the backdrop: {ansi:?}");
    assert!(!ansi.contains("48;2;205;49;49m"), "the translucent fill is never shown opaque");
}

#[test]
fn unrelated_raster_resource_does_not_cover_an_opacity_text_group() {
    let root = handle(1);
    let text_node = handle(2);
    let graphic = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("cell") },
            Mutation::CreateView { handle: graphic, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(2)),
            style(text_node, "width", PropertyValue::Integer(4)),
            style(text_node, "height", PropertyValue::Integer(2)),
            style(graphic, "width", PropertyValue::Integer(4)),
            style(graphic, "height", PropertyValue::Integer(2)),
            style(graphic, "background", PropertyValue::Text(text("blue"))),
            style(graphic, "radius", PropertyValue::Integer(1)),
            style(graphic, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Append { parent: root, child: graphic },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("unrelated raster batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("unrelated raster batch applies");
    let make_geometry = |engine: &mut Engine| {
        let layout = engine.layout(LayoutViewport { columns: 8, rows: 2 }).expect("layout");
        let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(
                PixelDimensions::try_new(8, 16).expect("cell"),
                generation.clone(),
            ),
            PixelGeometryEvidence::observed(
                PixelDimensions::try_new(64, 32).expect("window"),
                generation.clone(),
            ),
        )
        .expect("geometry witness");
        PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("pixel geometry")
            .expect("observed geometry")
    };
    let baseline_geometry = make_geometry(&mut engine);
    let baseline = engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(8),
            baseline_geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("unrelated shape rasterizes");
    assert_ne!(baseline.graphics().resources(), []);

    let opacity = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            style(text_node, "opacity", PropertyValue::Integer(128)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("opacity update");
    engine.apply_batch(&opacity).expect("opacity update applies");
    let opacity_geometry = make_geometry(&mut engine);
    let frame = engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(8),
            opacity_geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("an uncovered cell text opacity group commits unfaded");
    // The unrelated raster surface does not cover the text group, so the
    // cells draw it as authored and report that they could not fade it.
    assert_eq!(frame.screen().text_at(0, 0), Some("c"));
    let [warning] = frame.warnings() else { panic!("{:?}", frame.warnings()) };
    assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
}

#[test]
fn native_pipeline_intersects_text_with_an_ancestor_clip() {
    let root = handle(1);
    let child = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::CreateText { handle: text_node, parent: child, text: text("abcdefgh") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("clip"))),
            style(child, "width", PropertyValue::Integer(8)),
            style(child, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let text_placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == text_node.node().get())
        .copied()
        .expect("text placement");
    assert_eq!(
        text_placement.clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 4, height: 1 })
    );

    let frame = engine.commit_frame(4).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("a"));
    assert_eq!(frame.screen().text_at(0, 3), Some("d"));
    assert_eq!(frame.screen().text_at(0, 4), None);
}

#[test]
fn native_pipeline_applies_app_scroll_to_text_and_clears_the_previous_position() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("abcdef") },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(text_node, "width", PropertyValue::Integer(6)),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("scroll layout");
    let text_placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == text_node.node().get())
        .copied()
        .expect("scrolled text placement");
    assert_eq!(text_placement.rect.x, -2);
    assert_eq!(text_placement.clipped_rect, Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 }));

    let scrolled = engine.commit_frame(4).expect("scrolled frame");
    assert_eq!(scrolled.screen().text_at(0, 0), Some("c"));
    assert_eq!(scrolled.screen().text_at(0, 3), Some("f"));

    let reset = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            property(root, "offsetColumn", PropertyValue::Integer(0)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("reset batch");
    engine.apply_batch(&reset).expect("reset applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("reset layout");
    let reset_frame = engine.commit_frame(4).expect("reset frame");
    assert_eq!(reset_frame.screen().text_at(0, 0), Some("a"));
    assert_eq!(reset_frame.screen().text_at(0, 3), Some("d"));
}

#[test]
fn native_pipeline_composes_nested_scroll_offsets_once() {
    let root = handle(1);
    let inner = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: inner, parent: root },
            Mutation::CreateText { handle: text_node, parent: inner, text: text("abcdefgh") },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(inner, "direction", PropertyValue::Text(text("row"))),
            style(inner, "width", PropertyValue::Integer(6)),
            style(inner, "height", PropertyValue::Integer(1)),
            style(inner, "overflow", PropertyValue::Text(text("scroll"))),
            style(text_node, "width", PropertyValue::Integer(8)),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            property(inner, "offsetColumn", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("nested layout");

    assert_eq!(
        layout
            .placements
            .iter()
            .find(|placement| placement.id == inner.node().get())
            .map(|placement| placement.rect.x),
        Some(-2),
    );
    assert_eq!(
        layout
            .placements
            .iter()
            .find(|placement| placement.id == text_node.node().get())
            .map(|placement| placement.rect.x),
        Some(-3),
    );

    let frame = engine.commit_frame(4).expect("nested frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("d"));
    assert_eq!(frame.screen().text_at(0, 3), Some("g"));
}

#[test]
fn native_pipeline_clips_scrolled_nested_backgrounds_to_the_viewport() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(child, "width", PropertyValue::Integer(6)),
            style(child, "height", PropertyValue::Integer(1)),
            style(child, "background", PropertyValue::Text(text("red"))),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 2 }).expect("layout");

    let frame = engine.commit_frame(4).expect("frame");
    let blue = 5_u64 << 33;
    let red = 2_u64 << 33;
    for column in 0..4 {
        assert_eq!(frame.screen().cell(0, column).expect("child").style().id() & red, red);
        assert_eq!(frame.screen().cell(1, column).expect("root").style().id() & blue, blue);
    }
}

#[test]
fn native_pipeline_does_not_materialize_invisible_layout_placements() {
    let root = handle(1);
    let view = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            property(view, "text", PropertyValue::Text(text("hidden"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(view, "width", PropertyValue::Integer(0)),
            style(view, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == view.node().get())
        .copied()
        .expect("invisible view placement");
    assert!(!placement.visible);

    let frame = engine.commit_frame(4).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), None);
}

#[test]
fn native_pipeline_paints_explicit_overlay_source_with_solved_clip_and_order() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            property(owner, "text", PropertyValue::Text(text("OVER"))),
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(4)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine
        .layout_with_overlays(
            LayoutViewport { columns: 8, rows: 1 },
            vec![
                LayoutOverlay::rectangle(
                    90,
                    owner.node().get(),
                    sytui_engine::LayoutRect { x: 2, y: 0, width: 4, height: 1 },
                    1,
                    false,
                ),
                LayoutOverlay::rectangle(
                    91,
                    owner.node().get(),
                    sytui_engine::LayoutRect { x: 3, y: 0, width: 4, height: 1 },
                    2,
                    true,
                ),
            ],
        )
        .expect("overlay layout");
    let first = layout
        .placements
        .iter()
        .find(|placement| placement.id == 90)
        .copied()
        .expect("first overlay placement");
    let second = layout
        .placements
        .iter()
        .find(|placement| placement.id == 91)
        .copied()
        .expect("second overlay placement");
    assert_eq!(first.paint_source_id(), Some(owner.node().get()));
    assert_eq!(first.clipped_rect, Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 }));
    assert_eq!(second.clipped_rect, Some(LayoutRect { x: 3, y: 0, width: 1, height: 1 }));
    assert!(second.source_order > first.source_order);
    assert_eq!(second.z_index, 2);

    let frame = engine.commit_frame(8).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("O"));
    assert_eq!(frame.screen().text_at(0, 1), Some("V"));
    assert_eq!(frame.screen().text_at(0, 2), Some("O"));
    assert_eq!(frame.screen().text_at(0, 3), Some("O"));
    assert_eq!(frame.screen().text_at(0, 4), Some("E"));
    assert_eq!(frame.screen().text_at(0, 5), Some("R"));
    assert_eq!(frame.screen().text_at(0, 6), None);
}

#[test]
fn layout_with_overlays_rejects_nonretained_owner_before_cache_mutation() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(8)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 8, rows: 1 }).expect("initial layout");
    let before = engine.layout_work_stats();

    for owner_id in [99, u64::MAX] {
        let error = engine
            .layout_with_overlays(
                LayoutViewport { columns: 8, rows: 1 },
                vec![LayoutOverlay::rectangle(
                    90,
                    owner_id,
                    sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                    0,
                    true,
                )],
            )
            .expect_err("an overlay owner must be a current retained node");
        assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
        assert_eq!(engine.layout_work_stats(), before);
    }

    let frame = engine.commit_frame(8).expect("cached layout remains usable");
    assert_eq!(frame.screen().columns(), 8);
}

#[test]
fn repeated_overlay_sources_are_cached_and_row_bounded() {
    let root = handle(1);
    let owner = handle(2);
    // Rows of one letter: breaking a longer word in a one-column box adds a newline, which
    // would carry text sized exactly at the limit over it.
    let mut source = "x\n".repeat(usize::try_from(MAX_TEXT_BYTES).expect("text limit") / 2 - 1);
    source.push('x');
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES - 1)
        .map(|index| {
            LayoutOverlay::rectangle(
                100 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 1 }, overlays)
        .expect("bounded repeated overlays should solve");
    let frame = engine.commit_frame(20).expect("bounded repeated overlays should paint");
    assert_eq!(frame.screen().text_at(0, 0), Some("x"));
}

#[test]
fn repeated_overlay_max_text_grapheme_does_not_amplify_payload() {
    let root = handle(1);
    let owner = handle(2);
    let mut source = String::with_capacity(usize::try_from(MAX_TEXT_BYTES).expect("text limit"));
    source.push('a');
    source.extend(std::iter::repeat_n(
        '\u{301}',
        (usize::try_from(MAX_TEXT_BYTES).expect("text limit") - 1) / 2,
    ));
    assert_eq!(source.len(), usize::try_from(MAX_TEXT_BYTES).expect("text limit") - 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES - 1)
        .map(|index| {
            LayoutOverlay::rectangle(
                20_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 1 }, overlays)
        .expect("bounded repeated overlays should solve");

    let frame = engine
        .commit_frame_with_options(FramePipelineOptions {
            columns: 20,
            profile: sytui_engine::default_unicode_profile(),
            ansi: AnsiEncodeOptions {
                maximum_bytes: usize::try_from(MAX_TEXT_BYTES)
                    .expect("text limit")
                    .saturating_add(1_024),
                ..AnsiEncodeOptions::default()
            },
            selection: None,
            graphics_pending: false,
        })
        .expect("bounded repeated overlays should paint");
    assert_eq!(frame.screen().text_at(0, 0).map(str::len), Some(source.len()));
}

#[test]
fn unique_overlay_frames_are_bounded_by_resident_bytes() {
    let root = handle(1);
    let owner = handle(2);
    let mut source = "x\n".repeat(usize::try_from(MAX_TEXT_BYTES).expect("text limit") / 2 - 1);
    source.push_str("xx");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(1_400)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1_400)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..1_400_usize)
        .map(|index| {
            LayoutOverlay::rectangle(
                10_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect {
                    x: 0,
                    y: 0,
                    width: u32::try_from(index + 1).expect("overlay width"),
                    height: 1,
                },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 1_400, rows: 1 }, overlays)
        .expect("overlay geometry should be admitted before painting");

    let error =
        engine.commit_frame(1_400).expect_err("unique overlay frame residency must be bounded");
    assert!(matches!(error, FramePipelineError::Engine(ref engine_error)
        if engine_error.kind() == EngineErrorKind::InvalidInput
            && engine_error.message().contains("overlay paint resident bytes")));
}

#[test]
fn overlay_surface_cell_budget_is_checked_before_materialization() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            property(owner, "text", PropertyValue::Text(text("paint"))),
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(20)),
            style(owner, "width", PropertyValue::Integer(20)),
            style(owner, "height", PropertyValue::Integer(20)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES)
        .map(|index| {
            LayoutOverlay::rectangle(
                1_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 20, height: 20 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 20 }, overlays)
        .expect("overlay geometry should be admitted before painting");

    let error = engine.commit_frame(20).expect_err("aggregate overlay paint cells must be bounded");
    assert!(matches!(error, FramePipelineError::Engine(ref engine_error)
        if engine_error.kind() == EngineErrorKind::InvalidInput
            && engine_error.message().contains("overlay paint cells")));
}
