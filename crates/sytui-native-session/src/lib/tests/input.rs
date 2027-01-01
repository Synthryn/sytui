use super::{prelude::*, support::*};

#[test]
fn input_and_resize_share_the_bounded_native_event_boundary() {
    let session = NativeSession::with_event_limit(4);

    assert_eq!(session.feed_input_handle(b"\x1b[A").expect("arrow input"), 1);
    assert_eq!(session.feed_input_handle(b"\x1b[<0;2;3M").expect("mouse input"), 1);
    let resize = session.resize_handle(100, 30).expect("resize input");
    assert_eq!(resize.columns, 100);
    assert_eq!(resize.rows, 30);
    assert_eq!(session.pending_input_events_handle().expect("pending input"), 3);

    let encoded = drain_ready_input(&session, 3).bytes;
    let batch = EventBatch::decode(&encoded).expect("protocol event batch");
    assert_eq!(batch.events().len(), 3);
    assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
    assert!(matches!(batch.events()[1], SemanticEvent::Pointer { target: None, .. }));
    assert!(matches!(batch.events()[2], SemanticEvent::Resize { columns: 100, rows: 30, .. }));
    assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
}

#[test]
fn a_resize_during_a_paste_over_the_limit_reports_the_paste_and_then_the_size() {
    let session = NativeSession::with_event_limit(4);
    let chunk = vec![b'a'; 65_536];

    assert_eq!(session.feed_input_handle(b"\x1b[200~").expect("paste start"), 0);
    for _ in 0..65 {
        assert_eq!(session.feed_input_handle(&chunk).expect("paste body"), 0);
    }
    let resize = session.resize_handle(100, 30).expect("resize during the paste");
    assert_eq!(session.feed_input_handle(b"aa\x1b[201~").expect("paste end"), 0);
    assert_eq!(session.feed_input_handle(b"\x1b[A").expect("arrow input"), 1);

    let drain = drain_ready_input(&session, 3);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["error", "resize", "key"]
    );
    assert_eq!(
        drain.events[0].received.as_deref().map(<[String]>::concat).as_deref(),
        Some("paste of 4259840 bytes exceeds the 4194304 byte limit")
    );
    assert_eq!(drain.events[1].sequence, resize.sequence);
}

#[test]
fn a_resize_that_reports_a_dropped_paste_is_refused_whole_by_a_nearly_full_queue() {
    let session = NativeSession::with_event_limit(1);
    let chunk = vec![b'a'; 65_536];
    session.feed_input_handle(b"\x1b[200~").expect("paste start");
    for _ in 0..65 {
        session.feed_input_handle(&chunk).expect("paste body");
    }

    let refused = session.resize_handle(100, 30).expect_err("two events do not fit");

    assert_eq!(refused.message(), crate::messages::QUEUE_FULL_REFUSAL);
    assert_eq!(session.pending_input_events_handle().expect("pending input"), 0);
}

#[test]
fn explicit_deadline_advance_flushes_a_lone_escape_without_fabricating_bytes() {
    let session = NativeSession::with_event_limit(4);

    assert_eq!(session.feed_input_handle(b"\x1b").expect("escape input"), 0);
    let deadline = session.pending_input_deadline_handle().expect("escape deadline");
    assert!(deadline.pending);
    assert_eq!(session.feed_input_handle(b"").expect("empty input"), 0);
    assert_eq!(session.advance_input_handle("0").expect("stale timeout").count, 0);
    assert_eq!(
        session
            .advance_input_handle(&deadline.generation.to_string())
            .expect("escape timeout")
            .count,
        1
    );

    let drain = drain_ready_input(&session, 1);
    let batch = EventBatch::decode(&drain.bytes).expect("escape event batch");
    assert_eq!(batch.events().len(), 1);
    assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
    assert_eq!(drain.events[0].input_offset.as_deref(), Some("0"));
}

