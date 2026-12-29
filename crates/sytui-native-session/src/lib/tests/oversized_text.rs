//! Text far larger than a frame is cut; it never fails the frame.

use super::{prelude::*, support::*};

fn text_value(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("value"))
}

fn name(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("name")
}

fn commits(direction: &str, white_space: &str, text: &str) {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let style = |node, property: &str, value: &str| Mutation::SetStyle {
        handle: handle(node),
        name: name(property),
        value: text_value(value),
    };
    let operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::SetProperty { handle: handle(2), name: name("text"), value: text_value(text) },
        style(1, "flex-direction", direction),
        style(2, "white-space", white_space),
    ];
    session.commit_handle(&wire(1, operations)).assert_value("commit");
    wait_for_ready_events(&session);
    session.drain_events_handle(4).assert_value("the frame assembles");
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn an_unbroken_line_wider_than_any_surface_still_draws() {
    commits("row", "nowrap", &"x".repeat(40_000));
}

#[test]
fn more_lines_than_a_text_grid_holds_still_draw() {
    commits("column", "pre", &"a\n".repeat(32_000));
}

#[test]
fn a_box_taller_than_the_largest_dimension_still_draws() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let style = |property: &str, value: &str| Mutation::SetStyle {
        handle: handle(2),
        name: name(property),
        value: text_value(value),
    };
    let operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::SetProperty { handle: handle(2), name: name("text"), value: text_value("a") },
        style("height", "cells:40000"),
        Mutation::SetStyle {
            handle: handle(2),
            name: name("margin-top"),
            value: PropertyValue::Integer(-40_000),
        },
    ];
    session.commit_handle(&wire(1, operations)).assert_value("commit");
    wait_for_ready_events(&session);
    session.drain_events_handle(4).assert_value("the frame assembles");
    session.dispose_handle().assert_value("dispose");
}
