#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, LayoutAxis, LayoutErrorKind, LayoutLength, LayoutOverflow, LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Limits, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn batch(operations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
}

#[test]
fn maps_typed_styles_to_native_layout_values_and_synthetic_root() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyle {
                handle: root,
                name: text("direction"),
                value: PropertyValue::Text(text("row")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("overflow"),
                value: PropertyValue::Text(text("clip")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text("percent:10000")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 20, rows: 4 })
        .expect("retained styles map");
    assert_eq!(request.root.children.len(), 1);
    assert_eq!(request.root.children[0].direction, LayoutAxis::Row);
    assert_eq!(request.root.children[0].overflow, LayoutOverflow::Clip);
    assert_eq!(request.root.children[0].children[0].width, LayoutLength::percent(10_000));
}

#[test]
fn maps_scroll_offsets_from_retained_properties() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetProperty {
                handle: root,
                name: text("offsetColumn"),
                value: PropertyValue::Integer(3),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("offsetRow"),
                value: PropertyValue::Integer(5),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("scroll properties apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 20, rows: 8 })
        .expect("scroll properties map");
    assert_eq!(request.root.children[0].scroll, sytui_engine::LayoutScroll { columns: 3, rows: 5 });
}

#[test]
fn maps_axis_overflow_hidden_and_checked_scrollbar_width() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyle {
                handle: root,
                name: text("overflow-x"),
                value: PropertyValue::Text(text("scroll")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("overflow-y"),
                value: PropertyValue::Text(text("hidden")),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("scrollbarWidth"),
                value: PropertyValue::Integer(1),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("axis overflow styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 20, rows: 8 })
        .expect("axis overflow styles map");
    let mapped = &request.root.children[0];
    assert_eq!(mapped.overflow_x, Some(LayoutOverflow::Scroll));
    assert_eq!(mapped.overflow_y, Some(LayoutOverflow::Hidden));
    assert_eq!(mapped.scrollbar_width, 1);
}

#[test]
fn synthetic_row_root_lowers_top_level_fraction_axes() {
    let first = handle(1);
    let second = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: first },
            Mutation::CreateRoot { handle: second },
            Mutation::SetStyle {
                handle: first,
                name: text("width"),
                value: PropertyValue::Text(text("fraction:3")),
            },
            Mutation::SetStyle {
                handle: first,
                name: text("height"),
                value: PropertyValue::Text(text("fraction:2")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("top-level fraction styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 20, rows: 4 })
        .expect("top-level fraction styles map");
    assert_eq!(request.root.direction, LayoutAxis::Row);
    assert_eq!(request.root.children.len(), 2);
    assert_eq!(request.root.children[0].width, LayoutLength::flex(3, 1));
    assert_eq!(request.root.children[0].height, LayoutLength::percent(10_000));
}

#[test]
fn maps_integer_measurement_tokens_and_rejects_unknown_or_invalid_styles() {
    let root = handle(1);
    let text_node = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("value") },
            Mutation::SetProperty {
                handle: text_node,
                name: text("measureWidth"),
                value: PropertyValue::Integer(5),
            },
            Mutation::SetProperty {
                handle: text_node,
                name: text("measureHeight"),
                value: PropertyValue::Integer(2),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("measurement tokens apply");
    let request = engine
        .layout_request(LayoutViewport { columns: 20, rows: 4 })
        .expect("measurement tokens map");
    assert_eq!(request.root.children[0].children[0].intrinsic.unwrap_or_default().width, 5);
    assert_eq!(request.root.children[0].children[0].intrinsic.unwrap_or_default().height, 2);

    let invalid = batch(vec![
        Mutation::SetStyle {
            handle: root,
            name: text("unknown"),
            value: PropertyValue::Integer(1),
        },
        Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
    ]);
    engine.apply_batch(&invalid).expect("unknown style remains retained");
    let error = engine
        .layout_request(LayoutViewport { columns: 20, rows: 4 })
        .expect_err("unknown style must fail closed at layout mapping");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
}

#[test]
fn maps_retained_text_to_intrinsic_cell_geometry() {
    let root = handle(1);
    let text_node = handle(2);
    let lowered_text = handle(3);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("alpha\nβ") },
            Mutation::CreateView { handle: lowered_text, parent: root },
            Mutation::SetProperty {
                handle: lowered_text,
                name: text("text"),
                value: PropertyValue::Text(text("xy\nz")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("retained text applies");

    let request =
        engine.layout_request(LayoutViewport { columns: 20, rows: 4 }).expect("retained text maps");
    let children = &request.root.children[0].children;
    assert_eq!(children[0].intrinsic, Some(sytui_engine::LayoutSize { width: 5, height: 2 }));
    assert_eq!(children[1].intrinsic, Some(sytui_engine::LayoutSize { width: 2, height: 2 }));
}

#[test]
fn layout_accepts_the_retained_record_limit_with_a_synthetic_root() {
    for (max_records, roots) in [(1_u32, [1_u64].as_slice()), (2, [1, 2].as_slice())] {
        let limits = Limits::new(1, max_records, 1, 1, 1, 1, 1).expect("record limits");
        let mut engine = Engine::with_limits(limits);
        let operations: Vec<Mutation> = roots
            .iter()
            .copied()
            .map(|node| Mutation::CreateRoot { handle: handle(node) })
            .collect();
        engine
            .apply_batch(&batch(
                operations
                    .into_iter()
                    .chain([Mutation::Commit {
                        transaction: TransactionId::new(1).expect("transaction"),
                    }])
                    .collect(),
            ))
            .expect("retained roots apply");

        let request = engine
            .layout_request(LayoutViewport { columns: 4, rows: 1 })
            .expect("retained roots map within the record limit");
        assert_eq!(request.root.children.len(), roots.len());

        let layout = engine
            .layout(LayoutViewport { columns: 4, rows: 1 })
            .expect("retained roots lay out with the synthetic root");
        assert_eq!(layout.placements.len(), roots.len() + 1);
    }
}

#[test]
fn synthetic_layout_capacity_does_not_raise_unrelated_limits() {
    let retained = sytui_protocol::MAX_RECORDS as usize;
    assert_eq!(sytui_engine::MAX_LAYOUT_NODES, retained);
    assert_eq!(sytui_engine::LayoutAdapter::new().limits().max_nodes, retained + 1);
    assert_eq!(sytui_engine::MAX_PAINT_NODES, retained);
    assert_eq!(sytui_engine::MAX_PAINT_CLIPS, retained);
    assert_eq!(sytui_engine::MAX_PAINT_RESOURCES, retained);
    assert_eq!(sytui_engine::MAX_CONTAINER_QUERY_CONTAINERS, retained);
    assert_eq!(sytui_engine::MAX_CONTAINER_QUERY_QUERIES, retained);
    assert_eq!(sytui_engine::MAX_RESPONSIVE_VARIANTS, retained);
    assert_eq!(sytui_engine::MAX_STYLE_RELATIONSHIP_NODES, retained);
    assert_eq!(sytui_engine::MAX_PIXEL_GEOMETRY_PLACEMENTS, retained.saturating_add(1));
}
