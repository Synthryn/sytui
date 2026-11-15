use std::sync::Mutex;

use super::super::frame_conversion::CompactNativeEvent;
use super::super::types::{CommitFailure, CompletedCommit, SessionState};
use super::{CommitWaitDecision, commit_wait_decision};
use crate::{BindingError, NativeEvent};

fn state_with_event(transaction: &str) -> Mutex<SessionState> {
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
    Mutex::new(state)
}

#[test]
fn timed_out_wait_prefers_the_matching_event_in_reacquired_state() {
    let state = state_with_event("2");
    let state = state.lock().expect("state lock");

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
    let state = Mutex::new(state);
    let state = state.lock().expect("state lock");

    assert_eq!(
        commit_wait_decision(&state, "2", true).expect("failed completion wait decision"),
        CommitWaitDecision::Ready,
    );
}

#[test]
fn timed_out_wait_expires_when_no_completion_exists() {
    let state = Mutex::new(SessionState::default());
    let state = state.lock().expect("state lock");

    assert_eq!(
        commit_wait_decision(&state, "2", true).expect("wait decision"),
        CommitWaitDecision::TimedOut,
    );
    assert_eq!(
        commit_wait_decision(&state, "2", false).expect("pending wait decision"),
        CommitWaitDecision::Pending,
    );
}