#[test]
fn native_input_offsets_survive_split_pointer_feeds_and_mixed_key_focus_feed() {
    let session = NativeSession::with_event_limit(8);

    assert_eq!(session.feed_input_handle(b"\x1b[<0;2").expect("partial SGR"), 0);
    assert_eq!(session.feed_input_handle(b";3M").expect("complete SGR"), 1);
    assert_eq!(session.feed_input_handle(b"\x1b[M").expect("X10 header"), 0);
    assert_eq!(session.feed_input_handle(&[96, 33]).expect("partial X10"), 0);
    assert_eq!(session.feed_input_handle(&[34]).expect("complete X10"), 1);
    let mixed = [b"\x1b[A".as_slice(), b"\x1b[I"].concat();
    assert_eq!(session.feed_input_handle(&mixed).expect("ArrowUp and focus"), 2);

    let drain = drain_ready_input(&session, 4);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["mouse", "mouse", "key", "focus"]
    );
    assert_eq!(
        drain.events.iter().map(|event| event.input_offset.as_deref()).collect::<Vec<_>>(),
        [Some("0"), Some("9"), Some("15"), Some("18")]
    );
    assert_eq!(drain.events[2].key.as_deref(), Some("ArrowUp"));
    assert_eq!(
        drain.events.iter().map(|event| event.route_generation.as_str()).collect::<Vec<_>>(),
        ["0", "0", "0", "0"]
    );
    assert_eq!(
        drain
            .admissions
            .iter()
            .map(|admission| admission.admission_id.as_deref())
            .collect::<Vec<_>>(),
        [Some("1"), Some("2"), Some("3"), Some("3")]
    );
}

#[test]
fn mixed_input_provenance_tracks_native_event_sequences_across_bounded_drains() {
    let session = NativeSession::with_event_limit(8);
    session
        .commit_with_context_handle(
            &root_batch(1),
            crate::NativeCommitContext {
                session_generation: String::from("7"),
                scene_revision: String::from("9"),
                root_epoch: String::from("4"),
                columns: 100,
                rows: 30,
                frame: None,
                unicode_profile: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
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
            },
        )
        .expect("contextual root accepted");
    drain_ready_events(&session, 1);
    let key_admission = session.feed_input_with_admission_handle(b"\x1b[A").expect("key input");
    assert_eq!(key_admission.count, 1);
    assert_eq!(key_admission.admission_id.as_deref(), Some("1"));
    session.resize_handle(100, 30).expect("resize input");
    let text_admission = session.feed_input_with_admission_handle(b"x").expect("text input");
    assert_eq!(text_admission.count, 1);
    assert_eq!(text_admission.admission_id.as_deref(), Some("3"));

    let first = drain_ready_input(&session, 2);
    let first_batch = EventBatch::decode(&first.bytes).expect("first event batch");
    assert_eq!(first_batch.events().len(), 2);
    assert_eq!(first.admissions.len(), 2);
    assert_eq!(
        first.admissions.iter().map(|admission| admission.sequence.clone()).collect::<Vec<_>>(),
        first_batch
            .events()
            .iter()
            .map(|event| event.sequence().get().to_string())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        first
            .admissions
            .iter()
            .map(|admission| admission.admission_id.as_deref())
            .collect::<Vec<_>>(),
        [Some("1"), Some("2")]
    );
    assert!(first.admissions.iter().all(|admission| {
        admission.transaction == "1"
            && admission.scene_revision == "9"
            && admission.root_epoch == "4"
    }));

    wait_for_ready_input_count(&session, 1);
    let second =
        session.drain_input_events_with_provenance_handle(2).expect("second bounded drain");
    let second_batch = EventBatch::decode(&second.bytes).expect("second event batch");
    assert_eq!(second_batch.events(), []);
    assert_eq!(second.admissions.len(), 1);
    assert_eq!(second.events.len(), 1);
    assert_eq!(second.events[0].sequence, second.admissions[0].sequence);
    assert_eq!(second.events[0].kind, "text");
    assert_eq!(second.admissions[0].admission_id.as_deref(), Some("3"));
    assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
}

