use std::{fs, path::Path};

use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

use crate::{Engine, EngineErrorKind};
use sytui_engine_style_runtime::{MAX_PROGRAM_STORE_BYTES, MAX_REGISTERED_PROGRAMS, ProgramStore};

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn node(id: u64) -> NodeId {
    NodeId::new(id).expect("node")
}

/// The wire packet of the `index`th official fixture (program ids equal the fixture number for
/// the single-program fixtures).
fn fixture(index: u32) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
    let text = fs::read_to_string(path).expect("fixture");
    let hex =
        text.split("\"wireHex\"").nth(1).and_then(|rest| rest.split('"').nth(1)).expect("hex");
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex digit"))
        .collect()
}

fn with_id(mut packet: Vec<u8>, id: u32) -> Vec<u8> {
    packet[8..12].copy_from_slice(&id.to_le_bytes());
    packet
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, 4096).expect("text")
}

fn scope(id: u32, parent: u32, variables: &[(&str, &str)]) -> Mutation {
    Mutation::SetThemeScope {
        scope_id: id,
        parent_scope_id: parent,
        variables: variables.iter().map(|(name, value)| (text(name), text(value))).collect(),
    }
}

fn attach(node: u64, program_ids: &[u32], scope: u32) -> Mutation {
    Mutation::AttachPrograms {
        handle: handle(node),
        program_ids: program_ids.to_vec(),
        theme_scope_id: scope,
    }
}

pub(crate) fn register(indexes: &[u32]) -> Mutation {
    Mutation::RegisterPrograms { packets: indexes.iter().map(|index| fixture(*index)).collect() }
}

pub(crate) fn run(engine: &mut Engine, mut operations: Vec<Mutation>) -> crate::EngineResult<()> {
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    engine.apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
}

/// Root 1 with views 2 and 3.
fn scene() -> Engine {
    let mut engine = Engine::new();
    run(
        &mut engine,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::CreateView { handle: handle(3), parent: handle(1) },
        ],
    )
    .expect("scene");
    engine
}

fn attached_ids(engine: &Engine, id: u64) -> Vec<u32> {
    engine.programs().attached(node(id)).map(super::OwnedProgramRecord::program_id).collect()
}

#[test]
fn registered_programs_attach_in_order_with_owned_packets_and_mark_the_node_dirty() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1, 2]), attach(2, &[2, 1], 0)]).expect("register and attach");
    assert_eq!(attached_ids(&engine, 2), vec![2, 1]);
    assert_eq!(attached_ids(&engine, 3), Vec::<u32>::new());
    let program = engine.programs().program(1).expect("program");
    assert_eq!(program.packet(), fixture(1));
    assert_eq!(program.record().expect("record").candidate, "flex");
    assert_eq!(engine.programs().len(), 2);
    assert!(engine.programs().is_attached(1));
    assert_eq!(engine.programs().scope_of(node(2)).get(), 0);
    assert_eq!(engine.take_dirty_program_nodes(), [node(2)].into());
    assert!(engine.take_dirty_program_nodes().is_empty());
}

#[test]
fn attachment_replaces_the_set_and_an_empty_set_detaches() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1, 2]), attach(2, &[1], 0)]).expect("attach");
    run(&mut engine, vec![attach(2, &[2], 0)]).expect("replace");
    assert_eq!(attached_ids(&engine, 2), vec![2]);
    assert!(!engine.programs().is_attached(1));
    run(&mut engine, vec![attach(2, &[], 0)]).expect("detach");
    assert_eq!(attached_ids(&engine, 2), Vec::<u32>::new());
    assert!(!engine.programs().is_attached(2));
}

