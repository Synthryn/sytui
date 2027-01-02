//! A page over a graphics limit stays in cells, and gets its pictures back in the commit that
//! makes it fit.

use super::{prelude::*, support::*};

const COLUMNS: u32 = 128;
const ROWS: u32 = 16;
/// Layers over the whole page that are too many together. Each has 1024 by 256 pixels and those of
/// its text, so 64 are just over the 16 Mi pixels the pictures of a page may have, and 63 fit.
const TOO_MANY: u64 = 64;
const COUNTER: u64 = 2;

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded_text(name), value }
}

/// One translucent layer of `columns` by `rows` cells, with text in it.
fn layer(index: u64, (columns, rows): (u32, u32)) -> Vec<Mutation> {
    let (group, text) = (handle(10 + index * 2), handle(11 + index * 2));
    let style = |name: &str, value| style(10 + index * 2, name, value);
    let word = |value: &str| PropertyValue::Text(bounded_text(value));
    vec![
        Mutation::CreateView { handle: group, parent: handle(1) },
        style("position", word("absolute")),
        style("top", PropertyValue::Integer(0)),
        style("left", PropertyValue::Integer(0)),
        style("width", PropertyValue::Integer(i64::from(columns))),
        style("height", PropertyValue::Integer(i64::from(rows))),
        style("background", word("#0000ff")),
        style("opacity", PropertyValue::Integer(128)),
        Mutation::CreateText { handle: text, parent: group, text: bounded_text("layer") },
    ]
}

/// A layer over the whole page.
fn wide(index: u64) -> Vec<Mutation> {
    layer(index, (COLUMNS, ROWS))
}

fn without(index: u64) -> Mutation {
    Mutation::Delete { handle: handle(10 + index * 2) }
}

struct Page {
    session: NativeSession,
    transaction: u64,
    output: String,
}

impl Page {
    /// A page of wide layers, one more than fit. In pixels none of them is ever painted, so the
    /// page is cheap to draw.
    fn over_the_limit() -> Self {
        let session = NativeSession::with_event_limit_and_trusted_graphics(8);
        session.resize_handle(COLUMNS, ROWS).assert_value("resize");
        let _ = drain_ready_input(&session, 1);
        let mut page = Self { session, transaction: 0, output: String::new() };
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(COUNTER),
                parent: handle(1),
                text: bounded_text("frame"),
            },
        ];
        operations.extend((0..TOO_MANY).flat_map(wide));
        assert!(!page.commit(operations), "the wide layers are over the limit");
        page
    }

    /// Commits `operations`; returns whether the frame written for them shows pictures.
    fn commit(&mut self, operations: Vec<Mutation>) -> bool {
        self.transaction += 1;
        let mut context = with_ansi_output(full_frame_context("4", "2", COLUMNS, ROWS));
        context.recovery_of_transaction = None;
        // The host asks for a whole frame at the start only.
        context.full_frame = Some(self.transaction == 1);
        self.session
            .commit_with_context_handle(&wire(self.transaction, operations), context)
            .assert_value("admitted");
        let events = drain_ready_events(&self.session, 1);
        assert_eq!(events[0].transaction, self.transaction.to_string());
        let output = self.session.drain_output_handle(u32::MAX).assert_value("output");
        self.output = String::from_utf8_lossy(&output).into_owned();
        let output = &self.output;
        let seen = self.session.terminal_observation_handle().assert_value("read");
        let seen = seen.assert_value("observation");
        let pictures = seen.render_backend == "kitty";
        assert_eq!(seen.painted_backend, Some(seen.render_backend), "no repaint is owed");
        assert_eq!(seen.graphics_loss_reason.is_none(), pictures);
        assert!(!output.contains("a=q"), "the terminal is not asked about the page");
        if !pictures {
            assert_eq!(seen.graphics_proof, "cells");
            assert!(!output.contains("a=p") && !output.contains("a=t"), "no picture is sent");
        }
        pictures
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        dispose_with_retry(&self.session);
    }
}

fn tick(frame: u64) -> Vec<Mutation> {
    vec![Mutation::SetText {
        handle: handle(COUNTER),
        text: bounded_text(&format!("frame {frame}")),
    }]
}

#[test]
fn a_page_over_a_limit_stays_in_cells_and_gets_pictures_in_the_commit_that_makes_it_fit() {
    let mut page = Page::over_the_limit();
    let small = (TOO_MANY..2 * TOO_MANY).flat_map(|index| layer(index, (1, 1))).collect();
    assert!(!page.commit(small), "as many layers of one cell change nothing");
    for frame in 0..20 {
        assert!(!page.commit(tick(frame)), "frame {frame} leaves the cells");
    }
    let half = (0..TOO_MANY).map(without).collect();
    assert!(page.commit(half), "the commit that halves the page draws pictures");
    assert!(page.output.contains("a=t") && page.output.contains("a=p"), "and sends them");
    for frame in 0..5 {
        assert!(page.commit(tick(frame)), "frame {frame} keeps the pictures");
    }
}

#[test]
fn a_page_around_a_limit_does_not_change_sides() {
    let mut page = Page::over_the_limit();
    let mut top = 0;
    let mut next = TOO_MANY;
    for round in 0..10 {
        assert!(!page.commit(vec![without(top)]), "round {round}: just under the limit");
        (top, next) = (next, next + 1);
        assert!(!page.commit(wide(top)), "round {round}: just over it");
    }
    let small = layer(next, (1, 1)).into_iter();
    let mostly_gone = (1..TOO_MANY).chain([top]).map(without).chain(small).collect();
    assert!(page.commit(mostly_gone), "well under the limit");
}
