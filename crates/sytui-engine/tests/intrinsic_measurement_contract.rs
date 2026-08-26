#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, IntrinsicMeasurementLimits, LayoutAdapter, LayoutErrorKind, LayoutLength, LayoutNode,
    LayoutRequest, LayoutSize, LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn request(root: LayoutNode, columns: u32) -> LayoutRequest {
    LayoutRequest::new(LayoutViewport { columns, rows: 2 }, root)
}

fn deep_tree(depth: usize) -> LayoutNode {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(2);
    let mut cursor = &mut root;
    for id in 2..=u64::try_from(depth).expect("depth fits in an identity") {
        cursor.children.push(LayoutNode::new(id));
        cursor = cursor.children.last_mut().expect("new child is present");
    }
    root
}

fn handle(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn batch(operations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
}

#[test]
fn worst_case_tree_reuses_each_intrinsic_result() {
    let adapter = LayoutAdapter::new();
    let request = request(deep_tree(64), 20);
    adapter.solve(&request).expect("first bounded solve");
    let first = adapter.measurement_stats();
    assert!(first.misses > 0);
    assert!(first.entries <= 128);

    adapter.solve(&request).expect("second bounded solve");
    let second = adapter.measurement_stats();
    assert_eq!(second.misses, first.misses);
    assert!(second.hits > first.hits);
    assert!(second.visits >= first.visits);
}

#[test]
fn cache_key_separates_constraints_content_and_profile() {
    let adapter = LayoutAdapter::new();
    let mut root = LayoutNode::new(1);
    root.intrinsic = Some(LayoutSize { width: 3, height: 1 });
    adapter.solve(&request(root.clone(), 20)).expect("first solve");
    let first = adapter.measurement_stats();

    adapter.solve(&request(root.clone(), 21)).expect("constraint-separated solve");
    let second = adapter.measurement_stats();
    assert!(second.misses > first.misses);

    root.content_revision = 1;
    adapter.solve(&request(root.clone(), 21)).expect("content-separated solve");
    let third = adapter.measurement_stats();
    assert!(third.misses > second.misses);

    root.measurement_profile = 1;
    adapter.solve(&request(root, 21)).expect("profile-separated solve");
    let fourth = adapter.measurement_stats();
    assert!(fourth.misses > third.misses);
}

#[test]
fn cache_key_tracks_descendant_content_across_solves() {
    let adapter = LayoutAdapter::new();
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(2);
    let mut child = LayoutNode::new(2);
    let mut grandchild = LayoutNode::new(3);
    grandchild.intrinsic = Some(LayoutSize { width: 3, height: 1 });
    child.children.push(grandchild);
    root.children.push(child);

    adapter.solve(&request(root.clone(), 20)).expect("initial descendant solve");
    let first = adapter.measurement_stats();

    root.children[0].children[0].intrinsic = Some(LayoutSize { width: 7, height: 1 });
    adapter.solve(&request(root, 20)).expect("updated descendant solve");
    let second = adapter.measurement_stats();

    assert!(second.misses > first.misses);
}

#[test]
fn engine_invalidates_intrinsic_results_on_text_and_delete() {
    let root = handle(1, 1);
    let child = handle(2, 1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: child, parent: root, text: text("one") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("initial tree");
    engine.layout(LayoutViewport { columns: 20, rows: 2 }).expect("initial layout");
    assert!(engine.intrinsic_measurement_stats().entries > 0);
    engine.layout(LayoutViewport { columns: 20, rows: 2 }).expect("cached layout");
    assert!(engine.intrinsic_measurement_stats().hits > 0);

    engine
        .apply_batch(&batch(vec![
            Mutation::SetText { handle: child, text: text("two") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ]))
        .expect("text update");
    assert_eq!(engine.intrinsic_measurement_stats().entries, 0);

    engine.layout(LayoutViewport { columns: 20, rows: 2 }).expect("updated layout");
    engine
        .apply_batch(&batch(vec![
            Mutation::Delete { handle: child },
            Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
        ]))
        .expect("delete child");
    assert_eq!(engine.intrinsic_measurement_stats().entries, 0);
}

#[test]
fn cache_evicts_by_entry_and_weight_budget() {
    let limits = IntrinsicMeasurementLimits::new(2, 2, 32, 8).expect("bounded cache limits");
    let adapter = LayoutAdapter::with_measurement_limits(limits);
    for id in 1..=3 {
        let mut root = LayoutNode::new(id);
        root.intrinsic = Some(LayoutSize {
            width: u32::try_from(id).expect("test identity fits in a cell width"),
            height: 1,
        });
        adapter.solve(&request(root, 20)).expect("bounded cache solve");
    }
    let stats = adapter.measurement_stats();
    assert!(stats.entries <= 2);
    assert!(stats.weight <= 2);
    assert!(stats.evictions > 0);
}

#[test]
fn measurement_visit_and_depth_limits_fail_closed() {
    let visits = IntrinsicMeasurementLimits::new(32, 32, 1, 8).expect("visit limits");
    let error = LayoutAdapter::with_measurement_limits(visits)
        .solve(&request(deep_tree(2), 20))
        .expect_err("visit budget must reject a second node");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
    assert!(error.message().contains("intrinsic measurement visits"));

    let depth = IntrinsicMeasurementLimits::new(32, 32, 32, 1).expect("depth limits");
    let error = LayoutAdapter::with_measurement_limits(depth)
        .solve(&request(deep_tree(2), 20))
        .expect_err("depth budget must reject nested measurement");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
    assert!(error.message().contains("intrinsic measurement depth"));

    let invalid = IntrinsicMeasurementLimits::new(0, 1, 1, 1).expect_err("zero entries reject");
    assert_eq!(invalid.kind(), LayoutErrorKind::InvalidInput);
}

#[test]
fn retained_measurement_properties_invalidate_layout_cache() {
    let root = handle(1, 1);
    let child = handle(2, 1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("initial tree");
    engine.layout(LayoutViewport { columns: 20, rows: 2 }).expect("initial layout");
    assert!(engine.intrinsic_measurement_stats().entries > 0);
    engine
        .apply_batch(&batch(vec![
            Mutation::SetProperty {
                handle: child,
                name: text("measureWidth"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("measureHeight"),
                value: PropertyValue::Integer(1),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ]))
        .expect("measurement property update");
    assert_eq!(engine.intrinsic_measurement_stats().entries, 0);
}
