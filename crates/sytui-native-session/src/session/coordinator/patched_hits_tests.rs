//! A commit that patches the hit regions of the one before answers every cell as one that builds
//! them all again.

use std::sync::Arc;

use sytui_engine::{
    Engine, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayRule, LayoutOverlaySide, take_visits,
};
use sytui_protocol::{HostHandle, Mutation, PropertyValue};

use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::NativeInteractionGeometry;
use crate::session::{
    AuthoritySnapshot, CommitContext, NativeInputDispatcher, NativeTerminal, PendingCommit,
};

const COLUMNS: u16 = 40;
const ROWS: u16 = 10;
const LIST: u64 = 2;
const MENU: u64 = 3;
const PAGES: u64 = 10;
const COMMITS: u64 = 30;

struct Random(u64);

impl Random {
    /// A number below `limit`.
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % limit as u64).expect("small number")
    }

    fn pick(&mut self, rows: &[u64]) -> Option<u64> {
        (!rows.is_empty()).then(|| rows[self.below(rows.len())])
    }
}

/// A row holds a field as wide as its text, a button smaller than its hit area and a label.
const PARTS: u64 = 4;
const fn field(row: u64) -> u64 {
    row + 1
}
const fn button(row: u64) -> u64 {
    row + 2
}
const fn label(row: u64) -> u64 {
    row + 3
}

struct Page {
    random: Random,
    engine: Engine,
    terminal: NativeTerminal,
    transaction: u64,
    context: CommitContext,
    geometry: Option<Arc<NativeInteractionGeometry>>,
    authority: Option<AuthoritySnapshot>,
    dispatcher: Option<NativeInputDispatcher>,
    focused: Option<HostHandle>,
    rows: Vec<u64>,
    next_node: u64,
    menu_at: Option<u64>,
}

