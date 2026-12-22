use super::super::frame_conversion::CompactNativeEvent;
use super::super::types::{CommitFailure, CompletedCommit, SessionState};
use super::{CommitWaitDecision, commit_wait_decision};
use crate::{BindingError, NativeEvent};

fn state_with_event(transaction: &str) -> SessionState {
    let mut state = SessionState::default();
    let event = CompactNativeEvent::from_native(
        NativeEvent {
            kind: String::from("commit"),
            transaction: String::from(transaction),
            node_count: 0,
            applied: None,
            style_diagnostics: None,
        },
        None,
    )
    .expect("compact completion event");
    state.completed.push_back(CompletedCommit::Event {
        event: Box::new(event),
        resident_bytes: 0,
        applied_resident_bytes: 0,
    });
    state
}

#[test]
fn timed_out_wait_prefers_a_matching_event() {
    let state = state_with_event("2");

    assert_eq!(
        commit_wait_decision(&state, "2", true).expect("wait decision"),
        CommitWaitDecision::Ready,
    );
    assert_eq!(
        commit_wait_decision(&state, "3", true).expect("unmatched wait decision"),
        CommitWaitDecision::TimedOut,
    );
}

#[test]
fn timed_out_wait_keeps_completion_errors_drainable() {
    let mut state = SessionState::default();
    state.completed.push_back(CompletedCommit::Error(CommitFailure {
        error: BindingError::invalid_state("worker commit failed"),
        transaction: Some(2),
        recovery_required: false,
    }));

    assert_eq!(
        commit_wait_decision(&state, "2", true).expect("failed completion wait decision"),
        CommitWaitDecision::Ready,
    );
}

#[test]
fn timed_out_wait_expires_when_no_completion_exists() {
    let state = SessionState::default();

    assert_eq!(
        commit_wait_decision(&state, "2", true).expect("wait decision"),
        CommitWaitDecision::TimedOut,
    );
    assert_eq!(
        commit_wait_decision(&state, "2", false).expect("pending wait decision"),
        CommitWaitDecision::Pending,
    );
}