#[test]
fn native_provenance_drain_preserves_rich_terminal_records() {
    let session = NativeSession::with_event_limit(16);

    assert_eq!(session.feed_input_handle(b"x").expect("text input"), 1);
    assert_eq!(session.feed_input_handle(b"\x1b[200~draft\x1b[201~").expect("paste input"), 1);
    assert_eq!(session.feed_input_handle(b"\x1b[2;2R").expect("reply input"), 1);
    assert_eq!(session.feed_input_handle(b"\x1b[1;17A").expect("control input"), 1);
    assert_eq!(session.feed_input_handle(b"\xff").expect("parser error input"), 1);
    assert_eq!(session.signal_handle("suspend").expect("signal input").count, 1);
    assert_eq!(
        session
            .composition_handle("start", String::from("かな"), 2)
            .expect("composition input")
            .count,
        1
    );
    assert_eq!(session.eof_handle().expect("EOF input").count, 2);

    let drain = drain_ready_input(&session, 9);
    assert_eq!(drain.admissions.len(), 9);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        [
            "text",
            "paste",
            "reply",
            "control",
            "error",
            "signal",
            "composition",
            "composition",
            "eof",
        ]
    );
    assert_eq!(drain.events[0].text.as_deref(), Some("x"));
    assert_eq!(drain.events[1].text.as_deref(), Some("draft"));
    assert_eq!(drain.events[2].reply_kind.as_deref(), Some("csi"));
    assert_eq!(drain.events[2].command.as_deref(), Some("R"));
    assert_eq!(drain.events[3].control_kind.as_deref(), Some("csi"));
    assert_eq!(drain.events[4].error_code.as_deref(), Some("SYTUI_INPUT_MALFORMED_UTF8"));
    assert_eq!(drain.events[4].input_offset, None);
    assert_eq!(drain.events[5].signal.as_deref(), Some("suspend"));
    assert_eq!(drain.events[6].composition.as_deref(), Some("start"));
    assert_eq!(drain.events[7].composition.as_deref(), Some("cancel"));
    assert_eq!(drain.events[8].kind, "eof");
    assert_eq!(
        drain.events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
        ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
    );
}

#[test]
fn native_provenance_drain_preserves_protocol_key_pointer_focus_metadata_and_no_forged_size() {
    let session = NativeSession::with_event_limit(8);
    let bytes = b"\x1b[1;5A\x1b[97:65:99;6:2u\x1b[<0;2;1M\x1b[I\x1b[8;30;100t";
    assert_eq!(session.feed_input_handle(bytes).expect("rich protocol input"), 5);

    let drain = drain_ready_input(&session, 5);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["key", "key", "mouse", "focus", "reply"]
    );
    assert_eq!(drain.events[0].key.as_deref(), Some("ArrowUp"));
    assert_eq!(drain.events[0].modifiers.as_deref(), Some([String::from("ctrl")].as_slice()));
    assert_eq!(drain.events[0].event_type.as_deref(), Some("press"));
    assert_eq!(drain.events[1].key.as_deref(), Some("a"));
    assert_eq!(
        drain.events[1].modifiers.as_deref(),
        Some([String::from("shift"), String::from("ctrl")].as_slice())
    );
    assert_eq!(drain.events[1].event_type.as_deref(), Some("repeat"));
    assert_eq!(drain.events[1].shifted_key.as_deref(), Some("A"));
    assert_eq!(drain.events[1].base_layout_key.as_deref(), Some("c"));
    assert_eq!(drain.events[2].action.as_deref(), Some("press"));
    assert_eq!(drain.events[2].button.as_deref(), Some("primary"));
    assert_eq!(drain.events[2].column, Some(1));
    assert_eq!(drain.events[2].row, Some(0));
    assert_eq!(drain.events[3].focused, Some(true));
    assert_eq!(drain.events[4].columns, None, "a size report nobody asked for is not a resize");
}

