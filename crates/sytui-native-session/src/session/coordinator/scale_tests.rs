//! The nodes each commit stage visits for a one-node change, at two sizes of the same scene.

use std::sync::Arc;

use sytui_engine::{
    Engine, EngineResult, RichStyleBudget, SHARED_BLOCK, StageVisits, StyleLocalVariantContext,
    StyleStates, take_visits,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use super::{PreviousReceipt, apply_pending_commit};
use crate::session::types::ViewportSnapshot;
use crate::session::{
    AuthoritySnapshot, CommitContext, NativeInputDispatcher, NativeTerminal, PendingCommit,
};
use crate::types::{KeptGeometry, TargetBindings};

/// All are past the first stretch of boxes, which the view is in, and end at the same place of a
/// stretch: of the last one a new box has all others looked at again.
const SIZES: [u64; 3] = [200, 5_064, 20_040];
const SMALL: u64 = 150;
const LARGE: u64 = 600;
const COLUMNS: u16 = 40;
const ROWS: u16 = 10;
/// The first row, its text, and the row beside it.
const ROW: u64 = 2;
const LABEL: u64 = 3;
/// `bg-red-500/50` and `hover:bg-red-500`.
const BG_RED: u32 = 10;
const HOVER_BG_RED: u32 = 18;

pub(super) struct Unlimited;

impl RichStyleBudget for Unlimited {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

pub(super) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

pub(super) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(super) fn property(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(node), name: text(name), value }
}

pub(super) fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn attach(node: u64, program_ids: &[u32]) -> Mutation {
    Mutation::AttachPrograms {
        handle: handle(node),
        program_ids: program_ids.to_vec(),
        theme_scope_id: 0,
    }
}

fn program(index: u32) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
    let source = std::fs::read_to_string(path).expect("fixture");
    let hex = source
        .split("\"wireHex\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .expect("wire hex");
    (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex digit"))
        .collect()
}

/// A session's presented engine with what its last commit derived.
struct Presented {
    engine: Engine,
    terminal: NativeTerminal,
    transaction: u64,
    context: CommitContext,
    geometry: Arc<KeptGeometry>,
    authority: AuthoritySnapshot,
    dispatcher: NativeInputDispatcher,
    focused: Option<HostHandle>,
    hovered: Option<u64>,
}

pub(super) fn pending(
    transaction: u64,
    context: CommitContext,
    mut operations: Vec<Mutation>,
) -> PendingCommit {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    PendingCommit {
        batch: batch_of(operations),
        context,
        viewport: ViewportSnapshot { columns: COLUMNS, rows: ROWS },
        transaction,
        recovery_for: None,
        resident_bytes: 0,
        rich_resident_bytes: 0,
    }
}

/// One batch of as many operations as a commit of several wire batches has.
fn batch_of(operations: Vec<Mutation>) -> MutationBatch {
    let limit =
        usize::try_from(sytui_protocol::Limits::default().max_records()).expect("limit") - 1;
    let commit = operations.last().cloned().expect("commit");
    let batches = operations[..operations.len() - 1].chunks(limit).map(|chunk| {
        let chunk = chunk.iter().cloned().chain([commit.clone()]).collect();
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, chunk).expect("batch")
    });
    let batches: Vec<_> = batches.collect();
    if batches.is_empty() {
        return MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    }
    MutationBatch::join(batches).expect("batches")
}

fn row_state(hovered: bool) -> StyleLocalVariantContext {
    let mut state = StyleLocalVariantContext::new();
    state.add_group("").expect("group");
    state.with_hover(hovered)
}

/// Every row is a hit region with a group marker, as a list of pressable rows reports it.
fn context(rows: u64) -> CommitContext {
    let mut style_states = StyleStates::default();
    let mut target_bindings = Vec::new();
    for row in 0..rows {
        let id = ROW + row * 2;
        style_states.insert(handle(id).node(), 1, row_state(false));
        target_bindings.push(crate::TargetBinding {
            public_node: id,
            native_node: id,
            generation: 1,
        });
    }
    CommitContext {
        columns: COLUMNS,
        rows: ROWS,
        hover_capable: Some(true),
        style_states: Arc::new(style_states),
        target_bindings: Arc::new(target_bindings.into_iter().collect()),
        ..CommitContext::default()
    }
}

impl Presented {
    /// A root of one-row views, each with a role, a hover program and a text.
    fn list(rows: u64) -> Self {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "direction", PropertyValue::Text(text("column"))),
            style(1, "overflow", PropertyValue::Text(text("hidden"))),
            Mutation::RegisterPrograms { packets: vec![program(10), program(16)] },
        ];
        for row in 0..rows {
            let (view, label) = (ROW + row * 2, LABEL + row * 2);
            operations.extend([
                Mutation::CreateView { handle: handle(view), parent: handle(1) },
                style(view, "height", PropertyValue::Integer(1)),
                style(view, "width", PropertyValue::Integer(20)),
                style(view, "flex-shrink", PropertyValue::Integer(0)),
                property(view, "semanticRole", PropertyValue::Text(text("option"))),
                attach(view, &[HOVER_BG_RED]),
                Mutation::CreateText {
                    handle: handle(label),
                    parent: handle(view),
                    text: text("ready"),
                },
            ]);
        }
        let mut engine = Engine::new();
        let terminal =
            NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024).expect("terminal");
        let context = context(rows);
        let mut pending = pending(1, context.clone(), operations);
        let previous = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
        let applied = apply_pending_commit(
            &mut engine,
            &mut pending,
            &terminal,
            None,
            previous,
            &mut Unlimited,
            &mut None,
        )
        .expect("scene");
        let (_, _, authority, dispatcher, _, focused, _, geometry) = applied;
        Self {
            engine,
            terminal,
            transaction: 1,
            context,
            geometry,
            authority,
            dispatcher: dispatcher.expect("routes"),
            focused,
            hovered: None,
        }
    }

    /// Say, as the host does, only what changed: which row is hovered now.
    fn hover(&mut self, row: Option<u64>) {
        let states = Arc::make_mut(&mut self.context.style_states);
        if let Some(left) = std::mem::replace(&mut self.hovered, row) {
            states.insert(handle(left).node(), 1, row_state(false));
        }
        if let Some(row) = row {
            states.insert(handle(row).node(), 1, row_state(true));
        }
    }

    /// The nodes visited to commit `operations`.
    fn commit(&mut self, operations: Vec<Mutation>) -> StageVisits {
        let context = self.context.clone();
        self.transaction += 1;
        let mut pending = pending(self.transaction, context.clone(), operations);
        let mut candidate = self.engine.fork_for_commit();
        let previous = PreviousReceipt {
            authority: Some(&self.authority),
            dispatcher: Some(&self.dispatcher),
            geometry: Some((&self.context, &self.geometry)),
        };
        let _earlier = take_visits();
        let applied = apply_pending_commit(
            &mut candidate,
            &mut pending,
            &self.terminal,
            self.focused,
            previous,
            &mut Unlimited,
            &mut None,
        )
        .expect("commit");
        let (_, _, authority, dispatcher, _, focused, _, geometry) = applied;
        geometry.packed_delta_from(&self.geometry).expect("delta");
        let visits = take_visits();
        self.engine = candidate;
        self.context = context;
        self.geometry = geometry;
        self.authority = authority;
        self.dispatcher = dispatcher.unwrap_or_else(|| {
            NativeInputDispatcher::from_engine(&self.engine, &self.context.target_bindings)
                .expect("routes")
        });
        self.focused = focused;
        visits
    }

    /// Say, as the host does, that the node `id` takes the pointer, or that it is gone.
    fn bind(&mut self, id: u64, is_there: bool) {
        let binding = crate::TargetBinding { public_node: id, native_node: id, generation: 1 };
        let (bound, gone) = if is_there { (vec![binding], vec![]) } else { (vec![], vec![id]) };
        self.context.target_bindings =
            TargetBindings::merged(&self.context.target_bindings, bound, &gone).expect("bindings");
    }

    fn background(&self, node: u64) -> Option<PropertyValue> {
        self.engine.node(handle(node)).expect("node").styles().get("background").cloned()
    }
}

