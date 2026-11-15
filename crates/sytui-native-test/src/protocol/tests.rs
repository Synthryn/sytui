use super::*;
use sytui_native_session::{
    NativeAnsiSpan, NativeFrameCell, NativeGeometryHitRegion, NativeGeometryPlacement,
    NativeGeometryScroll, NativeGeometrySize, NativeGeometryTarget,
    NativeGeometryVisibleChildAnchor, NativeGeometryWitness,
};
use sytui_protocol::{
    BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
    PropertyValue, SessionId, TransactionId,
};

fn request(id: &str, op: &str, digest: &str) -> Vec<u8> {
    format!(
        "{{\"requestId\":\"{id}\",\"op\":\"{op}\",\"protocol\":\"{HELPER_PROTOCOL_NAME}\",\"protocolRevision\":{{\"major\":{HELPER_PROTOCOL_MAJOR},\"minor\":{HELPER_PROTOCOL_MINOR}}},\"buildDigest\":\"{digest}\"}}",
    )
    .into_bytes()
}

fn pending_server() -> Server {
    pending_server_with_batch(
        &MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }],
        )
        .expect("batch")
        .encode()
        .expect("encoded batch"),
    )
}

fn pending_server_with_batch(batch: &[u8]) -> Server {
    let identity = BuildIdentity::load().expect("test executable identity");
    let mut server = Server::new(identity);
    server.session_generation = 1;
    server.session = Some(NativeSession::new_headless_handle());
    server.session_ref().expect("session").commit_handle(batch).expect("commit");
    for _ in 0..100_000 {
        if server
            .session_ref()
            .expect("session")
            .pending_ready_events_handle()
            .expect("ready count")
            > 0
        {
            return server;
        }
        std::thread::yield_now();
    }
    panic!("commit did not complete")
}

fn empty_session_server() -> Server {
    let identity = BuildIdentity::load().expect("test executable identity");
    let mut server = Server::new(identity);
    server.session = Some(NativeSession::new_headless_handle());
    server
}

fn interactive_server() -> Server {
    let session = SessionId::new(1).expect("session");
    let generation = NodeGeneration::new(1).expect("generation");
    let handle = |node| HostHandle::new(session, NodeId::new(node).expect("node"), generation);
    pending_server_with_batch(
        &MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::SetStyle {
                    handle: handle(1),
                    name: BoundedText::try_from_str("width", MAX_TEXT_BYTES).expect("width"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", MAX_TEXT_BYTES).expect("width value"),
                    ),
                },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("ready", MAX_TEXT_BYTES).expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch")
        .encode()
        .expect("encoded batch"),
    )
}

#[test]
fn startup_advertises_bounded_revision_and_digest() {
    let identity = BuildIdentity::load().expect("test executable identity");
    let value = startup(&identity);
    assert_eq!(value["kind"], "ready");
    assert_eq!(value["protocol"], HELPER_PROTOCOL_NAME);
    assert_eq!(value["buildDigest"].as_str().map(str::len), Some(64));
}

#[test]
fn readiness_probe_preflights_bounded_receipt_residency() {
    let server = empty_session_server();
    let mut probe = ReadinessProbe::default();
    assert!(probe.preflight_admit().is_ok());
    probe.enable(server.session_ref().expect("session")).expect("enable readiness probe");
    for index in 0..MAX_READINESS_RECEIPTS {
        probe.preflight_admit().expect("bounded receipt admission");
        probe.admit(&index.to_string(), 0, 0);
    }
    assert!(probe.preflight_admit().is_err());
    assert_eq!(probe.receipts.len(), MAX_READINESS_RECEIPTS);
    assert!(probe.resident_bytes <= MAX_READINESS_RESIDENT_BYTES);
}

#[test]
fn readiness_ack_rejects_a_range_above_the_bounded_page() {
    let server = empty_session_server();
    let mut probe = ReadinessProbe::default();
    probe.enable(server.session_ref().expect("session")).expect("enable readiness probe");
    for index in 0..=MAX_DRAIN {
        probe.admit(&index.to_string(), 0, 0);
    }
    let cursor = MAX_DRAIN as usize + 1;
    let identity = ReadinessAckIdentity {
        cursor,
        page_hash: readiness_prefix_hash(&probe, cursor).expect("page hash"),
        stream_hash: readiness_receipt_hash(
            &probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>(),
        )
        .expect("stream hash"),
    };
    assert!(validate_readiness_ack(&probe, &identity).is_err());
}

#[test]
fn malformed_and_duplicate_requests_fail_closed() {
    let identity = BuildIdentity::load().expect("test executable identity");
    let digest = identity.build_digest.clone();
    let mut server = Server::new(identity);
    let malformed = handle_line(&mut server, br"{");
    assert_eq!(malformed["ok"], false);
    let first = handle_line(&mut server, &request("1", "create", &digest));
    assert_eq!(first["ok"], true);
    let duplicate = handle_line(&mut server, &request("1", "create", &digest));
    assert_eq!(duplicate["ok"], false);
    assert_eq!(duplicate["error"]["code"], "SYTUI_NATIVE_TEST_INVALID_INPUT");
}

