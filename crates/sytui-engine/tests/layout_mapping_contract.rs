#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, LayoutAdapter, LayoutAlign, LayoutAxis, LayoutErrorKind, LayoutLength, LayoutOverflow,
    LayoutRect, LayoutViewport, MAX_STYLE_UNIT_DEPTH, PixelDimensions,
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
                handle: root,
                name: text("align-items"),
                value: PropertyValue::Text(text("baseline")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text("percent:10000")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("align-self"),
                value: PropertyValue::Text(text("baseline")),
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
    assert_eq!(request.root.children[0].align, LayoutAlign::Baseline);
    assert_eq!(request.root.children[0].children[0].align_self, Some(LayoutAlign::Baseline));
    assert_eq!(request.root.children[0].children[0].width, LayoutLength::percent(10_000));
}

#[test]
fn alignment_classes_parse_lower_and_render_at_supported_viewports() {
    let cases = [
        ("justify-center", [55, 15, 5], [0, 0, 0]),
        ("justify-end", [110, 30, 10], [0, 0, 0]),
        ("items-center", [0, 0, 0], [4, 4, 4]),
        ("items-end", [0, 0, 0], [8, 8, 8]),
    ];
    let viewports = [120_u32, 40, 20];

    for (utility, expected_x, expected_y) in cases {
        for (index, columns) in viewports.into_iter().enumerate() {
            let root = handle(1);
            let first = handle(2);
            let second = handle(3);
            let mut engine = Engine::new();
            engine
                .apply_batch(&batch(vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::CreateView { handle: first, parent: root },
                    Mutation::CreateView { handle: second, parent: root },
                    Mutation::SetStyleClasses {
                        handle: root,
                        source: text(&format!("row {utility}")),
                    },
                    Mutation::SetStyle {
                        handle: root,
                        name: text("width"),
                        value: PropertyValue::Text(text("percent:10000")),
                    },
                    Mutation::SetStyle {
                        handle: root,
                        name: text("height"),
                        value: PropertyValue::Integer(10),
                    },
                    Mutation::SetStyle {
                        handle: first,
                        name: text("width"),
                        value: PropertyValue::Integer(5),
                    },
                    Mutation::SetStyle {
                        handle: first,
                        name: text("height"),
                        value: PropertyValue::Integer(2),
                    },
                    Mutation::SetStyle {
                        handle: second,
                        name: text("width"),
                        value: PropertyValue::Integer(5),
                    },
                    Mutation::SetStyle {
                        handle: second,
                        name: text("height"),
                        value: PropertyValue::Integer(2),
                    },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ]))
                .expect("alignment classes apply");

            let result = engine
                .layout(LayoutViewport { columns, rows: 10 })
                .expect("alignment classes render");
            let first_rect = result
                .placements
                .iter()
                .find(|placement| placement.id == 2)
                .expect("first child placement")
                .rect;
            let second_rect = result
                .placements
                .iter()
                .find(|placement| placement.id == 3)
                .expect("second child placement")
                .rect;
            assert_eq!(first_rect.x, expected_x[index], "{utility} at {columns} columns");
            assert_eq!(second_rect.x, expected_x[index] + 5, "{utility} at {columns} columns");
            assert_eq!(first_rect.y, expected_y[index], "{utility} at {columns} columns");
            assert_eq!(second_rect.y, expected_y[index], "{utility} at {columns} columns");
        }
    }
}

#[test]
fn inline_alignment_declarations_override_class_utilities() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses {
                handle: root,
                source: text("row justify-center items-center"),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("justify-content"),
                value: PropertyValue::Text(text("end")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("align-items"),
                value: PropertyValue::Text(text("end")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("alignment override applies");

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 10 })
        .expect("alignment override lowers");
    let node = &request.root.children[0];
    assert_eq!(node.justify, sytui_engine::LayoutJustify::End);
    assert_eq!(node.align, LayoutAlign::End);
}