#[test]
fn attaching_unknown_programs_or_scopes_is_refused() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1])]).expect("register");
    assert_eq!(
        run(&mut engine, vec![attach(2, &[1, 9], 0)]).expect_err("unknown program").kind(),
        EngineErrorKind::InvalidInput
    );
    assert_eq!(
        run(&mut engine, vec![attach(2, &[1], 7)]).expect_err("unknown scope").kind(),
        EngineErrorKind::InvalidInput
    );
    assert_eq!(attached_ids(&engine, 2), Vec::<u32>::new());
}

#[test]
fn retire_refuses_unknown_and_attached_programs_and_releases_the_rest() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1, 2, 3]), attach(2, &[1], 0)]).expect("attach");
    let retire = |ids: &[u32]| Mutation::RetirePrograms { program_ids: ids.to_vec() };
    assert!(run(&mut engine, vec![retire(&[2, 9])]).is_err(), "unknown identity");
    assert!(run(&mut engine, vec![retire(&[2, 1])]).is_err(), "attached identity");
    assert_eq!(engine.programs().len(), 3, "a refused retirement retires nothing");
    run(&mut engine, vec![retire(&[2, 3])]).expect("retire unattached");
    assert_eq!(engine.programs().len(), 1);
    assert!(engine.programs().program(2).is_none());
    run(&mut engine, vec![attach(2, &[], 0), retire(&[1])]).expect("retire after detach");
    assert!(engine.programs().is_empty());

    let mut store = ProgramStore::default();
    store.register(&[fixture(1)]).expect("register");
    assert!(store.retire(&[1, 1]).is_err(), "duplicate identity");
    assert_eq!(store.len(), 1);
}

#[test]
fn reregistering_an_identity_replaces_it_and_dirties_only_changed_attached_nodes() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1]), attach(2, &[1], 0)]).expect("attach");
    engine.take_dirty_program_nodes();
    run(&mut engine, vec![register(&[1])]).expect("identical register");
    assert!(engine.take_dirty_program_nodes().is_empty(), "identical packet is a no-op");
    let replacement = with_id(fixture(2), 1);
    run(&mut engine, vec![Mutation::RegisterPrograms { packets: vec![replacement.clone()] }])
        .expect("replace");
    assert_eq!(engine.programs().program(1).expect("program").packet(), replacement);
    assert_eq!(
        engine.programs().program(1).expect("program").record().expect("record").candidate,
        "grid"
    );
    assert_eq!(engine.programs().len(), 1);
    assert_eq!(attached_ids(&engine, 2), vec![1], "the attachment follows the replacement");
    assert_eq!(engine.take_dirty_program_nodes(), [node(2)].into());
}

#[test]
fn malformed_packets_and_the_byte_limit_are_refused_without_storing_anything() {
    let mut engine = scene();
    let mut bad = fixture(1);
    bad.truncate(bad.len() - 1);
    let error =
        run(&mut engine, vec![Mutation::RegisterPrograms { packets: vec![fixture(2), bad] }])
            .expect_err("truncated packet");
    assert_eq!(error.kind(), EngineErrorKind::InvalidInput);
    assert!(engine.programs().is_empty());

    let mut store = ProgramStore::default();
    // The largest fixture keeps the byte limit, not the program-count limit, the binding bound.
    let packet = fixture(32);
    let per_packet = packet.len();
    let fit = MAX_PROGRAM_STORE_BYTES / per_packet;
    assert!(fit < MAX_REGISTERED_PROGRAMS, "the byte limit must bind before the count limit");
    let batch = |start: usize, count: usize| -> Vec<Vec<u8>> {
        (start..start + count)
            .map(|id| with_id(packet.clone(), u32::try_from(id + 1).expect("id")))
            .collect()
    };
    for start in (0..fit).step_by(256) {
        store.register(&batch(start, 256.min(fit - start))).expect("within the byte limit");
    }
    assert_eq!(store.len(), fit);
    let error = store.register(&batch(fit, 1)).expect_err("over the byte limit");
    assert_eq!(error.kind(), EngineErrorKind::InvalidState);
    assert_eq!(store.len(), fit, "the refused registration stored nothing");
}

