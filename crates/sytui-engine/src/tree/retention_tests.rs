use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

use crate::{Engine, LayoutViewport};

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
            ("evidence", state.style_state_evidence.len()),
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
