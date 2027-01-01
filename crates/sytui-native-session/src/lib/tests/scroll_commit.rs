use super::{prelude::*, support::*};

const OPEN_FOCUSABLE: u64 = 3;
const OPEN_DISABLED: u64 = 4;
const PROGRAMS: u64 = 6;
/// `p-4` and `data-[state=open]:flex`.
const PROGRAM_IDS: [u32; 2] = [6, 22];

fn property(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(node), name: bounded_text(name), value }
}

fn offset_row(row: i64) -> Mutation {
    property(1, "offsetRow", PropertyValue::Integer(row))
}

fn role(node: u64) -> Mutation {
    property(node, "semanticRole", PropertyValue::Text(bounded_text("button")))
}

fn attach(program_ids: &[u32]) -> Mutation {
    Mutation::AttachPrograms {
        handle: handle(PROGRAMS),
        program_ids: program_ids.to_vec(),
        theme_scope_id: 0,
    }
}

fn program_fixture(index: u32) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
    let text = std::fs::read_to_string(path).assert_value("fixture");
    let hex = text
        .split("\"wireHex\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .assert_value("wire hex");
    (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).assert_value("hex digit"))
        .collect()
}

/// A two-row scroll area over one-row children: a focusable button (2) with a text (5), a
/// button that is focusable while opened (3), a focusable button that is disabled while
/// opened (4), a view that takes programs (6) and a text (7).
fn scene() -> Vec<u8> {
    let style = |node, name, value| Mutation::SetStyle {
        handle: handle(node),
        name: bounded_text(name),
        value,
    };
    let classes = |node, source| Mutation::SetStyleClasses {
        handle: handle(node),
        source: bounded_text(source),
    };
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(12)),
        style(1, "height", PropertyValue::Integer(2)),
        style(1, "direction", PropertyValue::Text(bounded_text("column"))),
        style(1, "overflow", PropertyValue::Text(bounded_text("scroll"))),
    ];
    for child in [2, OPEN_FOCUSABLE, OPEN_DISABLED, PROGRAMS] {
        operations.push(Mutation::CreateView { handle: handle(child), parent: handle(1) });
        operations.push(style(child, "height", PropertyValue::Integer(1)));
    }
    operations.extend([
        Mutation::CreateText { handle: handle(5), parent: handle(2), text: bounded_text("a") },
        Mutation::CreateText { handle: handle(7), parent: handle(1), text: bounded_text("b") },
        style(2, "focusable", PropertyValue::Bool(true)),
        classes(OPEN_FOCUSABLE, r"data-\[state\=open\]:focusable"),
        classes(OPEN_DISABLED, r"focusable data-\[state\=open\]:disabled"),
        role(2),
        role(OPEN_FOCUSABLE),
        role(OPEN_DISABLED),
        Mutation::RegisterPrograms { packets: vec![program_fixture(6), program_fixture(20)] },
    ]);
    wire(1, operations)
}

fn context(opened: Option<u64>) -> crate::NativeCommitContext {
    let style_states = opened.map(|node| {
        vec![crate::NativeStyleStateEvidence {
            node: node.to_string(),
            generation: String::from("1"),
            hover: None,
            focus: None,
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            data_states: Some(vec![crate::NativeStyleDataState {
                key: String::from("state"),
                value: String::from("open"),
            }]),
            aria: None,
            groups: None,
            peers: None,
            container: None,
            dir: None,
        }]
    });
    crate::NativeCommitContext { style_states, ..commit_context("1", "1", 12, 2) }
}

struct Applied {
    geometry_hash: String,
    native: crate::NativeAuthoritySnapshot,
}

/// Commits `bytes`. A debug build compares the observables of a later commit, which follow those
/// of the one before, with freshly read ones.
#[track_caller]
fn commit(session: &NativeSession, bytes: &[u8], opened: Option<u64>) -> Applied {
    session.commit_with_context_handle(bytes, context(opened)).assert_value("commit accepted");
    let event = drain_ready_events(session, 1).remove(0);
    let geometry_hash = event.applied.assert_value("applied commit").geometry.geometry_hash;
    let state = session.state.lock().assert_value("state lock");
    let applied = state.last_applied_commit.as_ref().assert_value("applied observables");
    Applied { geometry_hash, native: applied.observables.to_native() }
}