#[test]
fn a_failing_operation_rolls_back_the_whole_batch() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1])]).expect("register");
    let before = engine.programs().len();
    let failed = run(
        &mut engine,
        vec![
            register(&[2]),
            scope(5, 0, &[("--accent", "red")]),
            attach(2, &[1, 2], 5),
            Mutation::RetirePrograms { program_ids: vec![9] },
        ],
    );
    assert!(failed.is_err());
    assert_eq!(engine.programs().len(), before);
    assert!(engine.programs().program(2).is_none());
    assert!(!engine.programs().scopes().contains(crate::ThemeScopeId::new(5)));
    assert_eq!(attached_ids(&engine, 2), Vec::<u32>::new());
    assert!(engine.take_dirty_program_nodes().is_empty());
}

#[test]
fn theme_scopes_create_update_attach_and_remove() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1]), scope(5, 0, &[("--accent", "red")]), scope(6, 5, &[])])
        .expect("scopes");
    run(&mut engine, vec![attach(2, &[1], 6), attach(3, &[1], 0)]).expect("attach");
    assert_eq!(engine.programs().scope_of(node(2)).get(), 6);
    assert_eq!(engine.programs().scope_of(node(3)).get(), 0);
    engine.take_dirty_program_nodes();

    let value = |engine: &Engine, name: &str| {
        engine
            .programs()
            .scopes()
            .resolve_variable(crate::ThemeScopeId::new(6), name)
            .expect("resolve")
            .value
    };
    assert_eq!(value(&engine, "--accent").as_deref(), Some("red"));
    run(&mut engine, vec![scope(5, 0, &[("--accent", "blue")])]).expect("update");
    assert_eq!(value(&engine, "--accent").as_deref(), Some("blue"));
    assert_eq!(engine.take_dirty_program_nodes(), [node(2)].into(), "only nodes under the scope");
    run(&mut engine, vec![scope(5, 0, &[("--accent", "blue")])]).expect("unchanged update");
    assert!(engine.take_dirty_program_nodes().is_empty());

    for failing in [
        scope(7, 99, &[]),
        scope(5, 6, &[]),
        scope(8, 0, &[("accent", "no-dashes")]),
        scope(8, 0, &[("--a", "1"), ("--a", "2")]),
        Mutation::RemoveThemeScope { scope_id: 99 },
        Mutation::RemoveThemeScope { scope_id: 5 },
        Mutation::RemoveThemeScope { scope_id: 6 },
    ] {
        assert!(run(&mut engine, vec![failing]).is_err());
    }
    run(&mut engine, vec![attach(2, &[1], 0)]).expect("move node to the root scope");
    run(&mut engine, vec![Mutation::RemoveThemeScope { scope_id: 6 }]).expect("remove leaf");
    run(&mut engine, vec![Mutation::RemoveThemeScope { scope_id: 5 }]).expect("remove parent");
    assert_eq!(engine.programs().scopes().len(), 1);
}

#[test]
fn forgetting_a_node_drops_its_theme_watches() {
    let mut store = ProgramStore::default();
    let read = crate::ThemeRead { scope: crate::ROOT_THEME_SCOPE, name: "--x".to_owned() };
    store.rewatch(node(7), std::slice::from_ref(&read)).expect("watch");
    assert_eq!(store.scopes().watched_consumers(), 1);
    store.forget_node(node(7));
    assert_eq!(store.scopes().watched_consumers(), 0);
}

#[test]
fn deleting_a_node_releases_its_attachment() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1]), attach(2, &[1], 0)]).expect("attach");
    run(&mut engine, vec![Mutation::Delete { handle: handle(2) }]).expect("delete");
    assert!(!engine.programs().is_attached(1));
    assert_eq!(attached_ids(&engine, 2), Vec::<u32>::new());
    run(&mut engine, vec![Mutation::RetirePrograms { program_ids: vec![1] }]).expect("retire");
}

