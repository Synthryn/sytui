use super::{prelude::*, support::*};

const COLUMNS: i64 = 128;
const ROWS: i64 = 128;

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle: handle(node),
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).assert_value("name"),
        value,
    }
}

/// Two rounded panels of 4 MiB of pixels each: one frame's upload budget admits one.
/// They are translucent, so each is one whole surface: an opaque rounded box is pixels
/// only at its corners.
fn wide_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(
            1,
            "direction",
            PropertyValue::Text(BoundedText::try_from_str("column", 16).assert_value("text")),
        ),
        style(1, "width", PropertyValue::Integer(COLUMNS)),
        style(1, "height", PropertyValue::Integer(ROWS)),
    ];
    // Different colors: identical surfaces would share one content-addressed upload.
    for (node, color) in [(10_u64, "#0000ffcc"), (11, "#00ff00cc")] {
        operations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(1) },
            style(node, "width", PropertyValue::Integer(COLUMNS)),
            style(node, "height", PropertyValue::Integer(ROWS / 2)),
            style(node, "radius", PropertyValue::Integer(8)),
            style(
                node,
                "background",
                PropertyValue::Text(BoundedText::try_from_str(color, 16).assert_value("text")),
            ),
            Mutation::Append { parent: handle(1), child: handle(node) },
        ]);
    }
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).assert_value("tx") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

fn uploads(output: &[u8]) -> usize {
    String::from_utf8_lossy(output).matches("a=t").count()
}

#[expect(
    clippy::disallowed_methods,
    reason = "The follow-up is worker-timed; the test bounds its wait by wall-clock time."
)]
#[test]
fn an_oversized_static_scene_finishes_uploading_without_new_input() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(8);
    session.resize_handle(128, 128).assert_value("resize");
    let _ = drain_ready_input(&session, 1);
    session.commit_handle(&wide_scene()).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");

    let first = session.drain_output_handle(u32::MAX).assert_value("first output");
    assert_eq!(uploads(&first), 1, "the budget admits one panel in the first frame");

    // Nothing is committed and no input arrives: the worker alone finishes the upload.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let mut follow_up = Vec::new();
    while uploads(&follow_up) == 0 {
        assert!(std::time::Instant::now() < deadline, "the deferred panel never uploaded");
        follow_up.extend(session.drain_output_handle(u32::MAX).assert_value("follow-up output"));
        std::thread::yield_now();
    }
    assert_eq!(uploads(&follow_up), 1, "the follow-up uploads the deferred panel once");
    assert!(
        !String::from_utf8_lossy(&follow_up).contains("\x1b[2J"),
        "a follow-up frame never clears the screen"
    );
    assert_eq!(session.pending_ready_events_handle().assert_value("events"), 0);
    session.dispose_handle().assert_value("dispose");
}

#[expect(
    clippy::disallowed_methods,
    reason = "The follow-up is worker-timed; the test bounds its wait by wall-clock time."
)]
#[test]
fn a_refused_commit_leaves_the_pictures_still_to_come_to_the_frame_before_it() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(8);
    session.resize_handle(128, 128).assert_value("resize");
    let _ = drain_ready_input(&session, 1);
    session.commit_handle(&wide_scene()).assert_value("admit");
    // The host has not taken the first frame, so the second panel is still to come.
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    let unknown = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: handle(99) },
            Mutation::Commit { transaction: TransactionId::new(2).assert_value("tx") },
        ],
    )
    .assert_value("batch")
    .encode()
    .assert_value("wire");
    session.commit_handle(&unknown).assert_value("queued");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).expect_err("the batch names a node that is not there");

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let mut output = Vec::new();
    while uploads(&output) < 2 {
        assert!(std::time::Instant::now() < deadline, "the second panel never came");
        output.extend(session.drain_output_handle(u32::MAX).assert_value("output"));
        std::thread::yield_now();
    }
    session.dispose_handle().assert_value("dispose");
}

#[expect(
    clippy::disallowed_methods,
    reason = "The follow-up is worker-timed; the test bounds its wait by wall-clock time."
)]
#[test]
fn removing_every_image_node_clears_its_cells_and_deletes_the_placements() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(8);
    session.resize_handle(128, 128).assert_value("resize");
    let _ = drain_ready_input(&session, 1);
    session.commit_handle(&wide_scene()).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    let mut output = session.drain_output_handle(u32::MAX).assert_value("first output");
    assert!(!String::from_utf8_lossy(&output).contains("a=d"), "nothing is deleted yet");
    // Let the follow-up place the second panel too.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while uploads(&output) < 2 {
        assert!(std::time::Instant::now() < deadline, "the deferred panel never uploaded");
        output.extend(session.drain_output_handle(u32::MAX).assert_value("follow-up output"));
        std::thread::yield_now();
    }

    let remove = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: handle(10) },
            Mutation::Delete { handle: handle(11) },
            Mutation::Commit { transaction: TransactionId::new(2).assert_value("tx") },
        ],
    )
    .assert_value("batch")
    .encode()
    .assert_value("wire");
    session.commit_handle(&remove).assert_value("remove");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    let shrink =
        String::from_utf8_lossy(&session.drain_output_handle(u32::MAX).assert_value("shrink"))
            .into_owned();
    assert!(shrink.contains("a=d"), "the removed nodes' placements are deleted: {shrink:?}");
    assert!(!shrink.contains("\x1b_Ga=T"), "nothing is placed again: {shrink:?}");
    session.dispose_handle().assert_value("dispose");
}
