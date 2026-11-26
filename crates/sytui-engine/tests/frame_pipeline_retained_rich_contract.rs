#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Part of the `frame_pipeline_contract` contract, group `retained_rich`; shared fixtures live in `frame_pipeline_common`.

mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{
    CellRole, Engine, FramePipelineError, FramePipelineOptions, GraphicsBudget,
    GraphicsBudgetLimit, LayoutViewport, PaintNode, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
    TextRunError, UnicodeProfile, default_unicode_profile,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

#[test]
fn native_pipeline_handles_text_root_with_child_text() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text("") },
            Mutation::CreateText { handle: child, parent: root, text: text("before") },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
    let placement = layout.placements.iter().find(|placement| placement.id == 2).copied();
    assert_eq!(placement.map(|placement| placement.rect.width), Some(6));
    assert_eq!(placement.map(|placement| placement.visible), Some(true));
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("b"));

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: child, text: text("after") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("updated layout");
    let updated = engine.commit_frame(20).expect("updated frame");
    assert_eq!(updated.screen().text_at(0, 0), Some("a"));
    assert_eq!(updated.screen().text_at(0, 4), Some("r"));
}

#[test]
fn focused_empty_input_materializes_a_caret_at_content_origin() {
    let root = handle(1);
    let input = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(0)),
            style(input, "width", PropertyValue::Integer(8)),
            style(input, "padding", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("focused empty input batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("focused empty input applies");

    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("focused layout");
    let frame = engine.commit_frame(20).expect("focused empty input frame");
    let cursor = frame.composite().cursor().expect("focused empty input caret");
    assert_eq!(cursor.row(), 1);
    assert_eq!(cursor.column(), 1);
    assert!(cursor.visible());
}

fn focused_input_caret(value: &str, width: Option<i64>) -> Option<(usize, usize)> {
    let root = handle(1);
    let input = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateText { handle: input, parent: root, text: text(value) },
        property(input, "value", PropertyValue::Text(text(value))),
        property(input, "inputFocused", PropertyValue::Bool(true)),
        property(
            input,
            "inputCursor",
            PropertyValue::Integer(i64::try_from(value.len()).expect("len")),
        ),
    ];
    if let Some(width) = width {
        mutations.push(style(input, "width", PropertyValue::Integer(width)));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("caret batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("caret batch applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("caret layout");
    let frame = engine.commit_frame(20).expect("caret frame");
    let cell = frame.composite().cursor().map(|cursor| (cursor.row(), cursor.column()));
    assert_eq!(frame.diff().cursor(), cell, "cell route parks the hardware cursor on the caret");
    let mut kitty = FramePipelineOptions::new(20);
    kitty.ansi.caret_color = true;
    let kitty_frame = engine.commit_frame_with_options(kitty).expect("kitty caret frame");
    assert_eq!(
        kitty_frame.composite().cursor().map(|cursor| (cursor.row(), cursor.column())),
        cell,
        "kitty route places the same caret"
    );
    cell
}

#[test]
fn caret_at_the_end_of_the_text_is_placed_in_sized_and_content_sized_inputs() {
    assert_eq!(focused_input_caret("abcd", Some(8)), Some((0, 4)));
    assert_eq!(focused_input_caret("a\u{4e2d}", Some(8)), Some((0, 3)));
    assert_eq!(focused_input_caret("abcd", None), Some((0, 4)), "content-sized input");
    assert_eq!(focused_input_caret("ab\ncd", None), Some((1, 2)), "multiline last line");
    assert_eq!(focused_input_caret("", None), Some((0, 0)), "empty value");
}

#[test]
fn caret_after_text_that_fills_the_row_sits_on_the_last_column() {
    // The terminal has no column past its last; the caret is shown over the final character.
    assert_eq!(focused_input_caret(&"a".repeat(19), Some(20)), Some((0, 19)));
    assert_eq!(focused_input_caret(&"a".repeat(20), Some(20)), Some((0, 19)));
    assert_eq!(focused_input_caret(&"a".repeat(20), None), Some((0, 19)), "content-sized");
}

#[test]
fn blurred_empty_input_has_no_caret_and_nonempty_input_keeps_one_row() {
    let root = handle(1);
    let input = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(false)),
            style(input, "width", PropertyValue::Integer(8)),
            style(input, "padding", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("blurred empty input batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("blurred empty input applies");
    let empty_layout =
        engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("blurred empty input layout");
    let empty_height = empty_layout
        .placements
        .iter()
        .find(|placement| placement.id == input.node().get())
        .expect("blurred empty input placement")
        .rect
        .height;
    let empty_frame = engine.commit_frame(20).expect("blurred empty input frame");
    assert_eq!(empty_frame.composite().cursor(), None);

    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::SetText { handle: input, text: text("a") },
                    Mutation::SetProperty {
                        handle: input,
                        name: text("value"),
                        value: PropertyValue::Text(text("a")),
                    },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("nonempty input update"),
        )
        .expect("nonempty input applies");
    let nonempty_layout =
        engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("nonempty input layout");
    let nonempty_height = nonempty_layout
        .placements
        .iter()
        .find(|placement| placement.id == input.node().get())
        .expect("nonempty input placement")
        .rect
        .height;
    assert_eq!(empty_height, nonempty_height);
}

#[test]
fn fixed_height_padded_border_clips_text_and_matches_retained_paint() {
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            property(card, "text", PropertyValue::Text(text("abcdefghijkl"))),
            style(root, "width", PropertyValue::Integer(6)),
            style(root, "height", PropertyValue::Integer(4)),
            style(card, "width", PropertyValue::Integer(6)),
            style(card, "height", PropertyValue::Integer(4)),
            style(card, "padding", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "border", PropertyValue::Text(text("white"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 6, rows: 4 }).expect("layout");
    let cells = engine.commit_frame(6).expect("cell frame");
    assert_eq!(cells.screen().text_at(0, 0), None);
    assert_eq!(cells.screen().text_at(1, 1), Some("a"));
    assert_eq!(cells.screen().text_at(2, 1), Some("e"));
    assert_eq!(cells.screen().text_at(2, 4), Some("h"));
    assert_eq!(cells.screen().text_at(3, 1), None);
    assert_eq!(cells.screen().cell(3, 1).expect("bottom padding").role(), CellRole::Empty);
    assert_eq!(
        cells.screen().cell(3, 1).expect("bottom padding").style().id() & (5 << 33),
        5 << 33
    );
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(48, 64).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");

    let canonical = default_unicode_profile();
    let altered = UnicodeProfile { tab_size: canonical.tab_size + 1, ..canonical };
    let result = engine.commit_frame_with_pixel_geometry(
        FramePipelineOptions::new(6).with_profile(altered),
        geometry.clone(),
    );
    assert!(matches!(result, Err(FramePipelineError::Text(TextRunError::InvalidProfile))));
    assert_eq!(engine.render_cache_stats().hits, 0);

    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(6), geometry)
        .expect("frame");
    let nodes = frame.graphics().paint().expect("paint").iter().collect::<Vec<_>>();

    assert!(matches!(nodes.first(), Some(PaintNode::Rect(rect))
        if rect.bounds == sytui_engine::PaintRect::new(0, 0, 48, 64)));
    assert!(matches!(nodes.get(1), Some(PaintNode::Rect(edge))
        if edge.bounds == sytui_engine::PaintRect::new(0, 0, 48, 1)));
    assert!(matches!(nodes.last(), Some(PaintNode::NativeTextAnchor(text))
        if text.bounds == sytui_engine::PaintRect::new(8, 16, 32, 32)));
}

#[test]
fn retained_commit_derives_graphics_from_the_current_layout() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("paint") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(
                root,
                "shadow",
                typed_shadow(0, 0, 1, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(root, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry");

    let first = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry.clone())
        .expect("graphics frame");
    assert_eq!(first.graphics().revision(), first.revision());
    assert!(first.graphics().paint().is_some());
    assert_ne!(first.graphics().resources(), []);
    assert!(first.graphics().paint().is_some_and(|paint| {
        paint.native_text_sources().any(|(_, source)| source.copy() == "paint")
    }));
    assert_ne!(first.graphics().damage(), []);

    let second = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("unchanged graphics frame");
    assert_eq!(second.graphics().revision(), second.revision());
    assert_eq!(second.graphics().damage(), []);

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            style(root, "background", PropertyValue::Text(text("red"))),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("style update");
    engine.apply_batch(&update).expect("style update applies");
    let updated_layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        updated_layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let updated_geometry =
        PixelGeometry::from_observed(&updated_layout, Some(&witness), &generation)
            .expect("projection")
            .expect("geometry");
    let updated = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), updated_geometry)
        .expect("updated graphics frame");
    assert_ne!(updated.graphics().damage(), []);
}

/// A 4x2 panel with a translucent gradient, a shadow, a radius and half opacity.
fn rich_panel_batch() -> MutationBatch {
    let root = handle(1);
    let panel = handle(2);
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: panel, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(panel, "width", PropertyValue::Integer(4)),
            style(panel, "height", PropertyValue::Integer(2)),
            style(panel, "background", PropertyValue::Text(text("blue"))),
            style(panel, "radius", PropertyValue::Integer(4)),
            style(
                panel,
                "gradient",
                typed_gradient(&[
                    (
                        0,
                        sytui_protocol::StylePaintColor::Rgba {
                            red: 255,
                            green: 0,
                            blue: 0,
                            alpha: 128,
                        },
                    ),
                    (
                        10000,
                        sytui_protocol::StylePaintColor::Rgba {
                            red: 0,
                            green: 0,
                            blue: 255,
                            alpha: 128,
                        },
                    ),
                ]),
            ),
            style(
                panel,
                "shadow",
                typed_shadow(1, 1, 1, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(panel, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: panel },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("rich paint batch")
}

#[test]
fn retained_rich_paint_without_text_reaches_bounded_raster_and_stable_cells() {
    let batch = rich_panel_batch();

    let mut graphics_engine = Engine::new();
    graphics_engine.apply_batch(&batch).expect("rich paint batch applies");
    let layout =
        graphics_engine.layout(LayoutViewport { columns: 4, rows: 2 }).expect("rich paint layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 32).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = graphics_engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("rich graphics frame");
    let paint = frame.graphics().paint().expect("retained paint");
    assert!(paint.iter().any(|node| matches!(node, PaintNode::ClipChain(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::Gradient(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::Shadow(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::OpacityGroup(_))));
    assert_eq!(frame.graphics().resources().len(), 1);
    let resource = frame.graphics().resources().first().expect("rich resource");
    // The 34-pixel shadow extent is padded to whole 8x16 cells so Kitty shows
    // the surface without scaling it.
    assert_eq!((resource.width(), resource.height()), (40, 48));
    let sample = |x: usize, y: usize| {
        let index = (y * usize::try_from(resource.width()).expect("width") + x) * 4;
        &resource.rgba()[index..index + 4]
    };
    assert_eq!(sample(0, 0), [0, 0, 0, 0]);
    // The antialiased rounded corner keeps partial, red-leaning coverage.
    let corner = sample(1, 1);
    assert!(corner[3] > 0 && corner[3] < 128 && corner[0] > corner[2], "{corner:?}");
    // The box's own paint only: an outer shadow is clipped out of the box it belongs to.
    assert_eq!(sample(16, 16), [120, 0, 135, 64]);
    // The (1, 1) shadow shows past the rounded corner it is not clipped by.
    let shadow_corner = sample(31, 31);
    assert!(shadow_corner[..3] == [0, 0, 0] && shadow_corner[3] > 0, "{shadow_corner:?}");
    assert!(
        frame
            .graphics()
            .resources()
            .iter()
            .flat_map(|resource| resource.rgba().as_chunks::<4>().0)
            .any(|pixel| pixel[3] != 0)
    );
    assert_ne!(frame.graphics().damage(), []);

    let mut cell_engine = Engine::new();
    cell_engine.apply_batch(&batch).expect("cell batch applies");
    lay_out(&mut cell_engine, 4, 1);
    let cell_frame = cell_engine.commit_frame(4).expect("cell output shows the group unfaded");
    assert_eq!(cell_frame.warnings().len(), 1, "{:?}", cell_frame.warnings());
    assert!(frame.warnings().is_empty(), "the raster layer composites its own group");
}

fn thin_groups_frame(budget: GraphicsBudget) -> sytui_engine::CommittedFrame {
    let root = handle(1);
    let left = handle(2);
    let right = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: left, parent: root },
            Mutation::CreateView { handle: right, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(16)),
            style(root, "height", PropertyValue::Integer(1)),
            style(left, "width", PropertyValue::Integer(8)),
            style(left, "height", PropertyValue::Integer(1)),
            style(left, "background", PropertyValue::Text(text("red"))),
            style(left, "radius", PropertyValue::Integer(4)),
            style(
                left,
                "shadow",
                typed_shadow(0, 0, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(right, "width", PropertyValue::Integer(8)),
            style(right, "height", PropertyValue::Integer(1)),
            style(right, "background", PropertyValue::Text(text("blue"))),
            style(right, "radius", PropertyValue::Integer(4)),
            style(
                right,
                "shadow",
                typed_shadow(0, 0, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: left },
            Mutation::Append { parent: root, child: right },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("thin rich paint batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("thin rich paint batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: 16, rows: 1 }).expect("thin rich paint layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(1, 4).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(16, 4).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(16),
            geometry,
            RasterPromotionProfile::conservative(),
            budget,
        )
        .expect("cell-safe budget fallback")
}

#[test]
fn retained_rich_raster_budget_sheds_the_largest_thin_group_before_allocation() {
    // The two rounded boxes rasterize to a 480-byte body surface and two 128-byte corner
    // surfaces. Together they exceed the 700-byte decoded budget; the body is shed to cells
    // before it is allocated and the corner surfaces keep their graphics.
    let roomy = GraphicsBudget::with_bounds(1_000_000, 4_096, 16, 12, 192, 64, 64, 64, 1)
        .expect("roomy budget");
    let full = thin_groups_frame(roomy);
    let full_bytes: Vec<usize> = full
        .graphics()
        .resources()
        .iter()
        .map(sytui_engine::GraphicsFrameResource::byte_len)
        .collect();
    assert_eq!(full_bytes, [480, 128, 128]);
    let budget = GraphicsBudget::with_bounds(700, 4_096, 16, 12, 192, 4, 4, 4, 1)
        .expect("thin group budget");
    let frame = thin_groups_frame(budget);
    assert!(!frame.graphics().is_cell_only_fallback(), "{:?}", frame.graphics().fallback_error());
    let bytes: Vec<usize> = frame
        .graphics()
        .resources()
        .iter()
        .map(sytui_engine::GraphicsFrameResource::byte_len)
        .collect();
    assert_eq!(bytes, [128, 128]);
}

#[test]
fn retained_rich_raster_budget_rejects_a_frame_whose_corner_surfaces_do_not_fit() {
    let budget =
        GraphicsBudget::with_bounds(16, 4_096, 16, 12, 192, 4, 4, 4, 1).expect("thin group budget");
    let frame = thin_groups_frame(budget);
    assert!(frame.graphics().is_cell_only_fallback());
    assert_eq!(frame.graphics().resources(), []);
    assert_eq!(frame.graphics().surface_count(), 0);
    assert_eq!(
        frame.graphics().fallback_error().expect("budget diagnostic").budget_limit(),
        Some(GraphicsBudgetLimit::DecodedBytes)
    );
}

#[test]
fn retained_nested_opacity_composites_children_before_outer_group_alpha() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "background", PropertyValue::Text(text("red"))),
            style(root, "opacity", PropertyValue::Integer(128)),
            style(child, "width", PropertyValue::Integer(4)),
            style(child, "height", PropertyValue::Integer(4)),
            style(child, "background", PropertyValue::Text(text("blue"))),
            style(child, "radius", PropertyValue::Integer(8)),
            style(child, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("nested opacity batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("nested opacity batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: 4, rows: 4 }).expect("nested opacity layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 8).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 32).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("nested opacity frame");
    assert_eq!(frame.graphics().resources().len(), 1);
    let resource = frame.graphics().resources().first().expect("nested opacity resource");
    let index = (16 * usize::try_from(resource.width()).expect("width") + 16) * 4;
    assert_eq!(&resource.rgba()[index..index + 4], [120, 82, 126, 128]);
    assert_eq!(&resource.rgba()[0..4], [205, 50, 50, 128]);
}

#[test]
fn cell_frame_samples_a_gradient_per_cell() {
    let root = handle(1);
    let banner = handle(2);
    let rgba =
        |red, green, blue| sytui_protocol::StylePaintColor::Rgba { red, green, blue, alpha: 255 };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: banner, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(banner, "width", PropertyValue::Integer(4)),
            style(banner, "height", PropertyValue::Integer(1)),
            // Hosts always send a background; the default one defers to the gradient.
            style(banner, "background", PropertyValue::Text(text("default"))),
            style(
                banner,
                "gradient",
                typed_gradient(&[
                    (0, rgba(67, 56, 202)),
                    (5_000, rgba(124, 58, 237)),
                    (10_000, rgba(14, 165, 233)),
                ]),
            ),
            Mutation::Append { parent: root, child: banner },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("gradient batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("gradient batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let frame = engine.commit_frame_with_options(FramePipelineOptions::new(4)).expect("cell frame");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes()).into_owned();
    // Each cell takes the gradient color at its center, with the line running
    // from the first cell to the last: t = 1/6, 1/2, 5/6 and (past the end) 1.
    for color in ["86;57;214", "124;58;237", "51;129;234", "14;165;233"] {
        assert!(ansi.contains(&format!("48;2;{color}m")), "{color} in {ansi:?}");
    }
}

#[test]
fn kitty_cell_layer_leaves_rounded_corners_to_graphics() {
    // A rounded surface keeps its color in graphics so ANSI does not square
    // off the corners, but clears underlying glyphs with a default-style blank.
    // The same scene keeps its color when cells are the only output.
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(8)),
            Mutation::Append { parent: root, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("card batch");
    let mut cells = Engine::new();
    cells.apply_batch(&batch).expect("card batch applies");
    cells.layout(LayoutViewport { columns: 4, rows: 2 }).expect("cell layout");
    let cell_frame =
        cells.commit_frame_with_options(FramePipelineOptions::new(4)).expect("cell frame");
    assert_ne!(cell_frame.screen().cell(0, 0).expect("corner cell").style().id(), 0);

    let frame = commit_kitty_frame(&batch, 4, 2);
    assert_eq!(frame.graphics().resources().len(), 4, "one surface per corner cell");
    assert_eq!(frame.screen().cell(0, 0).expect("corner cell").style().id(), 1 << 63);
    assert_ne!(
        frame.screen().cell(0, 1).expect("edge cell").style().id(),
        1 << 63,
        "cells fill the card between its corners"
    );
}

fn styled_caret_engine() -> Engine {
    let root = handle(1);
    let input = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("ab") },
            property(input, "value", PropertyValue::Text(text("ab"))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(1)),
            style(input, "width", PropertyValue::Integer(8)),
            style(input, "caret-color", PropertyValue::Text(text("truecolor:ff8800"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("caret color batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("caret color applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("caret color layout");
    engine
}

#[test]
fn styled_caret_color_reaches_the_frame_diff_and_only_kitty_routes_emit_it() {
    let mut kitty = FramePipelineOptions::new(20);
    kitty.ansi.caret_color = true;
    let frame = styled_caret_engine().commit_frame_with_options(kitty).expect("kitty caret frame");
    assert_eq!(
        frame.composite().cursor().and_then(sytui_engine::CursorLocation::color),
        Some([0xff, 0x88, 0x00])
    );
    assert_eq!(frame.diff().cursor(), Some((0, 1)));
    assert!(frame.ansi().as_str().contains("\x1b[?25h\x1b]12;#ff8800\x1b\\"), "{:?}", frame.ansi());

    let cell = styled_caret_engine().commit_frame(20).expect("cell caret frame");
    assert!(cell.ansi().as_str().contains("\x1b[?25h"), "{:?}", cell.ansi());
    assert!(!cell.ansi().as_str().contains("\x1b]12;"), "{:?}", cell.ansi());
}
