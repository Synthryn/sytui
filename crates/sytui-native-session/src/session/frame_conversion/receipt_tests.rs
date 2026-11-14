use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{NativeFrameSnapshot, NativeSession};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .expect("batch")
        .encode()
        .expect("encoded batch")
}

/// A plain line with a wide glyph above a styled line, in a viewport that leaves empty runs.
fn scene(transaction: u64) -> Vec<u8> {
    batch(
        transaction,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: text("a🙂b") },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::CreateText { handle: handle(3), parent: handle(1), text: text("ok") },
            Mutation::SetStyle {
                handle: handle(3),
                name: text("foreground"),
                value: PropertyValue::Text(text("red")),
            },
            Mutation::Append { parent: handle(1), child: handle(3) },
        ],
    )
}

fn session(columns: u16, rows: u16) -> NativeSession {
    let session = NativeSession::with_event_limit(4);
    {
        let mut state = session.state.lock().expect("state lock");
        state.frame_columns = columns;
        state.frame_rows = rows;
    }
    session
}

fn commit(session: &NativeSession, transaction: u64, bytes: &[u8]) -> String {
    session.commit_handle(bytes).expect("commit accepted");
    assert!(session.wait_for_commit_handle(&transaction.to_string()).expect("commit wait"));
    let header = session
        .drain_events_delta_handle(1)
        .expect("delta drain")
        .remove(0)
        .applied
        .expect("applied")
        .native_frame;
    assert!(header.spans.is_empty() && header.cells.is_empty(), "the drain sends no tables");
    header.frame_hash
}

fn flags(selectable: bool, selected: bool, renderer_selected: bool) -> String {
    format!("{}{}{}", u8::from(selectable), u8::from(selected), u8::from(renderer_selected))
}

fn spans(frame: &NativeFrameSnapshot) -> Vec<String> {
    frame
        .spans
        .iter()
        .map(|span| {
            format!(
                "{}@{},{} w{} {:?} style={} source={:?}..{:?} node={:?} {}",
                span.id,
                span.row,
                span.column,
                span.width,
                span.text,
                span.style_id,
                span.source_start,
                span.source_end,
                span.source_node,
                flags(span.selectable, span.selected, span.renderer_selected),
            )
        })
        .collect()
}

/// Row-major cells with consecutive identical cells folded into one counted run.
fn cell_runs(frame: &NativeFrameSnapshot) -> Vec<String> {
    let mut runs: Vec<(String, usize)> = Vec::new();
    for cell in &frame.cells {
        let key = format!(
            "{} span={:?} offset={:?} style={} {}",
            cell.kind,
            cell.span_id,
            cell.head_offset,
            cell.style_id,
            flags(cell.selectable, cell.selected, cell.renderer_selected),
        );
        match runs.last_mut() {
            Some((last, count)) if *last == key => *count += 1,
            _ => runs.push((key, 1)),
        }
    }
    runs.into_iter().map(|(key, count)| format!("{count}x {key}")).collect()
}

fn table_builds(session: &NativeSession) -> usize {
    let state = session.state.lock().expect("state lock");
    state.last_applied_commit.as_ref().expect("applied commit").applied.native_frame.table_builds()
}

fn set_text(transaction: u64, value: &str) -> Vec<u8> {
    batch(transaction, vec![Mutation::SetText { handle: handle(2), text: text(value) }])
}

fn first_row_text(frame: &NativeFrameSnapshot) -> String {
    frame.spans.iter().filter(|span| span.row == 0).map(|span| span.text.as_str()).collect()
}

#[test]
fn unread_commit_builds_no_frame_tables_and_a_read_returns_the_committed_frame() {
    let session = session(6, 3);
    let frame_hash = commit(&session, 1, &scene(1));
    assert_eq!(table_builds(&session), 0, "committing and draining the header builds no tables");

    let frame = session.frame_snapshot_handle(&frame_hash).expect("fetch").expect("frame");

    assert_eq!(table_builds(&session), 1);

    assert_eq!(frame.frame_hash, frame_hash);
    assert_eq!((frame.columns, frame.rows), (6, 3));
    assert_eq!(
        spans(&frame),
        [
            "0@0,0 w1 \"a\" style=0 source=Some(0)..Some(1) node=Some(\"2\") 000",
            "1@0,1 w2 \"🙂\" style=0 source=Some(1)..Some(3) node=Some(\"2\") 000",
            "2@0,3 w1 \"b\" style=0 source=Some(3)..Some(4) node=Some(\"2\") 000",
            "3@1,0 w1 \"o\" style=9223372036854776320 source=Some(0)..Some(1) node=Some(\"3\") 000",
            "4@1,1 w1 \"k\" style=9223372036854776320 source=Some(1)..Some(2) node=Some(\"3\") 000",
        ]
    );
    assert_eq!(
        cell_runs(&frame),
        [
            "1x head span=Some(\"0\") offset=None style=0 000",
            "1x head span=Some(\"1\") offset=None style=0 000",
            "1x continuation span=Some(\"1\") offset=Some(1) style=0 000",
            "1x head span=Some(\"2\") offset=None style=0 000",
            "2x empty span=None offset=None style=0 000",
            "1x head span=Some(\"3\") offset=None style=9223372036854776320 000",
            "1x head span=Some(\"4\") offset=None style=9223372036854776320 000",
            "10x empty span=None offset=None style=0 000",
        ]
    );
    session.dispose_handle().expect("dispose");
}