#[test]
fn base64_round_trips_without_unbounded_decode() {
    let values = [b"".as_slice(), b"a", b"ab", b"abc", b"native test\0"];
    for value in values {
        assert_eq!(decode_base64(&encode_base64(value)).expect("bounded base64"), value);
    }
    assert!(decode_base64("AB==").is_err());
    assert!(decode_base64("AAB=").is_err());
    assert!(decode_base64("AA=A").is_err());
}

#[test]
fn capture_resident_budget_is_cumulative_and_atomic() {
    let value = Value::String("x".repeat(1_024));
    let charge = value_resident_bytes(&value).expect("resident charge");
    let mut capture = CapturedState::default();
    while capture.ensure_capacity(charge).is_ok() {
        capture.reserve(charge).expect("charge fits");
        capture.commits.push(value.clone());
    }
    let before = capture.resident_bytes;
    let count = capture.commits.len();
    assert!(capture.reserve(charge).is_err());
    assert_eq!(capture.resident_bytes, before);
    assert_eq!(capture.commits.len(), count);
    assert!(capture.resident_bytes <= MAX_CAPTURE_BYTES);
}

#[test]
fn serialization_stops_at_the_configured_limit() {
    let value = "x".repeat(1_024);
    assert!(serialize_json_capped(&value, 1_000, "test JSON").is_err());
    assert_eq!(
        serialize_json_capped(&value, 1_026, "test JSON").expect("quoted JSON").len(),
        1_026
    );
}

#[test]
fn response_preflight_counts_escaped_request_id_bytes() {
    let plain_id = "a".repeat(MAX_REQUEST_ID_BYTES);
    let escaped_id = "\\".repeat(MAX_REQUEST_ID_BYTES);
    let empty = Value::String(String::new());
    let plain_overhead = serialized_len_capped(
        &SuccessResponse { request_id: &plain_id, ok: true, result: &empty },
        MAX_RESPONSE_BYTES,
        "response",
    )
    .expect("plain response overhead");
    let payload = Value::String("x".repeat(MAX_RESPONSE_BYTES - plain_overhead));

    preflight_response(&plain_id, &payload).expect("plain ID fits exactly");
    assert!(preflight_response(&escaped_id, &payload).is_err());
}

#[test]
fn event_budget_rejection_does_not_consume_the_native_queue() {
    let mut server = pending_server();
    server.captured.resident_bytes = MAX_CAPTURE_BYTES;
    assert!(drain_events_into_capture(&mut server, 1, "events").is_err());
    assert_eq!(
        server.session_ref().expect("session").pending_ready_events_handle().expect("ready count"),
        1
    );
}

#[test]
fn input_budget_rejection_does_not_consume_the_native_queue() {
    let mut server = pending_server();
    server.session_ref().expect("session").drain_events_handle(1).expect("event drain");
    server.session_ref().expect("session").feed_input_handle(b"a").expect("input");
    for _ in 0..100_000 {
        if server
            .session_ref()
            .expect("session")
            .pending_ready_input_events_handle()
            .expect("ready input")
            > 0
        {
            break;
        }
        std::thread::yield_now();
    }
    server.captured.resident_bytes = MAX_CAPTURE_BYTES;
    assert!(drain_input_into_capture(&mut server, 1, "input").is_err());
    assert_eq!(
        server
            .session_ref()
            .expect("session")
            .pending_ready_input_events_handle()
            .expect("ready input"),
        1
    );
}

#[test]
fn output_budget_rejection_does_not_consume_the_native_queue() {
    let mut server = interactive_server();
    let pending =
        server.session_ref().expect("session").pending_output_handle().expect("pending output");
    assert!(pending > 0);
    server.captured.resident_bytes = MAX_CAPTURE_BYTES;
    let request = Request {
        id: String::from("output"),
        op: String::from("output.drain"),
        value: Map::from_iter([
            (String::from("sessionId"), Value::String(String::from("1"))),
            (String::from("sessionGeneration"), Value::String(String::from("1"))),
            (String::from("maximum"), Value::from(MAX_DRAIN)),
        ]),
    };
    assert!(output(&mut server, &request).is_err());
    assert_eq!(
        server.session_ref().expect("session").pending_output_handle().expect("pending output"),
        pending
    );
}

