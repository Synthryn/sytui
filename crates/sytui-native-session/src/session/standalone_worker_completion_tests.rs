use super::*;

#[test]
fn completed_event_stays_hidden_until_final_receipt_publication() {
    let mut state =
        SessionState { worker_completion_probe_enabled: true, ..SessionState::default() };
    let event = CompactNativeEvent::from_native(
        NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 0,
            applied: None,
            style_diagnostics: None,
        },
        None,
    )
    .expect("compact event");
    state.completed.push_back(CompletedCommit::Event {
        event: Box::new(event),
        resident_bytes: 0,
        applied_resident_bytes: 0,
    });
    state.worker_completion_receipts.insert(
        1,
        WorkerCompletionReceiptState {
            receipt: NativeWorkerCompletionReceipt::default(),
            ready_signaled: false,
            ready_publication_micros: None,
        },
    );
    assert_eq!(state.completed_event_visible_len(), 0);
    state.worker_completion_receipts.get_mut(&1).expect("receipt state").ready_signaled = true;
    assert_eq!(state.completed_event_visible_len(), 1);
}
