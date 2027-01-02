use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{
    NativeFrameInspectionQuery, NativeFrameSnapshot, NativeGeometryMask, NativeHitTestMask,
    NativeSession,
};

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
    };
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

/// A scene whose geometry outweighs the rest of a 6x3 frame.
fn large_geometry_scene(transaction: u64) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: text("aaaa") },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    for node in 3..400 {
        operations.push(Mutation::CreateText {
            handle: handle(node),
            parent: handle(1),
            text: text("row"),
        });
        operations.push(Mutation::Append { parent: handle(1), child: handle(node) });
    }
    batch(transaction, operations)
}

fn newest_host_geometry_bytes(session: &NativeSession) -> usize {
    let state = session.state.lock().expect("state lock");
    let frame = state.host_frames.back().expect("retained host frame");
    super::kept_geometry_resident_bytes(&frame.applied.geometry).expect("geometry bytes")
}

#[test]
fn eight_frames_sharing_one_geometry_are_charged_one_geometry_and_all_stay_retained() {
    let session = session(6, 3);
    let first = commit(&session, 1, &large_geometry_scene(1));
    let frame_bytes = newest_host_frame_bytes(&session);
    let geometry_bytes = newest_host_geometry_bytes(&session);
    assert!(geometry_bytes > frame_bytes / 2, "{geometry_bytes} of {frame_bytes} is geometry");
    // One geometry with eight frames beside it, and room for the next event and the witness
    // it replaces while a commit publishes. Eight frames charged a geometry each do not fit.
    let limit = 3 * frame_bytes + 8 * (frame_bytes - geometry_bytes);
    session.state.lock().expect("state lock").maximum_completed_event_bytes = limit;

    for transaction in 2..=8 {
        // The same width as the text it replaces, so the commit shares the geometry.
        commit(&session, transaction, &set_text(transaction, &format!("t{transaction:03}")));
    }

    {
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.host_frames.len(), 8, "all eight frames fit the limit");
        let shared = &state.host_frames[0].applied.geometry;
        assert!(
            state
                .host_frames
                .iter()
                .all(|frame| std::sync::Arc::ptr_eq(&frame.applied.geometry, shared)),
            "the frames share one geometry",
        );
        let frames: usize = state.host_frames.iter().map(|frame| frame.resident_bytes).sum();
        assert_eq!(
            state.completed_event_bytes + state.host_frame_resident_bytes(),
            frames - 7 * geometry_bytes,
            "the shared geometry is charged once",
        );
    };
    assert!(session.frame_snapshot_handle(&first).expect("fetch").is_some());
    session.dispose_handle().expect("dispose");
}

#[test]
fn frames_with_distinct_geometries_are_each_charged() {
    let session = session(6, 3);
    commit(&session, 1, &large_geometry_scene(1));
    // Each rewrite changes the text width, so each commit assembles its own geometry.
    commit(&session, 2, &set_text(2, "aa"));
    commit(&session, 3, &set_text(3, "a"));

    let state = session.state.lock().expect("state lock");
    let geometry = |index: usize| &state.host_frames[index].applied.geometry;
    assert!(
        !std::sync::Arc::ptr_eq(geometry(0), geometry(1))
            && !std::sync::Arc::ptr_eq(geometry(1), geometry(2))
            && !std::sync::Arc::ptr_eq(geometry(0), geometry(2)),
        "the frames hold three geometries",
    );
    let frames: usize = state.host_frames.iter().map(|frame| frame.resident_bytes).sum();
    assert_eq!(state.completed_event_bytes + state.host_frame_resident_bytes(), frames);
    drop(state);
    session.dispose_handle().expect("dispose");
}

#[test]
fn a_failed_table_build_is_reported_once_with_its_transaction_and_the_events_behind_it_drain() {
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
    session.commit_handle(&set_text(3, "yy")).expect("third commit accepted");
    assert!(session.wait_for_commit_handle("3").expect("third commit wait"));
    // The build of the second frame fails for good, as a broken screen invariant would.
    fail_second.store(true, std::sync::atomic::Ordering::Relaxed);

    let delivered = session.drain_events_handle(3).expect("the first event is still delivered");
    assert_eq!(delivered.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(), ["1"]);

    session.drain_events_handle(3).expect_err("the failed build is reported");
    assert!(!session.failed_commit_requires_recovery_handle().expect("recovery state"));
    assert_eq!(
        session.failed_commit_transaction_handle().expect("failed transaction").as_deref(),
        Some("2"),
    );
    assert_eq!(session.pending_events_handle().expect("pending events"), 1);

    let behind = session.drain_events_handle(3).expect("the failure is reported once").remove(0);
    assert_eq!(behind.transaction, "3");
    assert_eq!(first_row_text(&behind.applied.expect("applied").native_frame), "yy");
    assert_eq!(session.failed_commit_transaction_handle().expect("failed transaction"), None);
    session.dispose_handle().expect("dispose");
}