#[test]
fn resolves_contextual_class_widths_before_building_the_layout_request() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses { handle: root, source: text("w-[12vw]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("contextual class applies");

    let request = engine
        .layout_request(LayoutViewport { columns: 100, rows: 4 })
        .expect("viewport-relative class resolves");
    assert_eq!(request.root.children[0].width, LayoutLength::fixed(12));
    let result = engine
        .layout(LayoutViewport { columns: 100, rows: 4 })
        .expect("viewport-relative class lays out");
    assert_eq!(
        result
            .placements
            .iter()
            .find(|placement| placement.id == 1)
            .expect("root placement")
            .rect
            .width,
        12
    );
}

#[test]
fn contextual_class_lengths_fail_closed_without_runtime_evidence() {
    // A container query unit needs a declared container; there is no fallback for it.
    let source = "w-[50cqw]";
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses { handle: root, source: text(source) },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("contextual class applies");

    let error = engine
        .layout_request(LayoutViewport { columns: 100, rows: 4 })
        .expect_err("missing contextual evidence must not become auto");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput, "source {source:?}");
}

#[test]
fn pixel_class_lengths_use_the_fallback_cell_size_without_observed_metrics() {
    // D-05: 1px at the 8x16 fallback is a non-zero length and therefore one column.
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses { handle: root, source: text("w-[1px]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("pixel class applies");

    let request = engine
        .layout_request(LayoutViewport { columns: 100, rows: 4 })
        .expect("fallback cell geometry resolves pixel lengths");
    assert_eq!(request.root.children[0].width, LayoutLength::fixed(1));
}

#[test]
fn container_units_use_a_fixed_ancestor_content_box_not_intrinsic_measurement() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(20),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("measureWidth"),
                value: PropertyValue::Integer(3),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("measureHeight"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetStyleClasses { handle: child, source: text("w-[50cqw]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("fixed container styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect("fixed container evidence resolves");
    assert_eq!(request.root.children[0].children[0].width, LayoutLength::fixed(10));
}

#[test]
fn container_units_keep_the_nearest_declared_ancestor_through_intrinsic_intermediates() {
    let root = handle(1);
    let intermediate = handle(2);
    let child = handle(3);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: intermediate, parent: root },
            Mutation::CreateView { handle: child, parent: intermediate },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(20),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("measureWidth"),
                value: PropertyValue::Integer(3),
            },
            Mutation::SetProperty {
                handle: root,
                name: text("measureHeight"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetProperty {
                handle: intermediate,
                name: text("measureWidth"),
                value: PropertyValue::Integer(5),
            },
            Mutation::SetProperty {
                handle: intermediate,
                name: text("measureHeight"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetStyleClasses { handle: child, source: text("w-[50cqw]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("nested container styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect("nearest declared container evidence resolves");
    assert_eq!(request.root.children[0].children[0].children[0].width, LayoutLength::fixed(10));
}

#[test]
fn intrinsic_parent_content_box_is_not_reduced_by_padding() {
    let root = handle(1);
    let parent = handle(2);
    let child = handle(3);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: parent, parent: root },
            Mutation::CreateView { handle: child, parent },
            Mutation::SetStyle {
                handle: parent,
                name: text("padding"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetProperty {
                handle: parent,
                name: text("measureWidth"),
                value: PropertyValue::Integer(5),
            },
            Mutation::SetProperty {
                handle: parent,
                name: text("measureHeight"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text("minmax(cells:1,percent:10000)")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("intrinsic parent styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect("intrinsic parent content box resolves");
    assert_eq!(request.root.children[0].children[0].intrinsic.unwrap().width, 5);
    assert_eq!(request.root.children[0].children[0].children[0].width, LayoutLength::fixed(5));
}

#[test]
fn unresolved_auto_parent_does_not_inherit_parent_content_for_minmax() {
    let root = handle(1);
    let parent = handle(2);
    let child = handle(3);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: parent, parent: root },
            Mutation::CreateView { handle: child, parent },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(20),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text("minmax(cells:1,percent:5000)")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("unresolved auto parent styles apply");

    let error = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect_err("missing auto parent context must fail closed");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
}

#[test]
fn unresolved_flex_parent_does_not_use_parent_fallback_for_contextual_descendant() {
    let root = handle(1);
    let first = handle(2);
    let second = handle(3);
    let descendant = handle(4);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: first, parent: root },
            Mutation::CreateView { handle: second, parent: root },
            Mutation::CreateView { handle: descendant, parent: first },
            Mutation::SetStyle {
                handle: root,
                name: text("direction"),
                value: PropertyValue::Text(text("row")),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(20),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: first,
                name: text("width"),
                value: PropertyValue::Text(text("fraction:1")),
            },
            Mutation::SetStyle {
                handle: first,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: second,
                name: text("width"),
                value: PropertyValue::Text(text("fraction:1")),
            },
            Mutation::SetStyle {
                handle: second,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: descendant,
                name: text("width"),
                value: PropertyValue::Text(text("minmax(cells:1,percent:5000)")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("flex sibling styles apply");

    let error = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect_err("flex allocation must be unavailable during mapping");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
}

#[test]
fn retained_minmax_rejects_nesting_beyond_the_style_unit_limit() {
    let root = handle(1);
    let child = handle(2);
    let mut value = String::from("cells:1");
    for _ in 0..=MAX_STYLE_UNIT_DEPTH {
        value = format!("minmax({value},cells:2)");
    }
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text(&value)),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("deep minmax style remains retained");

    let error = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect_err("deep minmax style must fail at the retained boundary");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
}

#[test]
fn retained_minmax_and_nested_percent_use_parent_content_boxes_under_padding() {
    let root = handle(1);
    let intermediate = handle(2);
    let child = handle(3);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: intermediate, parent: root },
            Mutation::CreateView { handle: child, parent: intermediate },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Integer(20),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("padding"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetStyle {
                handle: intermediate,
                name: text("width"),
                value: PropertyValue::Text(text("percent:10000")),
            },
            Mutation::SetStyle {
                handle: intermediate,
                name: text("height"),
                value: PropertyValue::Integer(2),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("width"),
                value: PropertyValue::Text(text("minmax(cells:1,percent:5000)")),
            },
            Mutation::SetStyle {
                handle: child,
                name: text("height"),
                value: PropertyValue::Integer(1),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("nested percent styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect("nested percent resolves");
    assert_eq!(request.root.children[0].children[0].children[0].width, LayoutLength::fixed(8));
}

#[test]
fn mapped_explicit_zero_axis_gaps_override_shorthand_in_wrapped_rows() {
    let root = handle(1);
    let first = handle(2);
    let second = handle(3);
    let third = handle(4);
    let mut engine = Engine::new();
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: first, parent: root },
        Mutation::CreateView { handle: second, parent: root },
        Mutation::CreateView { handle: third, parent: root },
        Mutation::SetStyle {
            handle: root,
            name: text("direction"),
            value: PropertyValue::Text(text("row")),
        },
        Mutation::SetStyle { handle: root, name: text("width"), value: PropertyValue::Integer(8) },
        Mutation::SetStyle { handle: root, name: text("height"), value: PropertyValue::Integer(2) },
        Mutation::SetStyle {
            handle: root,
            name: text("flex-wrap"),
            value: PropertyValue::Text(text("wrap")),
        },
        Mutation::SetStyle { handle: root, name: text("gap"), value: PropertyValue::Integer(2) },
        Mutation::SetStyle {
            handle: root,
            name: text("row-gap"),
            value: PropertyValue::Integer(0),
        },
        Mutation::SetStyle {
            handle: root,
            name: text("column-gap"),
            value: PropertyValue::Integer(0),
        },
        Mutation::SetStyle {
            handle: root,
            name: text("align-content"),
            value: PropertyValue::Text(text("start")),
        },
    ];
    for handle in [first, second, third] {
        operations.extend([
            Mutation::SetStyle { handle, name: text("width"), value: PropertyValue::Integer(4) },
            Mutation::SetStyle { handle, name: text("height"), value: PropertyValue::Integer(1) },
        ]);
    }
    operations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    engine.apply_batch(&batch(operations)).expect("wrapped gap styles apply");

    let request = engine
        .layout_request(LayoutViewport { columns: 8, rows: 2 })
        .expect("wrapped gap styles map");
    let result = LayoutAdapter::new().solve(&request).expect("wrapped gap styles solve");
    let placement = |id| {
        result
            .placements
            .iter()
            .find(|placement| placement.id == id)
            .map(|placement| placement.rect)
            .expect("mapped placement")
    };
    assert_eq!(placement(3), LayoutRect { x: 4, y: 0, width: 4, height: 1 });
    assert_eq!(placement(4), LayoutRect { x: 0, y: 1, width: 4, height: 1 });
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
    let measured = &request.root.children[0].children[0];
    assert_eq!(measured.intrinsic.unwrap_or_default().width, 5);
    assert_eq!(measured.intrinsic.unwrap_or_default().height, 2);
    assert_eq!(measured.baseline, None);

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
            Mutation::SetStyle {
                handle: text_node,
                name: text("padding-top"),
                value: PropertyValue::Integer(2),
            },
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
    assert_eq!(children[0].baseline, Some(3));
    assert_eq!(children[1].baseline, Some(1));
}

#[test]
fn empty_input_measures_one_row_before_padding() {
    let root = handle(1);
    let input = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            Mutation::SetProperty {
                handle: input,
                name: text("value"),
                value: PropertyValue::Text(text("")),
            },
            Mutation::SetStyle {
                handle: input,
                name: text("width"),
                value: PropertyValue::Integer(8),
            },
            Mutation::SetStyle {
                handle: input,
                name: text("padding"),
                value: PropertyValue::Integer(1),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("empty input applies");

    let viewport = LayoutViewport { columns: 20, rows: 4 };
    let request = engine.layout_request(viewport).expect("empty input maps");
    let mapped = &request.root.children[0].children[0];
    assert_eq!(mapped.intrinsic, Some(sytui_engine::LayoutSize { width: 0, height: 1 }));
    assert_eq!(mapped.baseline, Some(2));

    let layout = engine.layout(viewport).expect("empty input lays out");
    let placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == input.node().get())
        .copied()
        .expect("empty input placement");
    assert_eq!(placement.rect.height, 3);
    assert_eq!(placement.content_rect.height, 1);
}

#[test]
fn empty_editor_without_styles_keeps_one_intrinsic_row() {
    let root = handle(1);
    let editor = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: editor, parent: root, text: text("") },
            Mutation::SetProperty {
                handle: editor,
                name: text("value"),
                value: PropertyValue::Text(text("")),
            },
            Mutation::SetProperty {
                handle: editor,
                name: text("multiline"),
                value: PropertyValue::Bool(true),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("empty editor applies");

    let layout =
        engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("empty editor lays out");
    let placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == editor.node().get())
        .copied()
        .expect("empty editor placement");
    assert_eq!(placement.rect.height, 1);
}

#[test]
fn layout_accepts_the_retained_record_limit_with_a_synthetic_root() {
    for (max_records, roots) in [(1_u32, [1_u64].as_slice()), (2, [1, 2].as_slice())] {
        let limits = Limits::new(1, max_records, 1, 1, 1, 1, 1).expect("record limits");
        let mut engine = Engine::with_limits(limits);
        let operations =
            roots.iter().copied().map(|node| Mutation::CreateRoot { handle: handle(node) });
        engine
            .apply_batch(&batch(
                operations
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
        assert_eq!(layout.placements[0].id, request.root.id);
        assert_eq!(layout.placements.len(), roots.len() + 1);
    }
}

#[test]
fn engine_layout_accepts_the_full_retained_record_limit() {
    let max_records = sytui_protocol::MAX_RECORDS;
    let limits = Limits::new(1, max_records, 1, 1, 1, 1, 1).expect("record limits");
    let mut engine = Engine::with_limits(limits);
    let first_batch_count = usize::try_from(max_records).expect("record limit") - 1;
    let first_batch_end = u64::try_from(first_batch_count).expect("record limit fits node ID");
    let mut first_operations: Vec<Mutation> =
        (1..=first_batch_end).map(|node| Mutation::CreateRoot { handle: handle(node) }).collect();
    first_operations
        .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    engine.apply_batch(&batch(first_operations)).expect("first retained batch applies");
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: handle(u64::from(max_records)) },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ]))
        .expect("final retained record applies");

    let request = engine
        .layout_request(LayoutViewport { columns: 1, rows: 1 })
        .expect("full retained limit maps");
    let layout = engine
        .layout(LayoutViewport { columns: 1, rows: 1 })
        .expect("full retained limit lays out");
    let expected_placements = usize::try_from(max_records).expect("record limit") + 1;
    assert_eq!(layout.placements.len(), expected_placements);
    assert_eq!(layout.placements[0].id, request.root.id);
}

#[test]
fn retained_layout_capacity_is_independent_of_wire_records() {
    let retained = sytui_engine::MAX_LAYOUT_NODES;
    assert_eq!(retained, 65_536);
    assert_eq!(sytui_engine::LayoutLimits::default().max_nodes, retained);
    assert_eq!(sytui_engine::LayoutAdapter::new().limits().max_nodes, retained);
    assert_eq!(sytui_engine::MAX_PAINT_NODES, retained + 1);
    assert_eq!(sytui_engine::MAX_PAINT_CLIPS, retained);
    assert_eq!(sytui_engine::MAX_PAINT_RESOURCES, retained);
    assert_eq!(sytui_engine::MAX_CONTAINER_QUERY_CONTAINERS, retained);
    assert_eq!(sytui_engine::MAX_CONTAINER_QUERY_QUERIES, retained);
    assert_eq!(sytui_engine::MAX_RESPONSIVE_VARIANTS, retained);
    assert_eq!(sytui_engine::MAX_STYLE_RELATIONSHIP_NODES, retained);
    assert_eq!(sytui_engine::MAX_PIXEL_GEOMETRY_PLACEMENTS, retained.saturating_add(1));
}

#[test]
fn retained_capacity_error_names_the_limit_and_observed_count() {
    let limits = Limits::new(1, 2, 1, 1, 1, 1, 1).expect("limits");
    let mut engine = Engine::with_limits(limits);
    let error = engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateRoot { handle: handle(2) },
            Mutation::CreateRoot { handle: handle(3) },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect_err("node cap");
    assert_eq!(
        error.kind(),
        sytui_engine::EngineErrorKind::NodeLimitExceeded { limit: 2, count: 3 }
    );
    assert_eq!(error.message(), "retained tree node limit 2 exceeded: count 3");
    assert!(engine.is_empty(), "failed candidate is never retained");
}

#[test]
fn measured_cell_geometry_resolves_pixel_classes_and_invalidates_layout() {
    // D-05: a pixel length spans ceil(px / cell width) columns, never fewer than one when non-zero.
    // An authored pixel is 1/16 of a cell's height, so a measured cell changes the result by its
    // proportions, not by how many device pixels it holds. 20px over the 8px fallback is 2.5
    // columns, so 3; a cell three quarters as wide as it is high is 12px wide, so 2.
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::SetStyleClasses { handle: child, source: text("w-[20px] h-[1px]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("pixel class applies");
    let viewport = LayoutViewport { columns: 40, rows: 4 };
    let width = |engine: &mut Engine| {
        engine
            .layout(viewport)
            .expect("layout")
            .placements
            .iter()
            .find(|placement| placement.id == child.node().get())
            .expect("child placement")
            .rect
            .width
    };

    assert_eq!(width(&mut engine), 3, "no observation falls back to 8x16");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(18, 38).expect("cell")));
    assert_eq!(width(&mut engine), 3, "a denser cell of the usual proportions changes nothing");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(15, 20).expect("cell")));
    assert_eq!(width(&mut engine), 2, "observed 3:4 cells re-resolve the cached layout");
    engine.set_cell_pixel_metrics(None);
    assert_eq!(width(&mut engine), 3, "dropping the observation restores the fallback");
}

#[test]
fn a_content_sized_width_does_not_stretch_across_a_column() {
    let (root, fitted, plain) = (handle(1), handle(2), handle(3));
    let mut engine = Engine::new();
    let mut operations = vec![Mutation::CreateRoot { handle: root }];
    for (handle, label) in [(fitted, "alpha"), (plain, "omega")] {
        operations.push(Mutation::CreateView { handle, parent: root });
        operations.push(Mutation::SetProperty {
            handle,
            name: text("text"),
            value: PropertyValue::Text(text(label)),
        });
    }
    operations.push(Mutation::SetStyle {
        handle: fitted,
        name: text("width"),
        value: PropertyValue::Text(text("fit-content")),
    });
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    engine.apply_batch(&batch(operations)).expect("styles apply");

    let request =
        engine.layout_request(LayoutViewport { columns: 20, rows: 4 }).expect("styles map");
    let result = LayoutAdapter::new().solve(&request).expect("styles solve");
    let width = |id| {
        result
            .placements
            .iter()
            .find(|placement| placement.id == id)
            .map(|placement| placement.rect.width)
            .expect("mapped placement")
    };
    // The five-letter label keeps its own width; its auto-width sibling fills the row.
    assert_eq!((width(2), width(3)), (5, 20));
}
