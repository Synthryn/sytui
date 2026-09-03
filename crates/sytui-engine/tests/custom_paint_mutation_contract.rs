#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CellOperation, Engine, FramePipelineOptions, LayoutViewport, PaintNode, PixelDimensions,
    PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    RendererBackendKind, RendererCapabilities, RendererInput, RendererNodeOutcome,
    plan_renderer_backend,
};
use sytui_protocol::{
    BoundedText, CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect,
    CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPoint, CustomPaintSemanticRole,
    CustomPaintSemantics, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
    PropertyValue, SessionId, TransactionId,
};

fn handle(session: u64, node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(session).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
}

fn custom_value(color: CustomPaintColor, damage: ClipRect) -> CustomPaintNodeValue {
    CustomPaintNodeValue::new(
        text("charts.sparkline"),
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 1 }),
                CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 3, y: 0 }),
            ],
            fill: color,
        },
        ClipRect::new(0, 0, 4, 2),
        Some(ClipRect::new(0, 0, 4, 2)),
        damage,
        CustomPaintSemantics {
            role: CustomPaintSemanticRole::Graphic,
            label: text("sparkline"),
            value: Some(text("42")),
            description: None,
        },
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
            color: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        })),
    )
    .expect("custom paint value")
}

fn batch(operations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn scene() -> (Engine, HostHandle) {
    let root = handle(1, 1, 1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(2),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("scene");
    (engine, root)
}

fn geometry(engine: &mut Engine) -> PixelGeometry {
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 2 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "custom-paint", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 32).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry")
}

#[test]
fn custom_paint_attach_replace_remove_is_atomic_and_invalidates_damage() {
    let (mut engine, root) = scene();
    let first = custom_value(
        CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        ClipRect::new(0, 0, 4, 2),
    );
    engine
        .apply_batch(&batch(vec![
            Mutation::SetCustomPaint { handle: root, value: Some(first.clone()) },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ]))
        .expect("attach");
    let snapshot = engine.node(root).expect("snapshot");
    assert_eq!(snapshot.custom_paint().map(|node| node.id().as_str()), Some("charts.sparkline"));
    assert!(snapshot.dirty().is_dirty_kind(sytui_engine::DirtyKind::Paint));
    let revision = engine.revision();

    let initial_geometry = geometry(&mut engine);
    let first_frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), initial_geometry)
        .expect("first graphics frame");
    let paint = first_frame.graphics().paint().expect("custom paint list");
    assert!(paint.nodes().iter().any(|node| matches!(node, PaintNode::Custom(_))));
    let capabilities = RendererCapabilities::cell_only(1);
    let backend = plan_renderer_backend(
        RendererBackendKind::Cell,
        &RendererInput::new(paint, first_frame.graphics(), &capabilities),
    )
    .expect("cell fallback plan");
    assert!(matches!(
        backend.node_result(0).expect("custom result").outcome(),
        RendererNodeOutcome::Cell
    ));
    assert!(matches!(backend.cell().nodes()[0].operation(), CellOperation::CustomFallback { .. }));

    let replacement = custom_value(
        CustomPaintColor { red: 4, green: 5, blue: 6, alpha: 255 },
        ClipRect::new(0, 0, 8, 4),
    );
    engine
        .apply_batch(&batch(vec![
            Mutation::SetCustomPaint { handle: root, value: Some(replacement) },
            Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
        ]))
        .expect("replace");
    assert!(engine.revision() > revision);
    let replacement_geometry = geometry(&mut engine);
    let replaced = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), replacement_geometry)
        .expect("replacement graphics frame");
    assert!(!replaced.graphics().damage().is_empty());

    engine
        .apply_batch(&batch(vec![
            Mutation::SetCustomPaint { handle: root, value: None },
            Mutation::Commit { transaction: TransactionId::new(4).expect("transaction") },
        ]))
        .expect("remove");
    assert!(engine.node(root).expect("snapshot").custom_paint().is_none());
    let removed_geometry = geometry(&mut engine);
    let removed = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), removed_geometry)
        .expect("removed graphics frame");
    assert!(!removed.graphics().damage().is_empty());

    let stale = batch(vec![
        Mutation::SetCustomPaint { handle: handle(1, 1, 2), value: Some(first) },
        Mutation::Commit { transaction: TransactionId::new(5).expect("transaction") },
    ]);
    assert!(engine.apply_batch(&stale).is_err());
    assert!(engine.node(root).expect("snapshot").custom_paint().is_none());
}

#[test]
fn conflicting_custom_registration_rejects_without_partial_state() {
    let (mut engine, root) = scene();
    let first = custom_value(
        CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        ClipRect::new(0, 0, 4, 2),
    );
    engine
        .apply_batch(&batch(vec![
            Mutation::SetCustomPaint { handle: root, value: Some(first.clone()) },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ]))
        .expect("attach");
    let conflicting = CustomPaintNodeValue {
        payload: CustomPaintPayload::Solid {
            color: CustomPaintColor { red: 9, green: 9, blue: 9, alpha: 255 },
        },
        ..first
    };
    let error = engine
        .apply_batch(&batch(vec![
            Mutation::SetCustomPaint { handle: root, value: Some(conflicting) },
            Mutation::SetStyle {
                handle: root,
                name: text("background"),
                value: PropertyValue::Text(text("red")),
            },
            Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
        ]))
        .expect_err("conflicting registration");
    assert!(error.message().contains("conflicting registration"));
    let snapshot = engine.node(root).expect("snapshot");
    assert_eq!(snapshot.custom_paint().map(|paint| paint.id().as_str()), Some("charts.sparkline"));
    assert!(matches!(
        snapshot.custom_paint().expect("paint").payload(),
        sytui_engine::CustomPaintPayload::Path { .. }
    ));
    assert!(!snapshot.styles().contains_key("background"));
}