impl Page {
    fn new(seed: u64) -> Self {
        let mut page = Self {
            random: Random(seed * 0x9e37_79b9 + 1),
            engine: Engine::new(),
            terminal: NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024)
                .expect("terminal"),
            transaction: 0,
            context: CommitContext::default(),
            geometry: None,
            authority: None,
            dispatcher: None,
            focused: None,
            rows: Vec::new(),
            next_node: 10,
            menu_at: None,
        };
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "direction", PropertyValue::Text(text("column"))),
            Mutation::CreateView { handle: handle(LIST), parent: handle(1) },
            style(LIST, "height", PropertyValue::Integer(7)),
            style(LIST, "direction", PropertyValue::Text(text("column"))),
            style(LIST, "overflow", PropertyValue::Text(text("scroll"))),
            Mutation::CreateView { handle: handle(MENU), parent: handle(1) },
            property(MENU, "overlay", PropertyValue::Bool(true)),
            style(MENU, "width", PropertyValue::Integer(9)),
            style(MENU, "height", PropertyValue::Integer(3)),
        ];
        for _ in 0..12 {
            operations.extend(page.added_row());
        }
        page.commit(operations);
        page
    }

    fn added_row(&mut self) -> Vec<Mutation> {
        let row = self.next_node;
        self.next_node += PARTS;
        self.rows.push(row);
        let height = 1 + i64::try_from(self.random.below(2)).expect("small number");
        let slop = [16, 24, 48, 64][self.random.below(4)];
        // A row that scrolls by itself is anchored to what it shows, as long as it is in view.
        let overflow = ["visible", "scroll"][self.random.below(2)];
        vec![
            Mutation::CreateView { handle: handle(row), parent: handle(LIST) },
            style(row, "direction", PropertyValue::Text(text("row"))),
            style(row, "height", PropertyValue::Integer(height)),
            style(row, "flex-shrink", PropertyValue::Integer(0)),
            style(row, "overflow", PropertyValue::Text(text(overflow))),
            Mutation::CreateText {
                handle: handle(field(row)),
                parent: handle(row),
                text: text("a"),
            },
            Mutation::CreateView { handle: handle(button(row)), parent: handle(row) },
            style(button(row), "width", PropertyValue::Integer(3)),
            style(button(row), "height", PropertyValue::Integer(1)),
            property(button(row), "actionable", PropertyValue::Bool(true)),
            property(button(row), "hitSlop", PropertyValue::Integer(slop)),
            Mutation::CreateText {
                handle: handle(label(row)),
                parent: handle(row),
                text: text("label"),
            },
        ]
    }

    /// One change of a page in use: mostly typing and scrolling, sometimes more.
    fn change(&mut self) -> Vec<Mutation> {
        if self.menu_at.is_some() && self.random.below(2) == 0 {
            self.menu_at = None;
            return Vec::new();
        }
        let Some(row) = self.random.pick(&self.rows) else { return self.added_row() };
        match self.random.below(12) {
            0..5 => {
                let typed = "typed text".get(..self.random.below(10)).unwrap_or_default();
                vec![
                    Mutation::SetText { handle: handle(field(row)), text: text(typed) },
                    property(field(row), "value", PropertyValue::Text(text(typed))),
                    property(field(row), "semanticValue", PropertyValue::Text(text(typed))),
                ]
            }
            5..8 => {
                let offset = i64::try_from(self.random.below(12)).expect("small number");
                vec![property(LIST, "offsetRow", PropertyValue::Integer(offset))]
            }
            8 => self.added_row(),
            9 => {
                self.rows.retain(|held| *held != row);
                if self.menu_at == Some(row) {
                    self.menu_at = None;
                }
                vec![Mutation::Delete { handle: handle(row) }]
            }
            10 => {
                self.menu_at = Some(row);
                Vec::new()
            }
            _ => {
                let width = 1 + i64::try_from(self.random.below(8)).expect("small number");
                vec![style(button(row), "width", PropertyValue::Integer(width))]
            }
        }
    }

    fn context(&self) -> CommitContext {
        let nodes = self.rows.iter().flat_map(|row| *row..*row + PARTS);
        let binding =
            |node| crate::TargetBinding { public_node: node, native_node: node, generation: 1 };
        let overlays = self.menu_at.map(|row| {
            let under_the_button = LayoutOverlayRule::Anchored {
                anchor: button(row),
                side: LayoutOverlaySide::Bottom,
                align: LayoutOverlayAlign::Start,
                offset: 0,
                cross_offset: 0,
                flip: true,
                padding: 0,
            };
            LayoutOverlay::placed(90, MENU, MENU, under_the_button, 1)
        });
        CommitContext {
            columns: COLUMNS,
            rows: ROWS,
            target_bindings: Arc::new([LIST, MENU].into_iter().chain(nodes).map(binding).collect()),
            overlays: overlays.into_iter().collect(),
            ..CommitContext::default()
        }
    }

    /// Commits `operations` after the last commit, then the same page again with nothing kept from
    /// it, and compares the two. Returns whether the first patched the hit regions instead of
    /// building them.
    fn commit(&mut self, operations: Vec<Mutation>) -> bool {
        let context = self.context();
        let mut candidate = self.engine.fork_for_commit();
        let previous = PreviousReceipt {
            authority: self.authority.as_ref(),
            dispatcher: self.dispatcher.as_ref(),
            geometry: self.geometry.as_ref().map(|geometry| (&self.context, geometry)),
        };
        self.transaction += 1;
        let mut next = pending(self.transaction, context.clone(), operations);
        let _earlier = take_visits();
        let changed = apply(&mut candidate, &self.terminal, &mut next, self.focused, previous);
        let patched = take_visits().hit_regions == 0;

        let mut rebuilt = candidate.fork_for_commit();
        let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
        self.transaction += 1;
        let mut again = pending(self.transaction, context.clone(), Vec::new());
        let fresh = apply(&mut rebuilt, &self.terminal, &mut again, changed.focused, none);

        assert_eq!(changed.geometry.placements, fresh.geometry.placements);
        assert_eq!(changed.geometry.hit_regions, fresh.geometry.hit_regions);
        let (held, built) = (candidate.hit_test_snapshot(), rebuilt.hit_test_snapshot());
        assert_eq!(held.region_count(), built.region_count());
        for index in 0..held.region_count() {
            assert_eq!(held.region(index), built.region(index));
        }
        for row in 0..i64::from(ROWS) {
            for column in 0..i64::from(COLUMNS) {
                assert_eq!(
                    held.hit_test(column, row).expect("hit"),
                    built.hit_test(column, row).expect("hit"),
                    "column {column}, row {row} after commit {}",
                    self.transaction - 1
                );
            }
        }
        drop((held, built));
        self.engine = rebuilt;
        self.context = context;
        self.geometry = Some(fresh.geometry);
        self.authority = Some(fresh.authority);
        self.dispatcher = fresh.dispatcher;
        self.focused = fresh.focused;
        patched
    }
}

struct Applied {
    geometry: Arc<NativeInteractionGeometry>,
    authority: AuthoritySnapshot,
    dispatcher: Option<NativeInputDispatcher>,
    focused: Option<HostHandle>,
}

fn apply(
    engine: &mut Engine,
    terminal: &NativeTerminal,
    commit: &mut PendingCommit,
    focused: Option<HostHandle>,
    previous: PreviousReceipt<'_>,
) -> Applied {
    let applied = apply_pending_commit(
        engine,
        commit,
        terminal,
        focused,
        previous,
        &mut Unlimited,
        &mut None,
    )
    .expect("commit");
    let (event, _, authority, dispatcher, _, focused, _, shared) = applied;
    let geometry = shared.unwrap_or_else(|| Arc::new(event.applied.expect("applied").geometry));
    Applied { geometry, authority, dispatcher, focused }
}

#[test]
fn patched_hit_regions_answer_every_cell_like_rebuilt_ones() {
    let mut patched = 0;
    for seed in 1..=PAGES {
        let mut page = Page::new(seed);
        for _ in 0..COMMITS {
            let operations = page.change();
            patched += u64::from(page.commit(operations));
        }
    }
    // Most commits of a page in use only type or scroll, and those are patched.
    assert!(patched > PAGES * COMMITS / 3, "only {patched} commits were patched");
}
