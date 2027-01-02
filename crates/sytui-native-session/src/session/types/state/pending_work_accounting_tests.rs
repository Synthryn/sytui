use super::super::ViewportSnapshot;
use super::super::accounting::{commit_context_allocated_bytes, pending_input_resident_bytes};
use super::super::work::{PendingCommit, PendingInput};
use super::{
    CommitContext, CompletedInput, DEFAULT_PENDING_WORK_BYTES, InFlightWork, PendingWork,
    QUEUE_FULL_REFUSAL, RESIDENT_LIMIT_REFUSAL, SessionState,
};
use std::sync::Arc;
use sytui_protocol::{CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, TransactionId};
use sytui_terminal::{InputEvent, TerminalInputEvent};

fn pending_input(context: &Arc<CommitContext>, context_bytes: usize) -> PendingInput {
    let record = TerminalInputEvent {
        session_generation: 1,
        route_generation: String::from("1"),
        event: InputEvent::Eof,
    };
    PendingInput {
        protocol_event: None,
        resident_bytes: pending_input_resident_bytes(None, &record).expect("resident bytes"),
        record,
        arrived_at_ms: None,
        input_offset: None,
        sequence: 1,
        target: None,
        hit_test: None,
        off_view: false,
        handed_on: false,
        admission_id: 1,
        transaction: 0,
        context: Arc::clone(context),
        context_bytes,
    }
}

#[test]
fn a_shared_context_is_charged_once_and_released_with_its_last_input() {
    let context =
        Arc::new(CommitContext { frame: Some("x".repeat(4096)), ..CommitContext::default() });
    let context_bytes = commit_context_allocated_bytes(&context).expect("context bytes");
    assert!(context_bytes >= 4096);
    let own = pending_input(&context, context_bytes).resident_bytes;
    let mut state = SessionState::with_event_limit(8);
    // Room for three inputs and one copy of the context, which a per-input charge could not fit.
    let limit = 3 * own + context_bytes;
    state.maximum_pending_work_bytes = limit;
    state.maximum_resident_work_bytes = limit;
    assert_eq!(state.shared_context_bytes(), 0);

    for admitted in 1..=3 {
        let total = state
            .checked_pending_input_total(own, &context, context_bytes)
            .expect("input sharing one context fits");
        assert_eq!(total, admitted * own, "the stored queue bytes exclude the context");
        state.pending_work_bytes = total;
        let pending = pending_input(&context, context_bytes);
        if admitted == 2 {
            state.completed_input.push_back(CompletedInput::Event(Box::new(pending)));
        } else {
            state.work.push_back(PendingWork::Input(pending));
        }
        assert_eq!(state.shared_context_bytes(), context_bytes);
    }
    let refused = state
        .checked_pending_input_total(own, &context, context_bytes)
        .expect_err("a fourth input exceeds the shared limit");
    assert!(refused.message().contains(QUEUE_FULL_REFUSAL));

    // The context leaves the charge with its last referencing input.
    let _ = state.work.pop_back();
    state.release_pending_work(own).expect("release");
    assert_eq!(state.shared_context_bytes(), context_bytes);
    let _ = state.work.pop_back();
    state.release_pending_work(own).expect("release");
    assert_eq!(state.shared_context_bytes(), context_bytes, "the completed input still shares it");
    let _ = state.completed_input.pop_back();
    state.release_pending_work(own).expect("release");
    assert_eq!(state.shared_context_bytes(), 0);
    assert_eq!(state.pending_work_bytes, 0);

    // A different context is a separate charge.
    let other = Arc::new(CommitContext::default());
    state.work.push_back(PendingWork::Input(pending_input(&other, 7)));
    state.work.push_back(PendingWork::Input(pending_input(&context, context_bytes)));
    assert_eq!(state.shared_context_bytes(), 7 + context_bytes);
}

#[test]
fn an_oversized_context_is_refused_at_admission_by_the_resident_limit() {
    let mut state = SessionState::with_event_limit(2);
    let oversized = Arc::new(CommitContext {
        frame: Some("x".repeat(DEFAULT_PENDING_WORK_BYTES + 1)),
        ..CommitContext::default()
    });
    let bytes = commit_context_allocated_bytes(&oversized).expect("context bytes");
    let own = pending_input(&oversized, bytes).resident_bytes;
    state.maximum_resident_work_bytes = DEFAULT_PENDING_WORK_BYTES;

    let error = state
        .checked_pending_input_total(own, &oversized, bytes)
        .expect_err("the context must fail before admission");

    assert!(error.message().contains(RESIDENT_LIMIT_REFUSAL));
    assert!(!error.message().contains(QUEUE_FULL_REFUSAL), "the resident limit never drains");
    assert_eq!(state.pending_work_bytes, 0);
}

