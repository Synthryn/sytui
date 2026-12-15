#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]
//! `glyphProfile: ascii` on an ancestor reaches every descendant's engine-drawn glyphs: borders,
//! corners and the truncation marker. A descendant that sets `unicode` draws Unicode again.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod cell_degradation_common;
use cell_degradation_common::*;

use sytui_engine::AnsiColorDepth;
use sytui_protocol::{HostHandle, Mutation, PropertyValue};

fn rows(mutations: Vec<Mutation>, columns: u16, rows: usize) -> Vec<String> {
    let (_, frame) = render(
        engine_for(mutations, u32::from(columns), u32::try_from(rows).expect("rows")),
        columns,
        AnsiColorDepth::TrueColor,
    );
    let screen = frame.screen();
    (0..rows)
        .map(|row| {
            (0..usize::from(columns)).map(|col| screen.text_at(row, col).unwrap_or(" ")).collect()
        })
        .collect()
}

fn bordered(parent: HostHandle, node: HostHandle, radius: i64) -> Vec<Mutation> {
    let mut mutations = vec![
        Mutation::CreateView { handle: node, parent },
        style(node, "border", word("red")),
        style(node, "borderWidth", int(1)),
        style(node, "radius", int(radius)),
        Mutation::Append { parent, child: node },
    ];
    mutations.extend(size(node, 6, 3));
    mutations
}

#[test]
fn an_ancestor_profile_makes_descendant_borders_ascii() {
    for (radius, top, bottom) in [(0, "+----+", "+----+"), (2, ".----.", "'----'")] {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(handle(1), "glyphProfile", word("ascii")),
        ];
        mutations.extend(size(handle(1), 6, 3));
        mutations.extend(bordered(handle(1), handle(2), radius));
        assert_eq!(rows(mutations, 6, 3), [top, "|    |", bottom], "radius {radius}");
    }
}

#[test]
fn an_ancestor_profile_makes_a_text_child_truncate_with_dots() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(handle(1), "glyphProfile", word("ascii")),
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded("hello world") },
        style(handle(2), "truncate", PropertyValue::Bool(true)),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 8, 1));
    mutations.extend(size(handle(2), 8, 1));
    assert_eq!(rows(mutations, 8, 1), ["hello..."]);
}

#[test]
fn a_descendant_can_return_to_unicode() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(handle(1), "glyphProfile", word("ascii")),
    ];
    mutations.extend(size(handle(1), 6, 3));
    mutations.extend(bordered(handle(1), handle(2), 0));
    mutations.push(style(handle(2), "glyphProfile", word("unicode")));
    assert_eq!(rows(mutations, 6, 3), ["┌────┐", "│    │", "└────┘"]);
}