#[test]
fn native_signal_boundary_accepts_public_signals_and_rejects_continue() {
    let session = NativeSession::with_event_limit(8);
    for signal in ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] {
        assert_eq!(session.signal_handle(signal).expect("supported signal").count, 1);
    }
    session.signal_handle("continue").unwrap_err();

    let drain = drain_ready_input(&session, 6);
    assert_eq!(
        drain.events.iter().map(|event| event.signal.as_deref()).collect::<Vec<_>>(),
        [
            Some("interrupt"),
            Some("terminate"),
            Some("quit"),
            Some("hangup"),
            Some("suspend"),
            Some("window-change"),
        ]
    );
}

#[test]
fn input_completion_error_is_consumed_once_before_later_records() {
    let session = NativeSession::with_event_limit(4);
    session.enqueue_input_error_for_test(BindingError::invalid_input("input completion failed"));
    session.feed_input_handle(b"x").expect("later input is admitted");
    wait_for_ready_input_count(&session, 2);

    let error = session
        .drain_input_events_with_provenance_handle(2)
        .expect_err("leading input completion error is reported");
    assert_eq!(error.message(), "input completion failed");
    assert_eq!(session.pending_ready_input_events_handle().expect("later input remains"), 1);

    let drain = drain_ready_input(&session, 1);
    assert_eq!(drain.events[0].kind, "text");
    assert_eq!(session.pending_ready_input_events_handle().expect("error consumed once"), 0);
}

#[test]
fn input_the_parser_hands_back_is_fed_on_instead_of_refused() {
    let session = NativeSession::with_event_limit(64);
    // An OSC string with no terminator, long enough for the parser to discard it and return
    // the rest of the read, followed by ordinary typing.
    let mut bytes = b"\x1b]65536;".to_vec();
    bytes.extend(std::iter::repeat_n(b'z', 12_000));
    bytes.extend_from_slice(b"\x1b[200~pasted\x1b[201~");
    let events = session.feed_input_handle(&bytes).expect("the whole read is accepted");
    assert!(events >= 1, "the input after the discarded sequence still arrives");
}

#[test]
fn a_kitty_reply_nobody_asked_for_is_a_reply_record_between_the_typed_text() {
    let session = NativeSession::with_event_limit(16);

    assert_eq!(session.feed_input_handle(b"a\x1b_Gi=48,p=25;OK\x1b\\b").expect("input"), 3);
    let drain = drain_ready_input(&session, 3);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["text", "reply", "text"]
    );
    assert_eq!(drain.events[0].text.as_deref(), Some("a"));
    assert_eq!(drain.events[1].command.as_deref(), Some("Gi=48,p=25"));
    assert_eq!(drain.events[1].text, None);
    assert_eq!(drain.events[2].text.as_deref(), Some("b"));
}

#[test]
fn a_reply_tail_fed_after_the_escape_deadline_is_a_reply_and_not_typed_text() {
    let session = NativeSession::with_event_limit(16);

    assert_eq!(session.feed_input_handle(b"\x1b").expect("reply cut after its ESC"), 0);
    let deadline = session.pending_input_deadline_handle().expect("escape deadline");
    assert_eq!(
        session.advance_input_handle(&deadline.generation.to_string()).expect("timeout").count,
        1
    );
    assert_eq!(session.feed_input_handle(b"_Gi=48,p=25;OK\x1b\\chart").expect("reply tail"), 2);

    let drain = drain_ready_input(&session, 3);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["key", "reply", "text"]
    );
    assert_eq!(drain.events[1].command.as_deref(), Some("Gi=48,p=25"));
    assert_eq!(drain.events[2].text.as_deref(), Some("chart"));
}

