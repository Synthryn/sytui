//! A commit that patches the hit regions of the one before answers every cell as one that builds
//! them all again.

use std::{collections::BTreeMap, sync::Arc};

use sytui_engine::{
    Engine, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayRule, LayoutOverlaySide,
    StyleCacheNodeIdentity, StyleLocalVariantContext, StyleStates, take_visits,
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

pub(super) struct Random(u64);

impl Random {
    pub(super) const fn new(seed: u64) -> Self {
        Self(seed * 0x9e37_79b9 + 1)
    }

    /// A number below `limit`.
    pub(super) fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % limit as u64).expect("small number")
    }

    pub(super) fn pick(&mut self, rows: &[u64]) -> Option<u64> {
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

/// What hovering a button or a row can change. The first two only paint.
const HOVERS: [(&str, &str); 14] = [
    ("background-color", "red"),
    ("color", "blue"),
    ("min-width", "56px"),
    ("padding-left", "16px"),
    ("margin-left", "24px"),
    ("visibility", "hidden"),
    ("pointer-events", "none"),
    ("display", "none"),
    ("position", "relative"),
    ("z-index", "5"),
    ("opacity", "0.5"),
    ("overflow", "hidden"),
    ("translate", "16px 0"),
    ("order", "-1"),
];

/// The record of a class that sets `property` while its element is hovered.
fn hover_program(id: usize, (property, value): (&str, &str)) -> Vec<u8> {
    let number = |packet: &mut Vec<u8>, value: usize| {
        packet.extend(u32::try_from(value).expect("small number").to_le_bytes());
    };
    let word = |packet: &mut Vec<u8>, value: &str| {
        number(packet, value.len());
        packet.extend(value.bytes());
    };
    let mut packet = b"SYTP\x00\x00\x04\x00".to_vec();
    number(&mut packet, id);
    word(&mut packet, "class");
    word(&mut packet, &format!("hover:{property}"));
    number(&mut packet, 1);
    word(&mut packet, property);
    word(&mut packet, value);
    packet.push(0);
    word(&mut packet, "utilities");
    // The specificity and the order of the rule.
    for part in [0, 2, 0, id] {
        number(&mut packet, part);
    }
    packet.push(3);
    word(&mut packet, "hover");
    word(&mut packet, "self");
    packet.push(0);
    // No filter and no custom properties.
    number(&mut packet, 0);
    number(&mut packet, 0);
    word(&mut packet, "tailwindcss@4.3.5");
    word(&mut packet, "test");
    word(&mut packet, ".hover:hover");
    packet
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
    hovered: Option<u64>,
    /// The buttons and rows by the index of what hovering them changes.
    hovers: BTreeMap<u64, usize>,
}

impl Page {
    fn new(seed: u64) -> Self {
        let mut page = Self {
            random: Random::new(seed),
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
            hovered: None,
            hovers: BTreeMap::new(),
        };
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::RegisterPrograms {
                packets: (1..).zip(HOVERS).map(|(id, hover)| hover_program(id, hover)).collect(),
            },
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
        let hovers = [row, button(row)].map(|node| (node, self.random.below(HOVERS.len())));
        self.hovers.extend(hovers);
        let attached = hovers.map(|(node, hover)| Mutation::AttachPrograms {
            handle: handle(node),
            program_ids: vec![u32::try_from(hover + 1).expect("small number")],
            theme_scope_id: 0,
        });
        let mut operations = vec![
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
        ];
        operations.extend(attached);
        operations
    }

    /// The pointer goes to `node`: as a control does, both nodes say so in a property too.
    fn hover(&mut self, node: Option<u64>) -> Vec<Mutation> {
        let name = || text("data-hovered");
        let left = std::mem::replace(&mut self.hovered, node)
            .map(|node| Mutation::RemoveProperty { handle: handle(node), name: name() });
        let value = || PropertyValue::Text(text("true"));
        let entered = node.map(|node| property(node, "data-hovered", value()));
        left.into_iter().chain(entered).collect()
    }

    /// One change of a page in use: mostly typing and scrolling, sometimes more.
    fn change(&mut self) -> Vec<Mutation> {
        if self.menu_at.is_some() && self.random.below(2) == 0 {
            self.menu_at = None;
            return Vec::new();
        }
        let Some(row) = self.random.pick(&self.rows) else { return self.added_row() };
        match self.random.below(21) {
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
                if self.hovered.is_some_and(|node| (row..row + PARTS).contains(&node)) {
                    self.hovered = None;
                }
                vec![Mutation::Delete { handle: handle(row) }]
            }
            10 => {
                self.menu_at = Some(row);
                Vec::new()
            }
            11 => {
                let slop = [0, 32, 80][self.random.below(3)];
                vec![property(button(row), "hitSlop", PropertyValue::Integer(slop))]
            }
            12..=16 => {
                let over = [None, Some(row), Some(button(row))][self.random.below(3)];
                self.hover(over)
            }
            18..=20 => {
                let mut added = self.added_row();
                added.push(Mutation::InsertBefore {
                    parent: handle(LIST),
                    child: handle(self.next_node - PARTS),
                    before: handle(row),
                });
                added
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
        let state = |node| StyleLocalVariantContext::new().with_hover(self.hovered == Some(node));
        let states = self.rows.iter().flat_map(|row| [*row, button(*row)]);
        let states = states
            .map(|node| (StyleCacheNodeIdentity::new(node, 1), state(node)))
            .collect::<Vec<_>>();
        CommitContext {
            style_states: Arc::new(StyleStates::from_evidence(&states).expect("states")),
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
        // A commit that deletes looks through the regions held for those of the deleted nodes.
        let deletes = operations.iter().any(|change| matches!(change, Mutation::Delete { .. }));
        let searched = if deletes { candidate.hit_test_snapshot().region_count() } else { 0 };
        let previous = PreviousReceipt {
            authority: self.authority.as_ref(),
            dispatcher: self.dispatcher.as_ref(),
            geometry: self.geometry.as_ref().map(|geometry| (&self.context, geometry)),
        };
        self.transaction += 1;
        let mut next = pending(self.transaction, context.clone(), operations);
        let _earlier = take_visits();
        let changed = apply(&mut candidate, &self.terminal, &mut next, self.focused, previous);
        let patched = take_visits().hit_regions < searched + candidate.node_count();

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
    // Most commits of a page in use only type, scroll or hover, and those are patched.
    assert!(patched > PAGES * COMMITS / 3, "only {patched} commits were patched");
}

#[test]
fn a_row_that_comes_or_goes_builds_the_hit_regions_of_no_other() {
    let mut page = Page::new(3);
    let mut next = Random(7);
    for commit in 0..COMMITS {
        let row = page.random.pick(&page.rows).expect("row");
        let operations = if next.below(3) == 0 {
            page.rows.retain(|held| *held != row);
            vec![Mutation::Delete { handle: handle(row) }]
        } else {
            let mut added = page.added_row();
            let child = handle(page.next_node - PARTS);
            added.push(Mutation::InsertBefore { parent: handle(LIST), child, before: handle(row) });
            added
        };
        assert!(page.commit(operations), "commit {commit} built all");
    }
}

#[test]
fn hovering_a_control_builds_no_hit_region_unless_it_changes_what_is_hit() {
    let mut page = Page::new(1);
    for _ in 0..COMMITS {
        let row = page.added_row();
        page.commit(row);
    }
    let mut builds = BTreeMap::new();
    for (node, hover) in page.hovers.clone() {
        let entered = page.hover(Some(node));
        let entered = page.commit(entered);
        let left = page.hover(None);
        let left = page.commit(left);
        builds.entry(HOVERS[hover].0).or_insert((entered, left));
    }
    let patched = builds.iter().filter(|(_, patched)| **patched == (true, true));
    let patched = patched.map(|(hover, _)| *hover).collect::<Vec<_>>();
    assert_eq!(
        patched,
        [
            "background-color",
            "color",
            "margin-left",
            "min-width",
            "order",
            "overflow",
            "padding-left"
        ]
    );
    assert_eq!(builds.len(), HOVERS.len());
}
