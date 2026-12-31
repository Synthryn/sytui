//! A frame that fails leaves the scroll containers of the next one where they stood.

use super::*;

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn encoded(transaction: u64, mut mutations: Vec<Mutation>) -> Vec<u8> {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("batch")
        .encode()
        .assert_value("encoded batch")
}

/// A container four rows high, scrolled to its sixth row, with six children of two rows.
fn scrolled_batch() -> Vec<u8> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(text("column"))),
        style(1, "width", PropertyValue::Integer(20)),
        style(1, "height", PropertyValue::Integer(4)),
        style(1, "overflow-y", PropertyValue::Text(text("scroll"))),
        Mutation::SetProperty {
            handle: handle(1),
            name: text("offsetRow"),
            value: PropertyValue::Integer(5),
        },
    ];
    for child in 2..8 {
        mutations.extend([
            Mutation::CreateView { handle: handle(child), parent: handle(1) },
            style(child, "height", PropertyValue::Integer(2)),
            style(child, "flex-shrink", PropertyValue::Integer(0)),
        ]);
    }
    encoded(1, mutations)
}

/// The first child, above the rows on screen, takes `rows`.
fn grown_batch(transaction: u64, rows: i64) -> Vec<u8> {
    encoded(transaction, vec![style(2, "height", PropertyValue::Integer(rows))])
}

#[track_caller]
fn offset(session: &NativeSession) -> u32 {
    let applied =
        session.last_applied_commit_handle().assert_value("applied query").assert_value("applied");
    let placements = applied.geometry.placements;
    placements
        .iter()
        .find(|item| item.native_node == "1")
        .assert_value("container")
        .scroll_offset
        .rows
}

#[track_caller]
fn drawn(session: &NativeSession, batch: &[u8], context: NativeCommitContext) -> u32 {
    session.commit_with_context_handle(batch, context).assert_value("commit accepted");
    drain_ready_events(session, 1);
    offset(session)
}

#[track_caller]
fn wait_for_failure(session: &NativeSession) {
    assert!(
        crate::test_wait::wait_until(|| session
            .pending_ready_events_handle()
            .assert_value("ready")
            > 0),
        "native worker did not publish the failure"
    );
}

/// A session whose next write fails once the hook is armed.
fn session_with_failing_write() -> (NativeSession, Arc<OutputFailureHook>) {
    let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(false) });
    let render = RenderDelayHook::new();
    render.armed.store(false, Ordering::Release);
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
            8,
            render,
            Arc::clone(&failure),
        );
    (session, failure)
}

#[test]
fn a_refused_frame_moves_no_scroll_container() {
    let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
    assert_eq!(drawn(&session, &scrolled_batch(), context(1)), 5);
    assert_eq!(drawn(&session, &grown_batch(2, 6), context(2)), 9);
    let mut refused = context(3);
    // Two nodes cannot both hold focus.
    refused.style_states = Some(vec![style_state(1, 1, Some(true)), style_state(2, 1, Some(true))]);
    session.commit_with_context_handle(&grown_batch(3, 7), refused).expect("commit accepted");
    wait_for_failure(&session);
    session.drain_events_handle(1).expect_err("the frame fails");
    assert_eq!(drawn(&session, &grown_batch(4, 6), context(4)), 9);
}

#[test]
fn the_frame_that_repairs_a_failed_write_moves_no_scroll_container() {
    let (session, failure) = session_with_failing_write();
    assert_eq!(drawn(&session, &scrolled_batch(), context(1)), 5);
    assert_eq!(drawn(&session, &grown_batch(2, 6), context(2)), 9);
    failure.armed.store(true, Ordering::Release);
    session.commit_with_context_handle(&grown_batch(3, 7), context(3)).expect("commit accepted");
    wait_for_failure(&session);
    session.drain_events_handle(1).expect_err("the frame fails");
    let mut repair = context(4);
    repair.full_frame = Some(true);
    repair.recovery_of_transaction = Some(String::from("3"));
    assert_eq!(drawn(&session, &grown_batch(4, 7), repair), 10);
}

#[test]
fn the_repair_of_a_frame_that_scrolled_scrolls_as_far() {
    let (session, failure) = session_with_failing_write();
    assert_eq!(drawn(&session, &scrolled_batch(), context(1)), 5);
    assert_eq!(drawn(&session, &grown_batch(2, 6), context(2)), 9);
    let up = |transaction| {
        let command = crate::NativeScrollCommand {
            kind: String::from("line"),
            node: String::from("1"),
            amount: Some(-2),
            axis: None,
            smooth: None,
            at_millis: 0.0,
            scope: None,
        };
        let mut context = context(transaction);
        context.scroll = Some(crate::NativeScrollInput { feel: None, commands: vec![command] });
        context
    };
    failure.armed.store(true, Ordering::Release);
    // A row more above, then two rows up.
    session.commit_with_context_handle(&grown_batch(3, 7), up(3)).expect("commit accepted");
    wait_for_failure(&session);
    session.drain_events_handle(1).expect_err("the frame fails");
    let mut repair = up(4);
    repair.full_frame = Some(true);
    repair.recovery_of_transaction = Some(String::from("3"));
    assert_eq!(drawn(&session, &grown_batch(4, 7), repair), 8);
}