#[test]
fn an_oversized_apc_string_in_one_read_types_none_of_its_bytes() {
    let session = NativeSession::with_event_limit(64);
    let mut bytes = b"\x1b_G".to_vec();
    bytes.extend(std::iter::repeat_n(b'z', 6_000));
    bytes.extend_from_slice(b"\x1b\\ok");

    let count = session.feed_input_handle(&bytes).expect("the whole read is accepted");
    let drain = drain_ready_input(&session, count);
    let typed = drain
        .events
        .iter()
        .filter(|event| event.kind != "error")
        .map(|event| (event.kind.as_str(), event.text.as_deref()))
        .collect::<Vec<_>>();
    assert_eq!(typed, [("text", Some("ok"))]);
}

#[test]
fn a_reply_tail_fed_in_two_reads_after_the_escape_deadline_types_none_of_its_bytes() {
    let session = NativeSession::with_event_limit(16);

    assert_eq!(session.feed_input_handle(b"\x1b").expect("reply cut after its ESC"), 0);
    let deadline = session.pending_input_deadline_handle().expect("escape deadline");
    assert_eq!(
        session.advance_input_handle(&deadline.generation.to_string()).expect("timeout").count,
        1
    );
    assert_eq!(session.feed_input_handle(b"_Gi=48,p=25;OK").expect("unterminated tail"), 0);
    assert_eq!(session.feed_input_handle(b"\x1b\\chart").expect("terminator"), 2);

    let drain = drain_ready_input(&session, 3);
    assert_eq!(
        drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
        ["key", "reply", "text"]
    );
    assert_eq!(drain.events[1].command.as_deref(), Some("Gi=48,p=25"));
    assert_eq!(drain.events[2].text.as_deref(), Some("chart"));
}

#[test]
fn an_introducer_typed_after_the_escape_gate_closed_is_text_at_once() {
    let session = NativeSession::with_event_limit(16);

    assert_eq!(session.feed_input_handle(b"\x1b").expect("Escape key"), 0);
    let deadline = session.pending_input_deadline_handle().expect("escape deadline");
    assert_eq!(
        session.advance_input_handle(&deadline.generation.to_string()).expect("timeout").count,
        1
    );
    // The host arms this deadline on its own clock; it closes the gate without a record.
    let gate = session.pending_input_deadline_handle().expect("gate deadline");
    assert!(gate.pending);
    assert_eq!(gate.timeout_ms, 20);
    assert_eq!(session.advance_input_handle(&gate.generation.to_string()).expect("gate").count, 0);
    assert!(!session.pending_input_deadline_handle().expect("no deadline").pending);

    assert_eq!(session.feed_input_handle(b"_").expect("typed underscore"), 1);
    assert_eq!(session.feed_input_handle(b"ab").expect("typed after it"), 1);
    let drain = drain_ready_input(&session, 3);
    assert_eq!(
        drain.events.iter().map(|event| event.text.as_deref()).collect::<Vec<_>>(),
        [None, Some("_"), Some("ab")]
    );
}

#[test]
fn colour_answers_are_reply_records_for_the_host_and_type_nothing() {
    let session = NativeSession::with_event_limit(16);
    let bytes = b"\x1b]10;rgb:ffff/ffff/ffff\x07\x1b]11;rgb:0000/0000/0000\x1b\\\
        \x1b]4;1;rgb:cc/00/00;2;rgb:00/cc/00\x07";

    assert_eq!(session.feed_input_handle(bytes).expect("input"), 3);
    let drain = drain_ready_input(&session, 3);
    let answers = drain
        .events
        .iter()
        .map(|event| (event.kind.as_str(), event.command.as_deref(), event.payload.as_deref()))
        .collect::<Vec<_>>();
    assert_eq!(
        answers,
        [
            ("reply", Some("10"), Some("rgb:ffff/ffff/ffff")),
            ("reply", Some("11"), Some("rgb:0000/0000/0000")),
            ("reply", Some("4"), Some("1;rgb:cc/00/00;2;rgb:00/cc/00")),
        ]
    );
}
