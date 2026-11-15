use super::*;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    native_handle(1, node, 1).expect("handle")
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn captured_engine(source: &str) -> Engine {
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
            ],
        ))
        .expect("scene");
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetStyleClasses {
                handle: handle(2),
                source: BoundedText::try_from_str(source, 1024).expect("source"),
            }],
        ))
        .expect("classes");
    engine
}

fn selected_state(maximum_completed_event_bytes: usize) -> SessionState {
    let mut state = SessionState { maximum_completed_event_bytes, ..SessionState::default() };
    state.inspection.select(Some(Selection { public: (1, 2, 1), native: handle(2) }));
    state
}

const WITNESS: InspectionWitness =
    InspectionWitness { transaction: 2, session_generation: 1, scene_revision: 1, root_epoch: 1 };

/// Heap each component needs, in admission order, plus the fixed record.
fn needs(engine: &Engine) -> [usize; 5] {
    let capture = engine.style_class_capture().expect("capture");
    let class = capture.class().expect("class");
    [
        class.projection_plan().expect("plan").heap_bytes(),
        class.assignments().checked_heap_bytes().expect("assignments"),
        capture.merge().expect("merge").inspection().checked_heap_bytes().expect("merge"),
        class.variants().checked_heap_bytes().expect("variants"),
        core::mem::size_of::<InspectionRecord>(),
    ]
}

fn components_bytes(record: &InspectionRecord) -> [usize; 4] {
    [
        record.class.resident(),
        record.assignments.resident(),
        record.merge.resident(),
        record.variants.resident(),
    ]
}

#[test]
fn exactly_sufficient_budget_admits_everything_and_charges_the_actual_heap() {
    let engine = captured_engine("gap-2 bg-red");
    let total: usize = needs(&engine).iter().sum();
    let mut state = selected_state(total);
    state.install_style_inspection(&engine, WITNESS);
    let record = state.inspection.record.as_ref().expect("record");
    assert!(matches!(record.class, Component::Present { .. }));
    assert!(matches!(record.assignments, Component::Present { .. }));
    assert!(matches!(record.merge, Component::Present { .. }));
    assert!(matches!(record.variants, Component::Present { .. }));
    let actual =
        components_bytes(record).iter().sum::<usize>() + core::mem::size_of::<InspectionRecord>();
    assert_eq!(state.inspection.resident_bytes(), actual, "charge equals measured heap");
    assert!(actual <= total, "clones never exceed the admitted source capacity");
}

#[test]
fn components_are_admitted_in_preference_order_and_denial_is_independent() {
    let engine = captured_engine("gap-2 bg-red");
    let mut probe = selected_state(usize::MAX / 2);
    probe.install_style_inspection(&engine, WITNESS);
    let resident = components_bytes(probe.inspection.record.as_ref().expect("probe"));
    let class_plan = needs(&engine)[0];
    let fixed = core::mem::size_of::<InspectionRecord>();
    let others = resident[1..].iter().sum::<usize>();
    assert!(others < class_plan, "the fixture's small components are smaller than the class");

    // One byte short of the class projection: it is refused before any
    // allocation, and the smaller components are still admitted.
    let mut state = selected_state(fixed + class_plan - 1);
    state.install_style_inspection(&engine, WITNESS);
    let record = state.inspection.record.as_ref().expect("record");
    assert!(matches!(record.class, Component::Refused(Refusal::LimitExceeded)));
    assert!(matches!(record.assignments, Component::Present { .. }));
    assert!(matches!(record.merge, Component::Present { .. }));
    assert!(matches!(record.variants, Component::Present { .. }));
    assert_eq!(state.inspection.resident_bytes(), fixed + others);

    // Exactly the class projection: the preferred component wins and the
    // rest are individually refused.
    let mut state = selected_state(fixed + class_plan);
    state.install_style_inspection(&engine, WITNESS);
    let record = state.inspection.record.as_ref().expect("record");
    assert!(matches!(record.class, Component::Present { .. }));
    assert!(matches!(record.assignments, Component::Refused(Refusal::LimitExceeded)));
    assert!(matches!(record.variants, Component::Refused(Refusal::LimitExceeded)));
    assert_eq!(state.inspection.resident_bytes(), fixed + class_plan);
}

#[test]
fn mandatory_publication_evicts_the_optional_record_and_reports_it() {
    let engine = captured_engine("gap-2");
    let mut state = selected_state(usize::MAX / 2);
    state.install_style_inspection(&engine, WITNESS);
    let held = state.inspection.resident_bytes();
    assert!(held > 1_000);
    state.maximum_completed_event_bytes = held + 500;
    // 900 fits alone, but not together with the optional record.
    state.reserve_completed_event(900).expect("mandatory reservation");
    assert!(state.inspection.record.is_none());
    assert_eq!(state.inspection.resident_bytes(), 0);
    assert_eq!(state.inspection.evicted_epoch, Some(state.inspection.epoch));
    // The mandatory event itself is still bounded by the same limit.
    state.reserve_completed_event(held + 1_000).expect_err("over the limit");
}

#[test]
fn unchanged_producers_are_kept_without_rebuilding() {
    let engine = captured_engine("gap-2");
    let mut state = selected_state(usize::MAX / 2);
    state.install_style_inspection(&engine, WITNESS);
    let first = state.inspection.resident_bytes();
    // A budget that only fits the fixed record still keeps resident components.
    state.maximum_completed_event_bytes = first;
    state.install_style_inspection(&engine, InspectionWitness { transaction: 3, ..WITNESS });
    let record = state.inspection.record.as_ref().expect("record");
    assert_eq!(record.witness.transaction, 3);
    assert!(matches!(record.class, Component::Present { .. }));
    assert_eq!(state.inspection.resident_bytes(), first);
}