fn started() -> (NativeSession, Applied) {
    let session = NativeSession::with_event_limit(4);
    let built = commit(&session, &scene(), None);
    assert_eq!(built.native.focus.order, ["2", "4"]);
    (session, built)
}

#[test]
fn scroll_only_commit_keeps_the_semantics_and_moves_the_geometry() {
    let (session, built) = started();
    let scrolled = commit(&session, &wire(2, vec![offset_row(1)]), None);

    assert_eq!(scrolled.native.focus.order, built.native.focus.order);
    assert_ne!(scrolled.geometry_hash, built.geometry_hash, "the scrolled content moved");
    assert_eq!(scrolled.native.semantic_snapshot.revision, "2");
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn semantic_bounds_are_the_cells_a_node_shows_now() {
    let (session, _) = started();
    let shown = |session: &NativeSession| {
        let snapshot = session.authority_snapshot_handle().assert_value("query");
        let nodes = snapshot.assert_value("snapshot").semantic_snapshot.nodes;
        nodes
            .into_iter()
            .map(|node| (node.id, node.bounds.map(|bounds| (bounds.row, bounds.height))))
            .collect::<Vec<_>>()
    };
    let row = |id: &str, bounds| (id.to_owned(), bounds);
    assert_eq!(shown(&session), [row("2", Some((0, 1))), row("3", Some((1, 1))), row("4", None)]);
    commit(&session, &wire(2, vec![offset_row(1)]), None);
    assert_eq!(shown(&session), [row("2", None), row("3", Some((0, 1))), row("4", Some((1, 1)))]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn scroll_commit_that_also_changes_semantics_gives_the_node_its_place() {
    let (session, built) = started();
    let changed = commit(&session, &wire(2, vec![offset_row(1), role(PROGRAMS)]), None);

    let ids = |applied: &Applied| {
        applied
            .native
            .semantic_snapshot
            .nodes
            .iter()
            .map(|node| node.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&built), ["2", "3", "4"]);
    assert_eq!(ids(&changed), ["2", "3", "4", "6"]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn program_restyle_moves_the_geometry_and_back() {
    let (session, built) = started();
    let restyled =
        commit(&session, &wire(2, vec![attach(&PROGRAM_IDS), offset_row(1)]), Some(PROGRAMS));

    assert_ne!(restyled.geometry_hash, built.geometry_hash);
    let detached = commit(&session, &wire(4, vec![attach(&[])]), Some(PROGRAMS));
    assert_eq!(detached.native.focus.order, built.native.focus.order);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn restyle_commit_that_flips_focusable_or_disabled_updates_the_focus_order() {
    let (session, _) = started();
    let gained = commit(&session, &wire(2, vec![attach(&PROGRAM_IDS)]), Some(OPEN_FOCUSABLE));
    assert_eq!(gained.native.focus.order, ["2", "3", "4"]);

    let lost = commit(&session, &wire(4, vec![attach(&[6])]), Some(OPEN_DISABLED));
    assert_eq!(lost.native.focus.order, ["2"]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn state_evidence_that_flips_focusable_reaches_text_only_and_empty_commits() {
    let (session, _) = started();
    let gained = commit(&session, &wire(2, vec![]), Some(OPEN_FOCUSABLE));
    assert_eq!(gained.native.focus.order, ["2", "3", "4"]);

    let edit = Mutation::SetText { handle: handle(5), text: bounded_text("edited") };
    let lost = commit(&session, &wire(4, vec![edit]), Some(OPEN_DISABLED));
    assert_eq!(lost.native.focus.order, ["2"]);
    assert_eq!(lost.native.semantic_snapshot.revision, "4");

    let unchanged = commit(&session, &wire(6, vec![]), Some(OPEN_DISABLED));
    assert_eq!(unchanged.native.focus.order, ["2"]);
    session.dispose_handle().assert_value("dispose");
}
