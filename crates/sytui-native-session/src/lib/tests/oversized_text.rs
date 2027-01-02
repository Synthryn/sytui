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

/// The highest source offset in the last rows of `text` in a box 20 columns wide that scrolls.
fn last_source_offset(text: &str, css: &[(&str, &str)]) -> u32 {
    let session = NativeSession::with_event_limit(4);
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::SetStyle {
            handle: handle(2),
            name: name("height"),
            value: PropertyValue::Integer(4),
        },
        Mutation::SetStyle {
            handle: handle(2),
            name: name("overflow-y"),
            value: text_value("scroll"),
        },
        Mutation::SetProperty {
            handle: handle(2),
            name: name("offsetRow"),
            value: PropertyValue::Integer(60_000),
        },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: name(text) },
        Mutation::SetStyle {
            handle: handle(3),
            name: name("flex-shrink"),
            value: PropertyValue::Integer(0),
        },
    ];
    operations.extend(css.iter().map(|(property, value)| Mutation::SetStyle {
        handle: handle(3),
        name: name(property),
        value: text_value(value),
    }));
    let mut context = full_frame_context("4", "2", 20, 4);
    context.recovery_of_transaction = None;
    session.commit_with_context_handle(&wire(1, operations), context).assert_value("commit");
    let events = drain_ready_events(&session, 1);
    let applied = events[0].applied.as_ref().assert_value("applied frame");
    let last = applied.native_frame.spans.iter().filter_map(|span| span.source_end).max();
    session.dispose_handle().assert_value("dispose");
    last.assert_value("text in view")
}

#[test]
fn what_wrapping_and_another_case_make_of_a_long_text_still_draws() {
    let wrapped = ("white-space", "pre-wrap");
    let tabs = format!("{}x", "\t".repeat(65_000));
    assert_eq!(last_source_offset(&tabs, &[wrapped]), 65_001);
    assert_eq!(last_source_offset(&"\tx".repeat(32_000), &[wrapped]), 64_000);
    // Each letter takes three in upper case.
    let letters = "\u{390}".repeat(32_000);
    let upper = ("text-transform", "uppercase");
    assert_eq!(last_source_offset(&letters, &[upper, ("word-break", "break-all")]), 32_000);
}

#[test]
fn source_offsets_end_with_the_text_in_every_case() {
    let long = "abcdefghij".repeat(6_535);
    let hyphens = "abcdefghij-klm-".repeat(4_357);
    for case in ["none", "uppercase", "capitalize", "lowercase"] {
        for (text, css) in
            [(&long, ("word-break", "break-all")), (&hyphens, ("word-break", "normal"))]
        {
            let length = u32::try_from(text.len()).assert_value("length");
            assert_eq!(
                last_source_offset(text, &[("text-transform", case), css]),
                length,
                "{case}"
            );
        }
    }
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
