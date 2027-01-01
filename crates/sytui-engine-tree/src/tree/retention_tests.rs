use sytui_engine_core::take_visits;
use sytui_engine_layout::InteractionRect;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

use crate::{Engine, HitRegion, LayoutViewport};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn apply(engine: &mut Engine, transaction: &mut u64, mut operations: Vec<Mutation>) {
    *transaction += 1;
    operations
        .push(Mutation::Commit { transaction: TransactionId::new(*transaction).expect("tx") });
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("batch applies");
}

fn frame(engine: &mut Engine) {
    engine.layout(LayoutViewport { columns: 40, rows: 12 }).expect("layout");
    engine.commit_frame(40).expect("frame");
}

/// Mounts then deletes a subtree with fresh node ids `cycles` times.
fn churn(engine: &mut Engine, transaction: &mut u64, first_id: &mut u64, cycles: usize) {
    let root = handle(1);
    for _ in 0..cycles {
        let view = handle(*first_id);
        let mut operations = vec![Mutation::CreateView { handle: view, parent: root }];
        operations.push(Mutation::Append { parent: root, child: view });
        for index in 1..=8 {
            let text = handle(*first_id + index);
            operations.push(Mutation::CreateText {
                handle: text,
                parent: view,
                text: BoundedText::try_from_str(&format!("item {first_id} {index}"), 64)
                    .expect("text"),
            });
            operations.push(Mutation::Append { parent: view, child: text });
        }
        apply(engine, transaction, operations);
        frame(engine);
        apply(
            engine,
            transaction,
            vec![Mutation::Remove { parent: root, child: view }, Mutation::Delete { handle: view }],
        );
        frame(engine);
        *first_id += 16;
    }
}

#[test]
fn mounting_and_deleting_subtrees_returns_engine_state_to_baseline() {
    let mut engine = Engine::new();
    let mut transaction = 0;
    apply(&mut engine, &mut transaction, vec![Mutation::CreateRoot { handle: handle(1) }]);
    let mut first_id = 2;
    // Warm past the released-slot retention bound so every table is at steady state.
    churn(&mut engine, &mut transaction, &mut first_id, 40);
    let sizes = |engine: &Engine| {
        let state = &engine.state;
        let dump = |value: &dyn std::fmt::Debug| format!("{value:?}").len();
        vec![
            ("nodes", state.nodes.len()),
            ("detached", state.detached.len()),
            ("evidence", state.style_evidence.len()),
            ("handles", state.handles.as_ref().map_or(0, crate::HandleArena::retained_entries)),
            ("hit_test", dump(&state.hit_test)),
            ("intrinsic", dump(&state.intrinsic_measurements)),
            ("layout_cache", dump(&state.layout_cache)),
            ("render_cache", dump(&state.render_cache)),
            ("native_text", dump(&state.native_text_sources)),
            ("images", dump(&state.decoded_images)),
            ("programs", dump(&state.programs)),
            ("program_eval", dump(&state.program_eval)),
            ("authoring", dump(&state.authoring)),
        ]
    };
    let baseline = sizes(&engine);
    churn(&mut engine, &mut transaction, &mut first_id, 40);
    let after = sizes(&engine);
    for ((name, before), (_, now)) in baseline.iter().zip(&after) {
        // Debug dumps embed ids, so allow digit-width drift but not per-cycle growth.
        assert!(*now <= before + before / 20 + 16, "{name} grew: {before} -> {now}");
    }
}

#[test]
fn nodes_removed_in_one_batch_leave_the_hit_regions_in_one_pass() {
    let mut engine = Engine::new();
    let mut transaction = 0;
    let children = (2..=41).map(handle).collect::<Vec<_>>();
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    operations.extend(
        children.iter().map(|child| Mutation::CreateView { handle: *child, parent: handle(1) }),
    );
    apply(&mut engine, &mut transaction, operations);
    let regions = children
        .iter()
        .map(|child| HitRegion::new(*child, *child, InteractionRect::new(0, 0, 1, 1)))
        .collect();
    engine.replace_hit_regions_owned(regions).expect("regions");

    let (gone, kept) = children.split_at(30);
    let removed = gone.iter().map(|child| Mutation::Remove { parent: handle(1), child: *child });
    let _earlier = take_visits();
    apply(&mut engine, &mut transaction, removed.collect());
    assert_eq!(take_visits().hit_regions, children.len());
    let held = engine.hit_test_snapshot();
    let left = (0..held.region_count()).filter_map(|index| held.region(index));
    assert_eq!(left.map(|region| region.target).collect::<Vec<_>>(), kept);
}