#[test]
fn combined_capture_preflight_preserves_all_state_at_the_budget_edge() {
    let mut server = interactive_server();
    let pending_events = server
        .session_ref()
        .expect("session")
        .pending_ready_events_handle()
        .expect("pending events");
    let pending_output =
        server.session_ref().expect("session").pending_output_handle().expect("pending output");
    assert!(pending_events > 0);
    assert!(pending_output > 0);
    server.captured.resident_bytes = MAX_CAPTURE_BYTES;
    server.captured.commits.push(json!({ "sentinel": true }));
    server.retained_targets.insert(TargetKey {
        node: String::from("sentinel"),
        generation: String::from("1"),
        native_node: String::from("1"),
    });
    let retained = server.retained_targets.clone();
    let captured_commits = server.captured.commits.clone();
    let captured_events = server.captured.input_events.clone();
    let captured_admissions = server.captured.input_admissions.clone();
    let captured_output = server.captured.output.clone();
    let captured_bytes = server.captured.resident_bytes;

    assert!(flush(&mut server, "capture").is_err());
    assert_eq!(
        server
            .session_ref()
            .expect("session")
            .pending_ready_events_handle()
            .expect("pending events"),
        pending_events
    );
    assert_eq!(
        server.session_ref().expect("session").pending_output_handle().expect("pending output"),
        pending_output
    );
    assert_eq!(server.captured.commits, captured_commits);
    assert_eq!(server.captured.input_events, captured_events);
    assert_eq!(server.captured.input_admissions, captured_admissions);
    assert_eq!(server.captured.output, captured_output);
    assert_eq!(server.captured.resident_bytes, captured_bytes);
    assert_eq!(server.retained_targets, retained);
}

fn applied_identity(geometry_hash: &str) -> NativeAppliedCommit {
    NativeAppliedCommit {
        transaction: String::from("1"),
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 1,
        rows: 1,
        frame: String::from("frame"),
        geometry: sytui_native_session::NativeInteractionGeometry {
            geometry_hash: geometry_hash.to_owned(),
            witness: NativeGeometryWitness {
                transaction: String::from("1"),
                session_generation: String::from("1"),
                scene_revision: String::from("1"),
                root_epoch: String::from("1"),
                columns: 1,
                rows: 1,
            },
            active_conditions: Vec::new(),
            placements: Vec::new(),
            hit_regions: Vec::new(),
            packed: None,
        },
        native_frame: NativeFrameSnapshot {
            frame_hash: String::from("native-frame"),
            unicode_profile: String::from("profile"),
            columns: 1,
            rows: 1,
            spans: Vec::new(),
            cells: vec![NativeFrameCell {
                kind: String::from("empty"),
                span_id: None,
                head_offset: None,
                style_id: String::from("default"),
                selectable: false,
                selected: false,
                renderer_selected: false,
            }],
            cursor: None,
        },
        ansi_spans: Vec::new(),
        motion_wake_delay_micros: None,
    }
}

fn witness_target(node: &str) -> NativeGeometryTarget {
    NativeGeometryTarget {
        node: node.to_owned(),
        generation: String::from("1"),
        native_node: node.to_owned(),
    }
}

fn witness_placement() -> NativeGeometryPlacement {
    let rect = NativeGeometryRect { column: 0, row: 0, width: 1, height: 1 };
    NativeGeometryPlacement {
        node: String::from("1"),
        generation: String::from("1"),
        owner: None,
        native_node: String::from("1"),
        native_owner: None,
        rect: rect.clone(),
        content_rect: rect,
        clipped_rect: None,
        scroll_extent: NativeGeometrySize { width: 1, height: 1 },
        scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
        visible: true,
        is_overlay: false,
        z_index: 0,
        source_order: 0,
        backdrop: false,
        modal_scope: None,
        visible_child_anchor: None,
    }
}

fn witness_visible_child_anchor() -> NativeGeometryVisibleChildAnchor {
    NativeGeometryVisibleChildAnchor {
        child: NativeGeometryTarget {
            node: String::from("42"),
            generation: String::from("5"),
            native_node: String::from("9"),
        },
        intra_child_row: 3,
        viewport_row: 7,
    }
}

fn applied_identity_with_anchor(
    anchor: Option<NativeGeometryVisibleChildAnchor>,
) -> NativeAppliedCommit {
    let mut value = applied_identity("same");
    let mut placement = witness_placement();
    placement.visible_child_anchor = anchor;
    value.geometry.placements.push(placement);
    value
}

fn assert_anchor_change_changes_applied_witness(
    before: Option<NativeGeometryVisibleChildAnchor>,
    after: Option<NativeGeometryVisibleChildAnchor>,
) {
    let before = NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity_with_anchor(before)),
        style_diagnostics: None,
    };
    let after = NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity_with_anchor(after)),
        style_diagnostics: None,
    };
    assert!(!event_witnesses_match(&[after], &event_witnesses(&[before])));
}

