use super::*;

/// A session whose first frame is on screen and whose terminal is then lent out.
fn lent_session() -> NativeSession {
    let session = NativeSession::with_event_limit(8);
    session
        .commit_with_context_handle(&dense_text_batch(1), context(1))
        .assert_value("first frame");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).assert_value("first frame output");
    mark_test_terminal_physical(&session);
    release(&session);
    session
}

/// Releasing runs ahead of held work, so its completion also proves the worker has looked at the
/// queue and left that work where it was.
fn release(session: &NativeSession) {
    session
        .suspend_terminal_handle(true)
        .assert_value("release queued")
        .wait_handle()
        .assert_value("release settles");
}

fn resume(session: &NativeSession) {
    session
        .suspend_terminal_handle(false)
        .assert_value("resume queued")
        .wait_handle()
        .assert_value("resume settles");
}

fn commit_unchanged(session: &NativeSession, transaction: u64) {
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        }],
    )
    .assert_value("unchanged batch")
    .encode()
    .assert_value("encoded unchanged batch");
    session
        .commit_with_context_handle(&batch, context(transaction))
        .assert_value("commit admitted");
}

mod lent_terminal {
    use super::*;

    #[test]
    fn a_commit_writes_nothing_until_resume_and_then_repaints_in_full() {
        let session = lent_session();
        commit_unchanged(&session, 2);
        release(&session);
        assert_eq!(session.drain_output_handle(u32::MAX).assert_value("output"), [] as [u8; 0]);
        assert_eq!(session.pending_ready_events_handle().assert_value("ready events"), 0);

        resume(&session);
        assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
        let output = session.drain_output_handle(u32::MAX).assert_value("output after resume");
        let output = String::from_utf8_lossy(&output);
        assert!(output.contains("abc"), "{output:?}");
    }

    #[test]
    fn held_commits_run_in_order_after_resume() {
        let session = lent_session();
        commit_unchanged(&session, 2);
        commit_unchanged(&session, 3);
        resume(&session);
        let both = crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().assert_value("ready events") == 2
        });
        assert!(both, "held commits did not complete");
        let events = session.drain_events_handle(2).assert_value("events");
        assert!(events.iter().all(|event| event.applied.is_some()), "{events:?}");
        let order: Vec<_> = events.iter().map(|event| event.transaction.as_str()).collect();
        assert_eq!(order, ["2", "3"]);
    }

    #[test]
    fn disposal_finishes_with_work_held() {
        let session = lent_session();
        commit_unchanged(&session, 2);
        release(&session);
        session.dispose_handle().assert_value("dispose while lent");
    }
}