#[test]
fn input_keeps_its_room_beside_a_commit_that_exceeds_the_queue_alone() {
    let context = Arc::new(CommitContext::default());
    let own = pending_input(&context, 0).resident_bytes;
    let bound = 2 * own;
    let transaction = TransactionId::new(1).expect("transaction");
    let batch =
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![Mutation::Commit { transaction }]);
    let commit = PendingCommit {
        batch: batch.expect("batch"),
        context: CommitContext::default(),
        viewport: ViewportSnapshot { columns: 4, rows: 1 },
        transaction: 1,
        recovery_for: None,
        resident_bytes: bound + 1,
        rich_resident_bytes: 0,
    };
    let in_flight =
        InFlightWork::Commit { transaction: 1, resident_bytes: bound + 1, published: false };
    let mut queued = SessionState::default();
    queued.work.push_back(PendingWork::Commit(commit));
    let executing = SessionState { in_flight_work: Some(in_flight), ..SessionState::default() };
    for mut state in [queued, executing] {
        state.maximum_pending_work_bytes = bound;
        state.pending_work_bytes = bound + 1;
        for _ in 0..2 {
            state.pending_work_bytes = state
                .checked_pending_input_total(own, &context, 0)
                .expect("the answers to the start questions reach the first commit");
        }
        let refused = state.checked_pending_input_total(own, &context, 0).expect_err("bounded");
        assert!(refused.message().contains(QUEUE_FULL_REFUSAL));
        state.checked_pending_work_total(1).expect_err("a second commit waits for the first");
    }
}

#[test]
fn rich_owners_share_the_resident_ceiling_and_the_queue_keeps_its_own_bound() {
    let mut state = SessionState::default();
    let quarter = 1024 * 1024;
    assert_eq!(state.maximum_resident_work_bytes, 16 * state.maximum_pending_work_bytes);
    state.maximum_resident_work_bytes = 4 * quarter;
    state.pending_work_bytes = quarter - 1;
    state.rich_queued_bytes = quarter;
    state.rich_presented_bytes = quarter;
    state.rich_discarded_bytes = quarter;
    state.reserve_rich_execution(1).expect("exact shared limit");
    assert!(state.reserve_rich_execution(1).is_err());
    assert_eq!(state.rich_execution_bytes, 1);
    state.checked_pending_work_total(1).unwrap_err();
    state.checked_pending_work_with_rich(0, 1, 0).unwrap_err();
    assert_eq!(state.pending_work_bytes, quarter - 1);
    state.release_rich_execution(1).expect("dropped execution");
    assert_eq!(state.checked_pending_work_total(1).expect("reusable capacity"), quarter);

    // Presented engines above the queue bound do not refuse admission, but queued
    // work above it still does.
    let mut state = SessionState::default();
    state.rich_presented_bytes = 2 * state.maximum_pending_work_bytes;
    state.checked_pending_work_total(1).expect("presented state is not queue growth");
    state.pending_work_bytes = state.maximum_pending_work_bytes;
    state.checked_pending_work_total(1).unwrap_err();

    // A lone item above the bound is admitted when nothing is queued, since
    // no drain could ever make room, but not beside other queued work.
    let mut state = SessionState::default();
    let oversized = state.maximum_pending_work_bytes + 1;
    state.checked_pending_work_total(oversized).expect("lone oversized item");
    state.pending_work_bytes = 1;
    state.checked_pending_work_total(oversized).unwrap_err();
}

#[test]
fn queue_full_and_resident_limit_refusals_are_distinguishable() {
    // Drainable: the queue holds work and the new item does not fit beside it.
    let mut state = SessionState::default();
    state.pending_work_bytes = state.maximum_pending_work_bytes;
    let queue_full = state.checked_pending_work_total(1).expect_err("queue is full");
    assert!(queue_full.message().contains(QUEUE_FULL_REFUSAL));
    assert!(!queue_full.message().contains(RESIDENT_LIMIT_REFUSAL));

    // Permanent: an empty queue, but the presented engines already fill the resident
    // limit, so no drain frees room. A lone item is admitted only inside that limit.
    let mut state = SessionState::default();
    state.rich_presented_bytes = state.maximum_resident_work_bytes;
    let resident = state.checked_pending_work_total(1).expect_err("resident limit");
    assert!(resident.message().contains(RESIDENT_LIMIT_REFUSAL));
    assert!(!resident.message().contains(QUEUE_FULL_REFUSAL));
    let reserve = state.reserve_rich_execution(1).expect_err("resident limit");
    assert!(reserve.message().contains(RESIDENT_LIMIT_REFUSAL));

    // Drainable: executing or queued rich bytes release room, so the same overflow is
    // reported as queue-full, never as the permanent limit.
    let mut state = SessionState::default();
    state.rich_presented_bytes = state.maximum_resident_work_bytes;
    state.rich_execution_bytes = 1;
    let executing = state.checked_pending_work_total(1).expect_err("executing rich bytes");
    assert!(executing.message().contains(QUEUE_FULL_REFUSAL));
    assert!(!executing.message().contains(RESIDENT_LIMIT_REFUSAL));
    let mut state = SessionState::default();
    state.rich_presented_bytes = state.maximum_resident_work_bytes;
    state.rich_queued_bytes = 1;
    let queued = state.checked_pending_work_with_rich(1, 0, 0).expect_err("queued rich bytes");
    assert!(queued.message().contains(QUEUE_FULL_REFUSAL));
    assert!(!queued.message().contains(RESIDENT_LIMIT_REFUSAL));
}
