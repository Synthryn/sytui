#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
mod layout_mapping_common;
use layout_mapping_common::*;

use sytui_engine::{
    Engine, LayoutAdapter, LayoutAlign, LayoutAxis, LayoutErrorKind, LayoutLength, LayoutOverflow,
    LayoutRect, LayoutViewport, MAX_STYLE_UNIT_DEPTH,
};
use sytui_protocol::{Mutation, PropertyValue, TransactionId};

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
                .all()
                .iter()
                .find(|placement| placement.id == 2)
                .expect("first child placement")
                .rect;
            let second_rect = result
                .placements
                .all()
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
            .all()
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
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyleClasses { handle: root, source: text("w-[50cqw]") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("contextual class applies");

    let error = engine
        .layout_request(LayoutViewport { columns: 100, rows: 4 })
        .expect_err("missing contextual evidence must not become auto");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
}

#[test]
fn pixel_class_lengths_use_the_fallback_cell_size_without_observed_metrics() {
    // 1px at the 8x16 fallback is a non-zero length and therefore one column.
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
    // The parent has no width of its own, so it fills the 40 columns less its padding.
    assert_eq!(request.root.children[0].children[0].children[0].width, LayoutLength::fixed(36));
}

#[test]
fn an_auto_parent_gives_minmax_the_width_it_fills() {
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

    let request = engine
        .layout_request(LayoutViewport { columns: 40, rows: 8 })
        .expect("a percentage never stops the frame");
    assert_eq!(request.root.children[0].children[0].children[0].width, LayoutLength::fixed(10));
}

#[test]
fn fixed_sizes_at_the_top_of_the_page_overflow_the_screen() {
    let root = handle(1);
    let child = handle(2);
    let nested = handle(3);
    let mut engine = Engine::new();
    let fixed_height = |handle| Mutation::SetStyle {
        handle,
        name: text("height"),
        value: PropertyValue::Integer(12),
    };
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::CreateView { handle: nested, parent: child },
            fixed_height(child),
            fixed_height(nested),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ]))
        .expect("page styles apply");
    let request =
        engine.layout_request(LayoutViewport { columns: 20, rows: 6 }).expect("page resolves");
    let on_the_page = &request.root.children[0].children[0];
    assert_eq!(on_the_page.flex_shrink, 0);
    assert_ne!(on_the_page.children[0].flex_shrink, 0);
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
            .all()
            .iter()
            .find(|placement| placement.id == id)
            .map(|placement| placement.rect)
            .expect("mapped placement")
    };
    assert_eq!(placement(3), LayoutRect { x: 4, y: 0, width: 4, height: 1 });
    assert_eq!(placement(4), LayoutRect { x: 0, y: 1, width: 4, height: 1 });
}

#[test]
fn inherited_text_alignment_places_the_inline_boxes_of_a_block_and_no_flex_item() {
    for (display, column) in [("block", 14), ("flex", 0)] {
        let (root, cell, words) = (handle(1), handle(2), handle(3));
        let mut engine = Engine::new();
        let set = |handle, name, value| Mutation::SetStyle { handle, name: text(name), value };
        engine
            .apply_batch(&batch(vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: cell, parent: root },
                Mutation::CreateView { handle: words, parent: cell },
                set(root, "textAlign", PropertyValue::Text(text("end"))),
                set(cell, "display", PropertyValue::Text(text(display))),
                set(words, "display", PropertyValue::Text(text("inline-block"))),
                set(cell, "width", PropertyValue::Integer(20)),
                set(words, "width", PropertyValue::Integer(6)),
                set(words, "height", PropertyValue::Integer(1)),
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]))
            .expect("flow styles apply");

        let request = engine
            .layout_request(LayoutViewport { columns: 40, rows: 8 })
            .expect("flow styles map");
        let result = LayoutAdapter::new().solve(&request).expect("flow styles solve");
        let words =
            result.placements.all().iter().find(|placement| placement.id == 3).expect("words");
        assert_eq!(words.rect, LayoutRect { x: column, y: 0, width: 6, height: 1 }, "{display}");
    }
}