#[test]
fn a_frame_read_after_newer_commits_is_the_frame_of_its_own_commit_or_absent() {
    let session = session(6, 3);
    let first = commit(&session, 1, &scene(1));
    let second = commit(&session, 2, &set_text(2, "zz"));

    let read = |frame_hash: &str| session.frame_snapshot_handle(frame_hash).expect("fetch");
    let old = read(&first).expect("first frame is still retained");
    assert_eq!((old.frame_hash.as_str(), first_row_text(&old).as_str()), (first.as_str(), "a🙂b"));
    let new = read(&second).expect("second frame");
    assert_eq!((new.frame_hash.as_str(), first_row_text(&new).as_str()), (second.as_str(), "zz"));

    // Enough newer frames to push the first out of the retained window.
    for transaction in 3..=10 {
        commit(&session, transaction, &set_text(transaction, &format!("t{transaction}")));
    }
    assert!(read(&first).is_none(), "an evicted frame is absent, never a newer one");
    session.dispose_handle().expect("dispose");
}

/// What the completed-event limit bounds: the events and the witness, and the host frames
/// beside them.
fn charged_bytes(session: &NativeSession) -> usize {
    let state = session.state.lock().expect("state lock");
    state.completed_event_bytes + state.host_frame_resident_bytes()
}

fn newest_host_frame_bytes(session: &NativeSession) -> usize {
    let state = session.state.lock().expect("state lock");
    state.host_frames.back().expect("retained host frame").resident_bytes
}

#[test]
fn an_80x512_retained_frame_stays_within_the_default_limit() {
    let session = session(80, 512);
    commit(&session, 1, &scene(1));

    let frame_bytes = newest_host_frame_bytes(&session);
    assert!(
        frame_bytes <= crate::terminal::DEFAULT_OUTPUT_BYTES,
        "an 80x512 retained frame exceeded the resident limit: {frame_bytes}"
    );
    assert_eq!(charged_bytes(&session), frame_bytes, "the newest frame is charged once");
    session.dispose_handle().expect("dispose");
}

#[test]
fn retained_host_frames_count_toward_the_limit_and_the_oldest_yield_first() {
    let session = session(80, 512);
    let first = commit(&session, 1, &scene(1));
    // Room for the witness and the next event beside it, and not for eight frames.
    let limit = 4 * newest_host_frame_bytes(&session);
    session.state.lock().expect("state lock").maximum_completed_event_bytes = limit;

    let mut newest = String::new();
    for transaction in 2..=10 {
        newest = commit(&session, transaction, &set_text(transaction, &format!("t{transaction}")));
        let charged = charged_bytes(&session);
        assert!(charged <= limit, "commit {transaction} retained {charged} of {limit} bytes");
    }

    let retained = session.state.lock().expect("state lock").host_frames.len();
    assert!((2..8).contains(&retained), "{retained} frames fit the limit");
    let read = |frame_hash: &str| session.frame_snapshot_handle(frame_hash).expect("fetch");
    assert!(read(&first).is_none(), "the oldest frame yielded");
    assert_eq!(first_row_text(&read(&newest).expect("newest frame")), "t10");
    session.dispose_handle().expect("dispose");
}

#[test]
fn dispose_releases_the_retained_host_frames() {
    let session = session(6, 3);
    commit(&session, 1, &scene(1));
    commit(&session, 2, &set_text(2, "zz"));
    assert!(session.state.lock().expect("state lock").host_frame_resident_bytes() > 0);

    session.dispose_handle().expect("dispose");

    let state = session.state.lock().expect("state lock");
    assert!(state.host_frames.is_empty());
    assert_eq!(state.completed_event_bytes + state.host_frame_resident_bytes(), 0);
}

#[test]
fn a_failed_table_build_leaves_its_event_and_the_ones_before_it_drainable() {
    let session = session(6, 3);
    session.commit_handle(&scene(1)).expect("first commit accepted");
    assert!(session.wait_for_commit_handle("1").expect("first commit wait"));
    session.commit_handle(&set_text(2, "zz")).expect("second commit accepted");
    assert!(session.wait_for_commit_handle("2").expect("second commit wait"));
    let fail_second = {
        let state = session.state.lock().expect("state lock");
        let applied = &state.last_applied_commit.as_ref().expect("applied commit").applied;
        std::sync::Arc::clone(&applied.native_frame.fail_table_builds)
    };
    fail_second.store(true, std::sync::atomic::Ordering::Relaxed);

    let delivered = session.drain_events_handle(2).expect("the first event is still delivered");
    assert_eq!(delivered.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(), ["1"]);
    session.drain_events_handle(2).expect_err("the failed build is reported");
    assert_eq!(session.pending_events_handle().expect("pending events"), 1);

    fail_second.store(false, std::sync::atomic::Ordering::Relaxed);
    let recovered = session.drain_events_handle(2).expect("drain after the failure").remove(0);
    assert_eq!(recovered.transaction, "2");
    assert_eq!(first_row_text(&recovered.applied.expect("applied").native_frame), "zz");
    session.dispose_handle().expect("dispose");
}
