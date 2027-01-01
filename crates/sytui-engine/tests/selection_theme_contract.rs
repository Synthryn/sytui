//! Selected text takes the selection colours of the theme it is in.
#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_program_paint_common;
use style_program_paint_common::{engine_for, handle, text, word};

use sytui_engine::{Engine, FramePipelineOptions, ScreenPoint, ScreenSelection};
use sytui_protocol::{Mutation, PropertyValue};

const COLUMNS: u16 = 20;

/// Theme `id` under `parent` with one selection background.
fn theme(id: u32, parent: u32, background: Option<&str>) -> Mutation {
    let named = |value| (text("--color-selection"), text(value));
    Mutation::SetThemeScope {
        scope_id: id,
        parent_scope_id: parent,
        variables: background.into_iter().map(named).collect(),
    }
}

/// Three rows of text, each in a box of its own: in the root theme, in theme 1 and in theme 2,
/// which is inside theme 1.
fn scene(themes: Vec<Mutation>, extra: Vec<Mutation>) -> Engine {
    let (root, outer, inner) = (handle(1), handle(2), handle(3));
    let line = |id, parent| {
        [
            Mutation::CreateText { handle: handle(id), parent, text: text("word") },
            Mutation::Append { parent, child: handle(id) },
            Mutation::SetProperty {
                handle: handle(id),
                name: text("selectable"),
                value: PropertyValue::Bool(true),
            },
        ]
    };
    let within = |node, scope| Mutation::AttachPrograms {
        handle: node,
        program_ids: Vec::new(),
        theme_scope_id: scope,
    };
    let mut mutations = themes;
    mutations.push(Mutation::CreateRoot { handle: root });
    mutations.extend(line(4, root));
    mutations.push(Mutation::CreateView { handle: outer, parent: root });
    mutations.push(Mutation::Append { parent: root, child: outer });
    mutations.extend(line(5, outer));
    mutations.push(Mutation::CreateView { handle: inner, parent: outer });
    mutations.push(Mutation::Append { parent: outer, child: inner });
    mutations.extend(line(6, inner));
    mutations.extend([within(outer, 1), within(inner, 2)]);
    mutations.extend(extra);
    engine_for(Vec::new(), mutations, &[], u32::from(COLUMNS), 4)
}

/// The background the frame selects with, from the output it writes.
fn selected(engine: &mut Engine, selection: Option<ScreenSelection>) -> String {
    let options = FramePipelineOptions::new(COLUMNS).with_selection(selection);
    let frame = engine.commit_frame_with_options(options).expect("frame");
    let output = frame.ansi().as_str();
    let colors: Vec<_> = output
        .split("48;2;")
        .skip(1)
        .map(|rest| {
            let end = |c: char| !c.is_ascii_digit() && c != ';';
            rest.split(end).next().unwrap_or(rest).split(';').take(3).collect::<Vec<_>>().join(";")
        })
        .collect();
    assert!(colors.windows(2).all(|pair| pair[0] == pair[1]), "one colour: {output:?}");
    colors.into_iter().next().unwrap_or_default()
}

fn rows(from: usize, to: usize) -> ScreenSelection {
    ScreenSelection::new(ScreenPoint::new(from, 0), ScreenPoint::new(to, 3))
}

#[test]
fn a_screen_selection_takes_the_pair_of_the_theme_it_starts_in() {
    let themes = || {
        vec![
            theme(0, 0, Some("#010203")),
            theme(1, 0, Some("#0a0b0c")),
            theme(2, 1, Some("#141516")),
        ]
    };
    let drawn = |from, to| selected(&mut scene(themes(), Vec::new()), Some(rows(from, to)));
    assert_eq!(drawn(0, 0), "1;2;3");
    assert_eq!(drawn(1, 1), "10;11;12");
    assert_eq!(drawn(2, 2), "20;21;22");
    assert_eq!(drawn(1, 2), "10;11;12", "one pair, of the theme it starts in");
}

#[test]
fn a_theme_without_a_selection_colour_takes_that_of_the_theme_around_it() {
    let themes =
        vec![theme(0, 0, Some("#010203")), theme(1, 0, Some("#0a0b0c")), theme(2, 1, None)];
    assert_eq!(selected(&mut scene(themes, Vec::new()), Some(rows(2, 2))), "10;11;12");
}

#[test]
fn the_selected_text_of_a_field_takes_the_pair_of_its_theme() {
    let field =
        |name: &str, value| Mutation::SetProperty { handle: handle(6), name: text(name), value };
    let extra = vec![
        field("value", word("word")),
        field("inputFocused", PropertyValue::Bool(true)),
        field("inputCursor", PropertyValue::Integer(3)),
        field("inputSelectionStart", PropertyValue::Integer(0)),
        field("inputSelectionEnd", PropertyValue::Integer(3)),
    ];
    let themes =
        vec![theme(0, 0, Some("#010203")), theme(1, 0, None), theme(2, 1, Some("#141516"))];
    assert_eq!(selected(&mut scene(themes, extra), None), "20;21;22");
}
