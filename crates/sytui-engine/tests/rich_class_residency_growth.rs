#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Repeated class commits must not grow rich residency: superseded class
//! programs, cache entries and paint are replaced or released, so the resident
//! charge at steady state is a function of the live class list only.

use sytui_engine::{Engine, EngineError, EngineResult, RichStyleBudget};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SessionId, TransactionId,
};

#[derive(Default)]
struct Ledger {
    held: usize,
}

impl RichStyleBudget for Ledger {
    fn reserve(&mut self, additional: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_add(additional).ok_or_else(|| EngineError::internal("overflow"))?;
        Ok(())
    }

    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_sub(bytes).ok_or_else(|| EngineError::internal("underflow"))?;
        Ok(())
    }
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn classes(node: u64, source: &str) -> Mutation {
    Mutation::SetStyleClasses {
        handle: handle(node),
        source: BoundedText::try_from_str(source, MAX_TEXT_BYTES).expect("text"),
    }
}

fn scene(engine: &mut Engine, ledger: &mut Ledger) {
    let operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
    ];
    engine.apply_batch_with_rich_budget(&batch(1, operations), ledger).expect("scene");
}

/// Commit one class list per step and sample the resident charge after each.
fn run(sequence: &[&str], steps: usize) -> Vec<usize> {
    let mut engine = Engine::new();
    let mut ledger = Ledger::default();
    scene(&mut engine, &mut ledger);
    let mut samples = Vec::with_capacity(steps);
    for step in 0..steps {
        let source = sequence[step % sequence.len()];
        let transaction = u64::try_from(step).expect("step") + 2;
        engine
            .apply_batch_with_rich_budget(
                &batch(transaction, vec![classes(2, source)]),
                &mut ledger,
            )
            .expect("class commit");
        let resident = engine.rich_style_resident_bytes().expect("resident");
        assert_eq!(ledger.held, resident, "ledger and measured residency diverged at {step}");
        samples.push(resident);
    }
    samples
}

fn assert_flat(name: &str, samples: &[usize]) {
    let warm = samples.len() / 5;
    let ceiling = samples[warm..].iter().copied().max().expect("samples");
    let early = samples[..warm].iter().copied().max().expect("samples");
    assert!(
        ceiling <= early,
        "{name}: resident bytes grew from {early} (first {warm} commits) to {ceiling}"
    );
}

#[test]
fn equal_value_shadow_reapply_keeps_rich_residency_flat() {
    assert_flat("shadow-md", &run(&["shadow-md"], 600));
}

#[test]
fn alternating_shadow_and_gradient_classes_keep_rich_residency_flat() {
    let sequence = [
        "shadow-md",
        "shadow-md",
        "bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff]",
        "shadow-lg bg-gradient-to-b from-[#112233] to-[#445566]",
        "shadow-lg bg-gradient-to-b from-[#112233] to-[#445566]",
        "p-2",
    ];
    assert_flat("alternating", &run(&sequence, 600));
}

#[test]
fn stop_composed_gradient_class_is_admitted_and_charged_exactly() {
    let samples = run(&["bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff]"], 3);
    assert!(samples[0] > 0, "the composed gradient is retained rich storage");
    assert_eq!(samples[0], samples[2]);
}