/// Three commits with distinct geometries, the first two drained. Returns the first frame's
/// hash and the bytes the third commit needs beside what is already retained.
fn three_commits(session: &NativeSession, limit: Option<usize>) -> (String, usize) {
    let first = commit(session, 1, &scene(1));
    commit(session, 2, &set_text(2, "zz"));
    let retained = charged_bytes(session);
    if let Some(limit) = limit {
        session.state.lock().expect("state lock").maximum_completed_event_bytes = limit;
    }
    session.commit_handle(&set_text(3, "y")).expect("third commit accepted");
    assert!(session.wait_for_commit_handle("3").expect("third commit wait"));
    let published = session.state.lock().expect("state lock").completed_event_bytes;
    session.drain_events_delta_handle(1).expect("delta drain");
    (first, retained + published)
}

#[test]
fn an_optional_inspection_record_yields_before_a_host_frame_does() {
    // The most the third commit holds at once: the witness, the oldest frame and its own event.
    let probe = session(6, 3);
    let (_, limit) = three_commits(&probe, None);
    probe.dispose_handle().expect("dispose");
    let unarmed = session(6, 3);
    let (first, _) = three_commits(&unarmed, Some(limit));
    assert!(
        unarmed.frame_snapshot_handle(&first).expect("fetch").is_some(),
        "the limit holds all three frames",
    );
    unarmed.dispose_handle().expect("dispose");

    let session = session(6, 3);
    session.enable_frame_inspection_handle(true).expect("arm frame inspection");
    let (first, _) = three_commits(&session, Some(limit));

    assert!(
        session.frame_snapshot_handle(&first).expect("fetch").is_some(),
        "the host frame outranks the inspection record",
    );
    let applied = session.last_applied_commit_handle().expect("applied").expect("witness");
    let read = session
        .read_frame_inspection_handle(&NativeFrameInspectionQuery {
            transaction: applied.transaction,
            session_generation: applied.session_generation,
            scene_revision: applied.scene_revision,
            root_epoch: applied.root_epoch,
        })
        .expect("inspection read");
    assert_eq!(read.refusal.as_deref(), Some("evicted"), "the record had no room left");
    session.dispose_handle().expect("dispose");
}

/// Commits the scene with its text nodes bound to public targets, so it has hit regions.
fn commit_bound_scene(session: &NativeSession) {
    commit_bound(session, 1, &scene(1));
}

fn commit_bound(session: &NativeSession, transaction: u64, bytes: &[u8]) {
    let binding = |node: u64| crate::NativeTargetBinding {
        public_node: (9000 + node).to_string(),
        native_node: node.to_string(),
        generation: String::from("1"),
    };
    let context = crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 6,
        rows: 3,
        frame: None,
        style_states: None,
        target_bindings: Some(vec![binding(1), binding(2)]),
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    };
    session.commit_with_context_handle(bytes, context).expect("commit accepted");
    assert!(session.wait_for_commit_handle(&transaction.to_string()).expect("commit wait"));
}

fn drain_frame_hash(session: &NativeSession) -> String {
    let event = session.drain_events_delta_handle(1).expect("delta drain").remove(0);
    event.applied.expect("applied").native_frame.frame_hash
}

/// A rounded mask over the first hit region of the applied commit.
fn rounded_mask(session: &NativeSession) -> NativeHitTestMask {
    rounded_mask_over(session, 1)
}