/// Runs `change` on the same list at several sizes, after a first commit of it that settles what
/// a first use builds, and asserts the visits do not follow the size.
#[track_caller]
fn assert_independent_of_size(
    change: impl Fn(&mut Presented, u64, u64) -> StageVisits,
) -> StageVisits {
    let measured = SIZES.map(|rows| {
        let mut presented = Presented::list(rows);
        change(&mut presented, rows, 0);
        change(&mut presented, rows, 1)
    });
    let of_nodes = |visits| StageVisits { stretches: 0, ..visits };
    for (rows, visits) in SIZES.into_iter().zip(measured) {
        assert_eq!(
            of_nodes(measured[0]),
            of_nodes(visits),
            "visits at {} and {rows} rows",
            SIZES[0]
        );
        // Two boxes for each row, and the region of a stretch is looked at a few times in a commit.
        let stretches = usize::try_from(rows * 2).expect("rows").div_ceil(SHARED_BLOCK) + 1;
        assert!(visits.stretches <= 4 * stretches, "{} of {stretches} stretches", visits.stretches);
    }
    measured[0]
}

#[test]
fn a_typed_character_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, _, round| {
        let value = ["reedy", "ready"][usize::try_from(round).expect("round")];
        presented.commit(vec![
            Mutation::SetText { handle: handle(LABEL), text: text(value) },
            property(LABEL, "value", PropertyValue::Text(text(value))),
            property(LABEL, "semanticValue", PropertyValue::Text(text(value))),
            property(
                LABEL,
                "inputCursor",
                PropertyValue::Integer(i64::try_from(round).expect("round") + 1),
            ),
        ])
    });
}

