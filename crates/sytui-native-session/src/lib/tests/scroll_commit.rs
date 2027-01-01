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
    patched: bool,
    geometry_hash: String,
    native: crate::NativeAuthoritySnapshot,
    text_bytes: usize,
}

fn commit(session: &NativeSession, bytes: &[u8], opened: Option<u64>) -> Applied {
    let observables = |session: &NativeSession| {
        let state = session.state.lock().assert_value("state lock");
        state
            .last_applied_commit
            .as_ref()
            .map(|applied| (applied.observables.clone(), applied.observable_text_bytes))
    };
    let before = observables(session);
    session.commit_with_context_handle(bytes, context(opened)).assert_value("commit accepted");
    let event = drain_ready_events(session, 1).remove(0);
    let geometry_hash = event.applied.assert_value("applied commit").geometry.geometry_hash;
    let (after, text_bytes) = observables(session).assert_value("applied observables");
    Applied {
        patched: before.is_some_and(|(before, _)| after.patched_from(&before)),
        geometry_hash,
        native: after.to_native(),
        text_bytes,
    }
}

/// Commits `operations`, then a property write no observable reads, which rebuilds the
/// snapshot of the same state: the first commit's snapshot must equal that rebuild.
#[track_caller]
fn commit_checked(
    session: &NativeSession,
    transaction: u64,
    operations: Vec<Mutation>,
    opened: Option<u64>,
) -> Applied {
    let applied = commit(session, &wire(transaction, operations), opened);
    let touch = property(1, "offsetColumn", PropertyValue::Integer(0));
    let mut rebuilt = commit(session, &wire(transaction + 1, vec![touch]), opened);
    assert!(!rebuilt.patched, "an unlisted property rebuilds the observables");
    rebuilt
        .native
        .semantic_snapshot
        .revision
        .clone_from(&applied.native.semantic_snapshot.revision);
    assert_eq!(
        format!("{:?}", applied.native),
        format!("{:?}", rebuilt.native),
        "transaction {transaction} (patched: {})",
        applied.patched
    );
    assert_eq!(applied.text_bytes, rebuilt.text_bytes, "transaction {transaction}");
    applied
}

fn started() -> (NativeSession, Applied) {
    let session = NativeSession::with_event_limit(4);
    let built = commit(&session, &scene(), None);
    assert_eq!(built.native.focus.order, ["2", "4"]);
    (session, built)
}

#[test]
fn scroll_only_commit_patches_the_authority_snapshot_and_still_moves_the_geometry() {
    let (session, built) = started();
    let scrolled = commit_checked(&session, 2, vec![offset_row(1)], None);

    assert!(scrolled.patched, "a scroll offset rebuilds no observables");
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
    let scrolled = commit(&session, &wire(2, vec![offset_row(1)]), None);
    assert!(scrolled.patched, "a scroll offset rebuilds no observables");
    assert_eq!(shown(&session), [row("2", None), row("3", Some((0, 1))), row("4", Some((1, 1)))]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn scroll_commit_that_also_changes_semantics_rebuilds_the_authority_snapshot() {
    let (session, built) = started();
    let changed = commit_checked(&session, 2, vec![offset_row(1), role(PROGRAMS)], None);

    assert!(!changed.patched, "a semantic property rebuilds the observables");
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
fn program_restyle_patches_the_authority_snapshot_and_still_moves_the_geometry() {
    let (session, built) = started();
    let restyled =
        commit_checked(&session, 2, vec![attach(&PROGRAM_IDS), offset_row(1)], Some(PROGRAMS));

    assert!(restyled.patched, "a program restyle rebuilds no observables");
    assert_ne!(restyled.geometry_hash, built.geometry_hash);
    let detached = commit_checked(&session, 4, vec![attach(&[])], Some(PROGRAMS));
    assert!(detached.patched);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn restyle_commit_that_flips_focusable_or_disabled_updates_the_focus_order() {
    let (session, _) = started();
    let gained = commit_checked(&session, 2, vec![attach(&PROGRAM_IDS)], Some(OPEN_FOCUSABLE));
    assert_eq!(gained.native.focus.order, ["2", "3", "4"]);

    let lost = commit_checked(&session, 4, vec![attach(&[6])], Some(OPEN_DISABLED));
    assert_eq!(lost.native.focus.order, ["2"]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn state_evidence_that_flips_focusable_reaches_text_only_and_empty_commits() {
    let (session, _) = started();
    let gained = commit_checked(&session, 2, vec![], Some(OPEN_FOCUSABLE));
    assert_eq!(gained.native.focus.order, ["2", "3", "4"]);

    let edit = Mutation::SetText { handle: handle(5), text: bounded_text("edited") };
    let lost = commit_checked(&session, 4, vec![edit], Some(OPEN_DISABLED));
    assert_eq!(lost.native.focus.order, ["2"]);
    assert_eq!(lost.native.semantic_snapshot.revision, "4");

    let unchanged = commit_checked(&session, 6, vec![], Some(OPEN_DISABLED));
    assert!(unchanged.patched, "nothing was dirtied");
    session.dispose_handle().assert_value("dispose");
}

/// Deterministic xorshift so a failing sequence replays.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        u32::try_from(self.0 % u64::from(bound)).unwrap_or(0)
    }
}

#[test]
fn generated_batches_patch_to_exactly_the_rebuilt_snapshot() {
    let flips = |opened: Option<u64>| opened.filter(|node| [3, 4].contains(node));
    let (mut patches, mut rebuilds) = (0, 0);
    for seed in 1..=6_u64 {
        let mut random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let (session, _) = started();
        let mut opened = None;
        for step in 0..12 {
            let mut operations = Vec::new();
            let mut patchable = true;
            for _ in 0..random.below(4) {
                operations.push(match random.below(7) {
                    0 => Mutation::SetText {
                        handle: handle(if random.below(2) == 0 { 5 } else { 7 }),
                        text: bounded_text(["", "a", "wider text"][random.below(3) as usize]),
                    },
                    1 => Mutation::InsertText {
                        handle: handle(7),
                        offset: 0,
                        text: bounded_text("+"),
                    },
                    2 => offset_row(i64::from(random.below(4))),
                    3 => attach(&PROGRAM_IDS[..random.below(3) as usize]),
                    4 => property(
                        3,
                        "data-state",
                        PropertyValue::Text(bounded_text(
                            ["open", "shut"][random.below(2) as usize],
                        )),
                    ),
                    5 => Mutation::RegisterPrograms { packets: vec![program_fixture(20)] },
                    _ => {
                        patchable = false;
                        property(2, "semanticName", PropertyValue::Text(bounded_text("named")))
                    }
                });
            }
            let next = [None, Some(OPEN_FOCUSABLE), Some(OPEN_DISABLED), Some(PROGRAMS)]
                [random.below(4) as usize];
            let expected = patchable && flips(next) == flips(opened);
            opened = next;
            let applied = commit_checked(&session, 2 + step * 2, operations, opened);
            assert_eq!(applied.patched, expected, "seed {seed} step {step}");
            if applied.patched {
                patches += 1;
            } else {
                rebuilds += 1;
            }
        }
        session.dispose_handle().assert_value("dispose");
    }
    assert!(patches > 10 && rebuilds > 10, "{patches} patched, {rebuilds} rebuilt");
}