#[test]
fn attach_requires_a_live_handle_and_marks_engine_style_dirty() {
    let mut engine = scene();
    run(&mut engine, vec![register(&[1])]).expect("register");
    assert!(run(&mut engine, vec![attach(40, &[1], 0)]).is_err(), "missing node");
    engine.clear_all_dirty();
    run(&mut engine, vec![attach(2, &[1], 0)]).expect("attach");
    let dirty = engine.dirty(handle(2)).expect("dirty").flags();
    assert!(dirty.contains(crate::DirtyFlags::LAYOUT) && dirty.contains(crate::DirtyFlags::PAINT));
}

mod containers;
mod eval;
mod project;
mod topology;

#[test]
fn a_density_scope_tightens_spacing_on_commit_and_a_subtree_scope_overrides_it() {
    let mut engine = scene();
    let style = |node: u64, name: &str, value| Mutation::SetStyle {
        handle: handle(node),
        name: text(name),
        value,
    };
    let mut operations = Vec::new();
    for id in [2, 3] {
        // `mt-1` and `w-px` on an 8x16 cell.
        let quarter = sytui_protocol::PropertyValue::Text(text("sum(4,0,0,0,0,0)"));
        operations.push(style(id, "margin-top", quarter));
        operations.push(style(id, "height", sytui_protocol::PropertyValue::Integer(1)));
        let hairline = sytui_protocol::PropertyValue::Text(text("sum(1,0,0,0,0,0)"));
        operations.push(style(id, "width", hairline));
    }
    run(&mut engine, operations).expect("styles");
    let rects = |engine: &mut Engine| {
        let viewport = crate::LayoutViewport { columns: 20, rows: 10 };
        let layout = engine.layout(viewport).expect("layout");
        [2, 3].map(|id| {
            let rect = layout.placements.iter().find(|p| p.id == id).expect("placement").rect;
            (rect.y, rect.width)
        })
    };
    assert_eq!(rects(&mut engine), [(1, 1), (3, 1)]);
    run(&mut engine, vec![scope(0, 0, &[("--density", "nearest")])]).expect("root density");
    assert_eq!(rects(&mut engine), [(0, 1), (1, 1)]);
    run(&mut engine, vec![scope(1, 0, &[("--density", "up")]), attach(3, &[], 1)])
        .expect("subtree scope");
    run(&mut engine, vec![register(&[1]), attach(3, &[1], 1)]).expect("subtree");
    assert_eq!(rects(&mut engine), [(0, 1), (2, 1)]);
    run(&mut engine, vec![scope(0, 0, &[])]).expect("default again");
    assert_eq!(rects(&mut engine), [(1, 1), (3, 1)]);
}

/// A program declaring `property` on the node itself only while the node is hovered.
fn hover_program(id: u32, property: &str, value: &str) -> Vec<u8> {
    fn push_text(out: &mut Vec<u8>, value: &str) {
        out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
        out.extend(value.as_bytes());
    }
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, "hover:candidate");
    out.extend(1_u32.to_le_bytes());
    push_text(&mut out, property);
    push_text(&mut out, value);
    out.push(0);
    push_text(&mut out, "utilities");
    for part in [0_u32, 1, 0, 1] {
        out.extend(part.to_le_bytes());
    }
    out.push(3);
    push_text(&mut out, "hover");
    push_text(&mut out, "self");
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

#[test]
fn a_refused_property_behind_a_condition_is_reported_before_the_condition_holds() {
    let mut engine = scene();
    run(
        &mut engine,
        vec![
            Mutation::RegisterPrograms { packets: vec![hover_program(90, "float", "left")] },
            attach(2, &[90], 0),
        ],
    )
    .expect("attach");

    let diagnostics = engine.take_style_diagnostics();

    assert!(
        diagnostics.iter().any(|d| d.program_id == 90 && d.property == "float"),
        "{diagnostics:?}"
    );
}