#[test]
fn typing_beside_a_small_button_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, rows, round| {
        let row = ROW + 2 * (rows - 1);
        if round == 0 {
            presented.commit(vec![property(row, "hitSlop", PropertyValue::Integer(48))]);
        }
        let value = ["reedy!", "ready"][usize::try_from(round).expect("round")];
        presented.commit(vec![Mutation::SetText { handle: handle(LABEL), text: text(value) }])
    });
}

#[test]
fn a_scrolled_line_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, rows, round| {
        if round == 0 {
            let scrolls = |node| style(node, "overflow", PropertyValue::Text(text("scroll")));
            let mut setup = vec![scrolls(1)];
            // Rows that scroll by themselves come into view and leave it.
            setup.extend((0..rows).map(|row| scrolls(ROW + 2 * row)));
            presented.commit(setup);
        }
        let offset = i64::try_from(round).expect("round") + 1;
        presented.commit(vec![property(1, "offsetRow", PropertyValue::Integer(offset))])
    });
}

const APPENDED: u64 = 900_000;

/// Appends a row with a text to the list.
fn append(presented: &mut Presented, round: u64) -> StageVisits {
    let (view, label) = (APPENDED + 2 * round, APPENDED + 1 + 2 * round);
    presented.bind(view, true);
    presented.commit(vec![
        Mutation::CreateView { handle: handle(view), parent: handle(1) },
        style(view, "height", PropertyValue::Integer(1)),
        style(view, "flex-shrink", PropertyValue::Integer(0)),
        Mutation::CreateText { handle: handle(label), parent: handle(view), text: text("new") },
    ])
}

#[test]
fn an_appended_row_visits_the_same_nodes_at_any_tree_size() {
    let visits = assert_independent_of_size(|presented, _, round| append(presented, round));
    assert!((1..4 * SHARED_BLOCK).contains(&visits.told), "{visits:?}");
}

#[test]
fn a_row_appended_to_a_list_with_boxes_stacked_apart_visits_the_same_nodes_at_any_tree_size() {
    let visits = assert_independent_of_size(|presented, _, round| {
        if round == 0 {
            presented.commit(vec![
                style(ROW, "position", PropertyValue::Text(text("relative"))),
                style(ROW, "z-index", PropertyValue::Integer(1)),
                style(ROW + 2, "position", PropertyValue::Text(text("relative"))),
                style(LABEL + 2, "z-index", PropertyValue::Integer(-1)),
                style(ROW + 4, "opacity", PropertyValue::Integer(90)),
            ]);
        }
        append(presented, round)
    });
    assert!((1..4 * SHARED_BLOCK).contains(&visits.told) && visits.names > 0, "{visits:?}");
}

#[test]
fn a_removed_last_row_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, _, round| {
        append(presented, round);
        let view = APPENDED + 2 * round;
        presented.bind(view, false);
        presented.commit(vec![Mutation::Delete { handle: handle(view) }])
    });
}

#[test]
fn a_row_that_comes_or_goes_builds_the_hit_regions_of_no_other() {
    let [small, large] = [SMALL, LARGE].map(|rows| {
        let mut presented = Presented::list(rows);
        let added = |round: u64| {
            let (view, label) = (900_000 + 2 * round, 900_001 + 2 * round);
            vec![
                Mutation::CreateView { handle: handle(view), parent: handle(1) },
                style(view, "height", PropertyValue::Integer(1)),
                Mutation::CreateText {
                    handle: handle(label),
                    parent: handle(view),
                    text: text("new"),
                },
                Mutation::InsertBefore {
                    parent: handle(1),
                    child: handle(view),
                    before: handle(ROW + 2),
                },
            ]
        };
        presented.commit(added(0));
        let comes = presented.commit(added(1)).hit_regions;
        let goes = presented.commit(vec![Mutation::Delete { handle: handle(900_000) }]);
        [comes, goes.hit_regions]
    });
    assert_eq!(small, large, "hit regions built at {SMALL} and {LARGE} rows");
}

#[test]
fn a_colour_class_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, _, round| {
        let programs: &[u32] = if round == 0 { &[HOVER_BG_RED, BG_RED] } else { &[HOVER_BG_RED] };
        let visits = presented.commit(vec![attach(ROW, programs)]);
        assert_eq!(presented.background(ROW).is_some(), round == 0);
        visits
    });
}

#[test]
fn a_moved_hover_visits_the_same_nodes_at_any_tree_size() {
    assert_independent_of_size(|presented, _, round| {
        let hovered = ROW + round * 2;
        presented.hover(Some(hovered));
        let visits = presented.commit(vec![]);
        assert!(presented.background(hovered).is_some(), "the hovered row is painted");
        assert_eq!(presented.background(ROW).is_some(), round == 0, "the left row is not");
        visits
    });
}

#[test]
fn a_new_node_does_not_look_for_callbacks_in_a_tree_without_any() {
    let mut presented = Presented::list(SMALL);
    let visits = presented.commit(vec![
        Mutation::CreateView { handle: handle(900_000), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(900_000) },
    ]);
    assert_eq!(visits.routes, 0);
}
