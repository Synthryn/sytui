//! The engine holds the hit regions of what shows, which depend on boxes that do not.

use std::sync::Arc;

use sytui_engine::{Engine, InteractionRect};
use sytui_protocol::{Mutation, PropertyValue};

use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::session::{CommitContext, NativeTerminal};
use crate::types::KeptGeometry;

const COLUMNS: u16 = 40;
const ROWS: u16 = 10;
const LIST: u64 = 1;
const ROW_COUNT: u64 = 40;
/// A control of one cell below the line of the row that holds it.
const CONTROL: u64 = 900;

const fn row(index: u64) -> u64 {
    2 + index
}

struct List {
    engine: Engine,
    terminal: NativeTerminal,
    context: CommitContext,
    geometry: Option<Arc<KeptGeometry>>,
    transaction: u64,
}

impl List {
    /// Rows of one cell each in a list as high as the screen. The third holds a control of one
    /// cell, one line below it, that asks for a hit area of six cells by three.
    fn new() -> Self {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(LIST) },
            style(LIST, "direction", PropertyValue::Text(text("column"))),
            style(LIST, "overflow", PropertyValue::Text(text("scroll"))),
        ];
        for index in 0..ROW_COUNT {
            operations.extend([
                Mutation::CreateView { handle: handle(row(index)), parent: handle(LIST) },
                style(row(index), "height", PropertyValue::Integer(1)),
                style(row(index), "flex-shrink", PropertyValue::Integer(0)),
                style(row(index), "width", PropertyValue::Integer(20)),
            ]);
        }
        operations.extend([
            style(row(2), "position", PropertyValue::Text(text("relative"))),
            Mutation::CreateView { handle: handle(CONTROL), parent: handle(row(2)) },
            style(CONTROL, "position", PropertyValue::Text(text("absolute"))),
            style(CONTROL, "top", PropertyValue::Integer(1)),
            style(CONTROL, "left", PropertyValue::Integer(5)),
            style(CONTROL, "width", PropertyValue::Integer(1)),
            style(CONTROL, "height", PropertyValue::Integer(1)),
            property(CONTROL, "actionable", PropertyValue::Bool(true)),
            property(CONTROL, "hitSlop", PropertyValue::Integer(48)),
        ]);
        let binding =
            |node| crate::TargetBinding { public_node: node, native_node: node, generation: 1 };
        let nodes = (0..ROW_COUNT).map(row).chain([LIST, CONTROL]);
        let mut list = Self {
            engine: Engine::new(),
            terminal: NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024)
                .expect("terminal"),
            context: CommitContext {
                columns: COLUMNS,
                rows: ROWS,
                target_bindings: Arc::new(nodes.map(binding).collect()),
                ..CommitContext::default()
            },
            geometry: None,
            transaction: 0,
        };
        list.commit(operations);
        list
    }

    fn commit(&mut self, operations: Vec<Mutation>) {
        self.transaction += 1;
        let mut commit = pending(self.transaction, self.context.clone(), operations);
        let previous = PreviousReceipt {
            authority: None,
            dispatcher: None,
            geometry: self.geometry.as_ref().map(|geometry| (&self.context, geometry)),
        };
        let mut candidate = self.engine.fork_for_commit();
        let applied = apply_pending_commit(
            &mut candidate,
            &mut commit,
            &self.terminal,
            None,
            previous,
            &mut Unlimited,
            &mut None,
        );
        self.geometry = Some(applied.expect("commit").7);
        self.engine = candidate;
    }

    fn scroll_to(&mut self, offset: i64) {
        self.commit(vec![property(LIST, "offsetRow", PropertyValue::Integer(offset))]);
    }

    fn hit(&self, column: i64, row: i64) -> Option<u64> {
        let hit = self.engine.hit_test(column, row).expect("hit test");
        hit.map(|hit| hit.target().node().get())
    }
}

#[test]
fn only_what_shows_has_a_hit_region() {
    let mut list = List::new();
    for offset in [0, 1, 17, 30] {
        list.scroll_to(offset);
        let shown = list.engine.hit_region_count();
        // The list, its rows on the screen and the control.
        assert!((11..=12).contains(&shown), "{shown} regions at {offset}");
        for line in 0..i64::from(ROWS) {
            let expected = row(u64::try_from(offset + line).expect("row"));
            assert_eq!(list.hit(1, line), Some(expected), "line {line} at {offset}");
        }
    }
}

#[test]
fn a_pointer_stays_with_a_target_that_is_scrolled_out_of_view() {
    let mut list = List::new();
    let target = handle(row(1));
    list.engine.capture_pointer(7, target).expect("capture");
    let held = |list: &List| {
        let hit = list.engine.resolve_pointer_hit(7, 15, 4).expect("hit");
        hit.map(|hit| (hit.target().node().get(), hit.captured()))
    };
    assert_eq!(held(&list), Some((row(1), true)));
    list.scroll_to(12);
    // What is not there cannot be hit, as before; the pointer is still its own.
    assert_eq!(held(&list), Some((row(16), false)));
    assert_eq!(list.engine.captured_pointer(7), Some(target));
    list.scroll_to(1);
    assert_eq!(held(&list), Some((row(1), true)));
    list.commit(vec![style(row(1), "disabled", PropertyValue::Bool(true))]);
    assert_eq!(list.engine.captured_pointer(7), None);
}

#[test]
fn a_hit_area_is_cut_to_what_shows_of_the_box_around_its_control() {
    let mut list = List::new();
    let area = |list: &List| {
        let index = list.engine.hit_test_snapshot();
        let at = index.position_of(handle(CONTROL)).expect("the control has a region");
        index.region(at).and_then(|region| region.slop)
    };
    list.commit(vec![style(row(2), "height", PropertyValue::Integer(2))]);
    assert_eq!(area(&list), Some(InteractionRect::new(3, 2, 6, 2)));
    let targets = |list: &List, line| [2, 3, 5, 8, 9].map(|column| list.hit(column, line));
    let around = [Some(row(2)), Some(CONTROL), Some(CONTROL), Some(CONTROL), Some(row(2))];
    assert_eq!([2, 3].map(|line| targets(&list, line)), [around; 2]);
    // The first line of the row is right above the screen now.
    list.scroll_to(3);
    assert_eq!(area(&list), Some(InteractionRect::new(3, 0, 6, 1)));
    assert_eq!(targets(&list, 0), around);
    assert_eq!(targets(&list, 1), [Some(row(3)); 5]);
}