fn rounded_mask_over(session: &NativeSession, node: u64) -> NativeHitTestMask {
    let state = session.state.lock().expect("state lock");
    let applied = &state.last_applied_commit.as_ref().expect("applied commit").applied;
    let told = applied.geometry.told();
    let mut regions = told.hit_regions.iter();
    let region = regions.find(|region| region.target.native_node.get() == node);
    let region = region.expect("hit region");
    let bounds = region.clip_rect.unwrap_or(region.rect);
    let pixels = usize::try_from(bounds.width * bounds.height).expect("mask size");
    NativeHitTestMask {
        transaction: applied.transaction.clone(),
        session_generation: applied.session_generation.clone(),
        scene_revision: applied.scene_revision.clone(),
        root_epoch: applied.root_epoch.clone(),
        columns: applied.columns,
        rows: applied.rows,
        geometry_hash: applied.geometry.geometry_hash.clone(),
        region: region.target,
        target: region.target,
        mask: NativeGeometryMask {
            bounds,
            depth: 1,
            shape_generation: String::from("1"),
            data: vec![u8::MAX; pixels],
        },
    }
}

fn witness_bytes(session: &NativeSession) -> usize {
    let state = session.state.lock().expect("state lock");
    state.last_applied_commit.as_ref().expect("applied commit").applied_resident_bytes
}

#[test]
fn rounded_masks_on_a_drained_frame_charge_only_the_masks() {
    let session = session(6, 3);
    commit_bound_scene(&session);
    let frame_hash = drain_frame_hash(&session);
    assert_eq!(charged_bytes(&session), witness_bytes(&session));

    let mask = rounded_mask(&session);
    assert!(session.set_hit_test_masks_handle(std::slice::from_ref(&mask)).expect("masks"));

    let charged = witness_bytes(&session);
    assert_eq!(charged_bytes(&session), charged, "the drained frame is not charged again");

    assert!(session.set_hit_test_masks_handle(&[mask]).expect("the same masks"));
    assert_eq!(charged_bytes(&session), charged, "the same masks charge nothing more");
    assert!(session.frame_snapshot_handle(&frame_hash).expect("fetch").is_some());
    session.dispose_handle().expect("dispose");
}

#[test]
fn rounded_masks_set_before_the_drain_leave_one_charged_frame_after_it() {
    let session = session(6, 3);
    commit_bound_scene(&session);
    let mask = rounded_mask(&session);
    assert!(session.set_hit_test_masks_handle(&[mask]).expect("masks"));

    let frame_hash = drain_frame_hash(&session);

    let witness = witness_bytes(&session);
    assert_eq!(charged_bytes(&session), witness, "the witness and its host frame are one frame");
    assert!(session.frame_snapshot_handle(&frame_hash).expect("fetch").is_some());
    session.dispose_handle().expect("dispose");
}

#[test]
fn a_mask_is_told_until_the_next_commit_also_over_a_box_out_of_view() {
    let session = session(6, 3);
    commit_bound_scene(&session);
    let masks = |session: &NativeSession| {
        let applied = session.last_applied_commit_handle().expect("read").expect("applied");
        let regions = applied.geometry.hit_regions.iter();
        regions.filter(|region| region.rounded_mask.is_some()).count()
    };
    let mask = rounded_mask(&session);
    assert!(session.set_hit_test_masks_handle(std::slice::from_ref(&mask)).expect("masks"));
    assert_eq!(masks(&session), 1);

    let mut wrong = mask;
    wrong.region.generation = crate::NativeId(77);
    session.set_hit_test_masks_handle(&[wrong]).unwrap_err();

    let style = |name, value| Mutation::SetStyle { handle: handle(1), name: text(name), value };
    let scrolled = vec![
        style("height", PropertyValue::Integer(1)),
        style("overflow", PropertyValue::Text(text("scroll"))),
        Mutation::SetProperty {
            handle: handle(1),
            name: text("offsetRow"),
            value: PropertyValue::Integer(1),
        },
    ];
    commit_bound(&session, 2, &batch(2, scrolled));
    assert_eq!(masks(&session), 0);
    let applied = session.last_applied_commit_handle().expect("read").expect("applied");
    let mut regions = applied.geometry.hit_regions.iter();
    let hidden = regions.find(|region| region.target.native_node == "2").expect("first line");
    assert!(!hidden.visible);
    let mask = rounded_mask_over(&session, 2);
    assert!(session.set_hit_test_masks_handle(&[mask]).expect("masks"));
    assert_eq!(masks(&session), 1);
    session.dispose_handle().expect("dispose");
}
