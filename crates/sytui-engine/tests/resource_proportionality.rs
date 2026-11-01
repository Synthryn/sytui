#![expect(
    clippy::expect_used,
    reason = "The integrated proof uses immediate-failure fixture assertions."
)]

use sytui_engine::{
    Engine, GraphicsEvictionManager, GraphicsEvictionPolicy, GraphicsFramePlacement,
    GraphicsFramePlan, GraphicsFrameResource, LayoutViewport, LayoutWorkStats, PaintRect,
    PaintResourceRef, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RenderCacheStats, Runtime,
    RuntimeSessionOptions,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const VIEWPORT_COLUMNS: u32 = 24;
const VIEWPORT_ROWS: u32 = 8;
const LOGICAL_ROWS: u32 = 48;
const OFFSCREEN_LOGICAL_ROWS: u32 = 4_800;
const VISIBLE_ROWS: usize = 8;
const RESOURCE_WINDOW: usize = 4;
const RESOURCE_GRACE: usize = 2;
const MAX_IDLE_OUTPUT_BYTES: usize = 0;
const MAX_LOCALIZED_DIFF_OPERATIONS: usize = 4;
const MAX_LOCALIZED_DAMAGE_REGIONS: usize = 2;
const MAX_CACHED_MOVEMENT_SOLVED_NODES: usize = VISIBLE_ROWS + 16;
const MAX_RESIDENT_RESOURCES: usize = RESOURCE_WINDOW + RESOURCE_GRACE;
const MAX_VISIBLE_LIST_WORK: usize = VISIBLE_ROWS;
const MAX_STARTUP_OUTPUT_BYTES: usize = 16 * 1024;

struct SceneWork {
    cache: RenderCacheStats,
    layout: LayoutWorkStats,
    materialized_rows: usize,
}

fn handle(session: SessionId, node: u64) -> HostHandle {
    HostHandle::new(
        session,
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

fn resource_budget() -> sytui_engine::GraphicsBudget {
    sytui_engine::GraphicsBudget::with_bounds(16, 64, 4, 4, 16, 8, 8, 8, 1)
        .expect("resource budget")
}

fn scene_batch(session: SessionId, logical_rows: u32, transaction: u64) -> MutationBatch {
    let root = handle(session, 1);
    let list = handle(session, 2);
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: list, parent: root },
        style(root, "direction", PropertyValue::Text(text("column"))),
        style(root, "width", PropertyValue::Integer(i64::from(VIEWPORT_COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(VIEWPORT_ROWS))),
        style(root, "background", PropertyValue::Text(text("blue"))),
        style(
            root,
            "shadow",
            PropertyValue::Shadow(Some(
                sytui_protocol::StyleShadowValue::new(
                    0,
                    0,
                    1,
                    0,
                    sytui_protocol::StylePaintColor::Ansi16(0),
                )
                .expect("shadow"),
            )),
        ),
        style(list, "direction", PropertyValue::Text(text("column"))),
        style(list, "width", PropertyValue::Integer(i64::from(VIEWPORT_COLUMNS))),
        style(list, "height", PropertyValue::Integer(i64::from(logical_rows))),
        style(list, "overflow", PropertyValue::Text(text("scroll"))),
    ];
    for index in 0..VISIBLE_ROWS {
        let node = handle(session, 3 + u64::try_from(index).expect("row handle"));
        operations.push(Mutation::CreateText {
            handle: node,
            parent: list,
            text: text(&format!("row {index}")),
        });
    }
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("scene batch")
}

fn materialized_scene_work(logical_rows: u32) -> SceneWork {
    let session = SessionId::new(1).expect("session");
    let mut engine = Engine::new();
    engine.apply_batch(&scene_batch(session, logical_rows, 1)).expect("materialized scene");
    let viewport = LayoutViewport { columns: VIEWPORT_COLUMNS, rows: VIEWPORT_ROWS };
    let layout = engine.layout(viewport).expect("materialized layout");
    let materialized_rows = layout
        .placements
        .iter()
        .filter(|placement| placement.visible && placement.owner_id == Some(2))
        .count();
    engine
        .commit_frame(u16::try_from(VIEWPORT_COLUMNS).expect("columns"))
        .expect("materialized frame");
    engine
        .commit_frame(u16::try_from(VIEWPORT_COLUMNS).expect("columns"))
        .expect("cached materialized frame");
    SceneWork {
        cache: engine.render_cache_stats(),
        layout: engine.layout_work_stats(),
        materialized_rows,
    }
}

fn resource_plan(offset: usize, revision: u64) -> GraphicsFramePlan {
    let mut plan = GraphicsFramePlan::empty_with_budget(resource_budget())
        .expect("graphics plan")
        .with_revision(revision);
    for index in offset..offset + RESOURCE_WINDOW {
        let resource = PaintResourceRef::image(u64::try_from(index + 1).expect("resource ID"), 1)
            .expect("resource reference");
        let surface = GraphicsFrameResource::new(
            resource,
            1,
            1,
            [u8::try_from(index).expect("resource color"), 0, 0, 255],
        )
        .expect("resource surface");
        plan.push_resource(surface).expect("resource admission");
        plan.push_placement(GraphicsFramePlacement::new(
            u64::try_from(index + 1).expect("placement ID"),
            resource,
            PaintRect::new(i32::try_from(index).expect("placement column"), 0, 1, 1),
        ))
        .expect("placement admission");
    }
    plan
}

fn acknowledge_cleanup(manager: &mut GraphicsEvictionManager) {
    let result = manager.pending_result().cloned().expect("pending cleanup");
    for deletion in result.terminal_deletions() {
        manager
            .acknowledge_terminal_deletion(result.token(), deletion.id())
            .expect("terminal acknowledgement");
    }
    for reclaim in result.resource_reclaims() {
        manager
            .acknowledge_resource_reclaim(result.token(), reclaim.resource())
            .expect("resource acknowledgement");
    }
    manager.commit_reconcile().expect("cleanup commit");
}

fn geometry(layout: &sytui_engine::LayoutResult) -> PixelGeometry {
    let generation = PixelGeometryGeneration::new(1, "resource-proof", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window =
        PixelDimensions::try_new(VIEWPORT_COLUMNS * cell.width(), VIEWPORT_ROWS * cell.height())
            .expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("geometry witness");
    PixelGeometry::from_observed(layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry")
}

fn assert_startup_output(logical_rows: u32) {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("runtime domain");
    let session = runtime
        .create_session_with_options(
            domain,
            RuntimeSessionOptions::new(u16::try_from(VIEWPORT_COLUMNS).expect("columns"))
                .with_rows(u16::try_from(VIEWPORT_ROWS).expect("rows")),
        )
        .expect("runtime session");
    let session_id = runtime.session_id(session).expect("runtime session ID");
    let startup = runtime
        .submit_batch(session, &scene_batch(session_id, logical_rows, 1))
        .expect("startup scene");
    let event = runtime
        .drain_events(session, 1)
        .expect("startup event drain")
        .pop()
        .expect("startup event");
    let startup_output = runtime.drain_output(session, usize::MAX).expect("startup output drain");
    assert!(startup.accepted);
    assert_eq!(event.frame().output_bytes(), startup_output.len());
    assert!(startup_output.len() <= MAX_STARTUP_OUTPUT_BYTES);
}

#[test]
fn representative_scene_has_bounded_output_and_resources() {
    let mut engine = Engine::new();
    let engine_session = SessionId::new(1).expect("session");
    engine.apply_batch(&scene_batch(engine_session, LOGICAL_ROWS, 1)).expect("initial scene");
    let viewport = LayoutViewport { columns: VIEWPORT_COLUMNS, rows: VIEWPORT_ROWS };
    let layout = engine.layout(viewport).expect("initial layout");
    let first = engine
        .commit_frame_with_pixel_geometry(
            sytui_engine::FramePipelineOptions::new(
                u16::try_from(VIEWPORT_COLUMNS).expect("columns"),
            ),
            geometry(&layout),
        )
        .expect("initial frame");
    let idle = engine
        .commit_frame_with_pixel_geometry(
            sytui_engine::FramePipelineOptions::new(
                u16::try_from(VIEWPORT_COLUMNS).expect("columns"),
            ),
            geometry(&layout),
        )
        .expect("idle frame");

    assert!(!first.graphics().resources().is_empty());
    assert!(idle.is_noop());
    assert_eq!(idle.ansi().bytes().len(), MAX_IDLE_OUTPUT_BYTES);
    assert!(idle.graphics().damage().is_empty());
    assert!(first.graphics().damage().len() <= MAX_LOCALIZED_DAMAGE_REGIONS);
    assert_eq!(engine.render_cache_stats().hits, 1);

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(engine_session, 3), text: text("row!") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    let updated_layout = engine.layout(viewport).expect("updated layout");
    let updated = engine
        .commit_frame_with_pixel_geometry(
            sytui_engine::FramePipelineOptions::new(
                u16::try_from(VIEWPORT_COLUMNS).expect("columns"),
            ),
            geometry(&updated_layout),
        )
        .expect("updated frame");
    assert!(updated.diff().operation_count() <= MAX_LOCALIZED_DIFF_OPERATIONS);
    assert!(updated.graphics().damage().len() <= MAX_LOCALIZED_DAMAGE_REGIONS);

    let before_cached_layout = engine.layout_work_stats();
    let cached = engine.layout(viewport).expect("cached layout");
    let after_cached_layout = engine.layout_work_stats();
    assert_eq!(cached.viewport, viewport);
    assert_eq!(
        after_cached_layout.no_op_solves,
        before_cached_layout.no_op_solves.saturating_add(1)
    );
    assert_eq!(after_cached_layout.visited_nodes, before_cached_layout.visited_nodes);

    assert!(after_cached_layout.partial_solves > 0);
    assert!(after_cached_layout.reused_nodes >= VISIBLE_ROWS - 1);
    assert!(after_cached_layout.solved_nodes <= MAX_CACHED_MOVEMENT_SOLVED_NODES);

    let policy = GraphicsEvictionPolicy::new(RESOURCE_GRACE as u64).expect("eviction policy");
    let budget = resource_budget();
    let mut manager = GraphicsEvictionManager::with_policy(budget, policy).expect("manager");
    let mut max_resident = 0;
    for offset in 0..32 {
        let plan = resource_plan(offset, u64::try_from(offset + 1).expect("revision"));
        manager.prepare_reconcile(&plan).expect("resource reconcile");
        acknowledge_cleanup(&mut manager);
        max_resident = max_resident.max(manager.stats().resources);
        assert_eq!(manager.stats().placements, RESOURCE_WINDOW);
    }
    assert!(max_resident <= MAX_RESIDENT_RESOURCES);

    let small_scene = materialized_scene_work(LOGICAL_ROWS);
    let large_scene = materialized_scene_work(OFFSCREEN_LOGICAL_ROWS);
    assert_eq!(small_scene.materialized_rows, MAX_VISIBLE_LIST_WORK);
    assert_eq!(large_scene.materialized_rows, MAX_VISIBLE_LIST_WORK);
    assert_eq!(small_scene.materialized_rows, large_scene.materialized_rows);
    assert_eq!(small_scene.layout.visited_nodes, large_scene.layout.visited_nodes);
    assert_eq!(small_scene.layout.solved_nodes, large_scene.layout.solved_nodes);
    assert_eq!(small_scene.layout.snapshot_nodes, large_scene.layout.snapshot_nodes);
    assert_eq!(small_scene.layout.mapped_nodes, large_scene.layout.mapped_nodes);
    assert_eq!(small_scene.cache, large_scene.cache);
    assert!(small_scene.layout.visited_nodes <= MAX_CACHED_MOVEMENT_SOLVED_NODES);
    assert!(small_scene.layout.solved_nodes <= MAX_CACHED_MOVEMENT_SOLVED_NODES);
    assert!(small_scene.layout.snapshot_nodes <= MAX_CACHED_MOVEMENT_SOLVED_NODES);
    assert!(small_scene.layout.result_copy_nodes <= MAX_CACHED_MOVEMENT_SOLVED_NODES);
    assert_eq!(small_scene.cache.entries, 1);
    assert!(small_scene.cache.hits <= 1);
    assert!(small_scene.cache.misses <= 1);

    assert_startup_output(LOGICAL_ROWS);
}