#[test]
fn native_geometry_json_preserves_visible_child_anchor_identity_and_offsets() {
    let mut placement = witness_placement();
    placement.visible_child_anchor = Some(NativeGeometryVisibleChildAnchor {
        child: NativeGeometryTarget {
            node: String::from("42"),
            generation: String::from("5"),
            native_node: String::from("9"),
        },
        intra_child_row: 3,
        viewport_row: 7,
    });

    let value = placement_json(&placement);
    assert_eq!(
        value["visibleChildAnchor"],
        json!({
            "child": { "node": "42", "generation": "5", "nativeNode": "9" },
            "intraChildRow": 3,
            "viewportRow": 7,
        })
    );
    placement.visible_child_anchor = None;
    assert_eq!(placement_json(&placement)["visibleChildAnchor"], Value::Null);
}

fn witness_hit_region() -> NativeGeometryHitRegion {
    let target = witness_target("1");
    NativeGeometryHitRegion {
        target: target.clone(),
        owner: target,
        rect: NativeGeometryRect { column: 0, row: 0, width: 1, height: 1 },
        clip_rect: None,
        owner_span: None,
        scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
        visible: true,
        paint_order: 0,
        backdrop: false,
        modal_scope: None,
        pointer_events: String::from("auto"),
        disabled: false,
        rounded_mask: None,
    }
}

#[test]
fn event_compare_rejects_same_headers_with_different_applied_identity() {
    let left = NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity("left")),
        style_diagnostics: None,
    };
    let right = NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity("right")),
        style_diagnostics: None,
    };
    let expected = event_witnesses(&[left]);
    assert!(!event_witnesses_match(&[right], &expected));
}

#[test]
fn applied_fingerprint_rejects_equal_hashes_with_changed_bound_observables() {
    let baseline = applied_identity("same");
    for variant in [
        {
            let mut value = baseline.clone();
            value.geometry.placements.push(witness_placement());
            value
        },
        {
            let mut value = baseline.clone();
            value.geometry.hit_regions.push(witness_hit_region());
            value
        },
        {
            let mut value = baseline.clone();
            value.ansi_spans.push(NativeAnsiSpan { row: 0, column: 0, width: 1, start: 0, end: 1 });
            value
        },
    ] {
        let expected = event_witnesses(&[NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 1,
            applied: Some(baseline.clone()),
            style_diagnostics: None,
        }]);
        let actual = [NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 1,
            applied: Some(variant),
            style_diagnostics: None,
        }];
        assert!(!event_witnesses_match(&actual, &expected));
    }
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_presence() {
    assert_anchor_change_changes_applied_witness(None, Some(witness_visible_child_anchor()));
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_node() {
    let before = witness_visible_child_anchor();
    let mut after = before.clone();
    after.child.node = String::from("43");
    assert_anchor_change_changes_applied_witness(Some(before), Some(after));
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_generation() {
    let before = witness_visible_child_anchor();
    let mut after = before.clone();
    after.child.generation = String::from("6");
    assert_anchor_change_changes_applied_witness(Some(before), Some(after));
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_native_node() {
    let before = witness_visible_child_anchor();
    let mut after = before.clone();
    after.child.native_node = String::from("10");
    assert_anchor_change_changes_applied_witness(Some(before), Some(after));
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_intra_child_row() {
    let before = witness_visible_child_anchor();
    let mut after = before.clone();
    after.intra_child_row = 4;
    assert_anchor_change_changes_applied_witness(Some(before), Some(after));
}

#[test]
fn applied_fingerprint_includes_visible_child_anchor_viewport_row() {
    let before = witness_visible_child_anchor();
    let mut after = before.clone();
    after.viewport_row = 8;
    assert_anchor_change_changes_applied_witness(Some(before), Some(after));
}

#[test]
fn applied_fingerprint_is_deterministic_for_unchanged_visible_child_anchor() {
    let value = witness_visible_child_anchor();
    let expected = event_witnesses(&[NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity_with_anchor(Some(value.clone()))),
        style_diagnostics: None,
    }]);
    let actual = [NativeEvent {
        kind: String::from("commit"),
        transaction: String::from("1"),
        node_count: 1,
        applied: Some(applied_identity_with_anchor(Some(value))),
        style_diagnostics: None,
    }];
    assert!(event_witnesses_match(&actual, &expected));
}

#[cfg(target_os = "macos")]
#[test]
fn atomic_path_replacement_identity_is_rejected() {
    let source = std::env::current_exe().expect("test executable path");
    let replacement = std::env::temp_dir()
        .join(format!("sytui-native-test-{}-atomic-replacement", std::process::id()));
    std::fs::copy(source, &replacement).expect("byte-identical replacement");
    let replacement_file = File::open(&replacement).expect("replacement handle");
    let rejected = validate_macos_loaded_executable(&replacement_file).is_err();
    std::fs::remove_file(replacement).expect("replacement cleanup");
    assert!(rejected);
}
