#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod protocol_common;
use protocol_common::*;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self};

#[test]
fn executable_protocol_emits_ready_handshake_and_request_ids() -> TestResult {
    let (mut helper, handshake) = Helper::spawn()?;
    let create = helper.request("create-1", "create", json!({}))?;
    let status = helper.request("status-1", "status", json!({}))?;
    assert_eq!(handshake["kind"], "ready");
    assert_eq!(create["requestId"], "create-1");
    assert_eq!(status["requestId"], "status-1");
    Ok(())
}

#[test]
fn process_rejects_non_current_helper_protocol_revisions() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);

    assert_eq!(
        helper.request("revision-exact-string", "status", json!({ "protocolRevision": "0.3" }),)?["ok"],
        true
    );

    for (index, revision) in [
        ("old-string", json!("0.2")),
        ("old-object", json!({ "major": 0, "minor": 2 })),
        ("new-string", json!("0.4")),
        ("new-object", json!({ "major": 0, "minor": 4 })),
    ] {
        let response = helper.request(
            &format!("revision-{index}"),
            "status",
            json!({ "protocolRevision": revision }),
        )?;
        assert_eq!(response["ok"], false, "{index}");
        assert_eq!(response["error"]["message"], "request protocol revision is incompatible");
    }
    assert_eq!(helper.request("still-active", "status", json!({}))?["ok"], true);
    Ok(())
}

#[test]
fn stale_and_cross_target_operations_fail_closed() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    let foreign = helper.request(
        "foreign",
        "release.target",
        json!({
            "kind": "target",
            "sessionId": "2",
            "sessionGeneration": "2",
            "target": { "node": "1", "generation": "1", "nativeNode": "1" },
        }),
    )?;
    let mask = helper.request(
        "mask",
        "mask.set",
        json!({ "sessionId": "1", "sessionGeneration": "1" }),
    )?;
    assert_eq!(foreign["ok"], false);
    assert_eq!(mask["ok"], false);
    Ok(())
}

#[test]
fn stateful_requests_require_an_existing_exact_scope_without_lazy_creation() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    let status = Value::Object(helper.envelope("scope-reuse", "status"));
    assert_eq!(helper.send(&status)?["ok"], false);

    let created = helper.request("scope-reuse", "create", json!({}))?;
    assert_eq!(created["result"]["sessionGeneration"], "1");
    let dispose_without_scope = Value::Object(helper.envelope("unscoped-dispose", "dispose"));
    assert_eq!(helper.send(&dispose_without_scope)?["ok"], false);
    assert_eq!(helper.request("still-active", "status", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "stale-reuse",
            "dispose",
            json!({ "sessionId": "2", "sessionGeneration": "2" }),
        )?["ok"],
        false
    );
    assert_eq!(helper.request("stale-reuse", "status", json!({}))?["ok"], true);
    assert_eq!(helper.request("dispose", "dispose", json!({}))?["ok"], true);
    helper.scope = None;
    let recreated = helper.request("recreate", "create", json!({}))?;
    assert_eq!(recreated["result"]["sessionGeneration"], "2");
    Ok(())
}

#[test]
fn envelope_aliases_and_payload_envelopes_are_rejected() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    let mut aliases = helper.envelope("aliases", "create");
    aliases.insert("build_digest".to_owned(), Value::String(helper.digest.clone()));
    let aliases = helper.send(&Value::Object(aliases))?;
    let mut payload = helper.envelope("payload", "create");
    payload.insert("payload".to_owned(), json!({ "buildDigest": helper.digest }));
    let payload = helper.send(&Value::Object(payload))?;
    assert_eq!(aliases["ok"], false);
    assert_eq!(payload["ok"], false);
    Ok(())
}

#[test]
fn semantic_alias_groups_are_rejected_after_payload_flattening() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    let duplicate_bytes = helper.request(
        "duplicate-bytes",
        "commit.submit",
        json!({ "payload": { "bytes": [], "mutation": [] } }),
    )?;
    let duplicate_maximum = helper.request(
        "duplicate-maximum",
        "evidence.events",
        json!({ "maximum": 1, "max": 1 }),
    )?;
    let duplicate_target = helper.request(
        "duplicate-target",
        "release.target",
        json!({
            "target": { "node": "1", "generation": "1", "nativeNode": "1" },
            "placement": { "node": "1", "generation": "1", "nativeNode": "1" },
        }),
    )?;
    let duplicate_nested = helper.request(
        "duplicate-nested",
        "commit.submit",
        json!({
            "bytes": [],
            "context": {
                "sessionGeneration": "1",
                "session_generation": "1",
                "columns": 1,
                "rows": 1,
            },
        }),
    )?;
    let duplicate_binding = helper.request(
        "duplicate-binding",
        "commit.submit",
        json!({
            "bytes": [],
            "context": {
                "sessionGeneration": "1",
                "columns": 1,
                "rows": 1,
                "targetBindings": [{
                    "publicNode": "1",
                    "public_node": "1",
                    "nativeNode": "1",
                    "generation": "1",
                }],
            },
        }),
    )?;
    let duplicate_target_session = helper.request(
        "duplicate-target-session",
        "release.target",
        json!({
            "target": {
                "session": "1",
                "sessionId": "1",
                "node": "1",
                "generation": "1",
                "nativeNode": "1",
            },
        }),
    )?;
    for response in [
        duplicate_bytes,
        duplicate_maximum,
        duplicate_target,
        duplicate_nested,
        duplicate_binding,
        duplicate_target_session,
    ] {
        assert_eq!(response["ok"], false);
    }
    assert_eq!(helper.request("still-active", "status", json!({}))?["ok"], true);
    Ok(())
}

#[test]
fn conflicting_actions_cannot_route_destructive_operations() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "commit",
            "commit.submit",
            json!({
                "bytes": interactive_batch()?,
                "context": {
                    "sessionGeneration": "1",
                    "sceneRevision": "1",
                    "rootEpoch": "1",
                    "columns": 80,
                    "rows": 24,
                },
            }),
        )?["ok"],
        true
    );
    let mut before = None;
    for attempt in 0..256 {
        let status = helper.request(&format!("before-{attempt}"), "status", json!({}))?;
        if status["result"]["pendingEvents"].as_u64().is_some_and(|count| count > 0)
            && status["result"]["pendingOutputBytes"].as_u64().is_some_and(|count| count > 0)
        {
            before = Some(status["result"].clone());
            break;
        }
        std::thread::yield_now();
    }
    let before = before.ok_or_else(|| io::Error::other("commit did not become ready"))?;
    let conflicts = [
        ("output.drain", json!({ "action": "peek", "maximum": 1 })),
        ("input.drain", json!({ "action": "feed", "maximum": 1 })),
        ("evidence.events", json!({ "action": "frame", "maximum": 1 })),
        ("mask.set", json!({ "action": "list", "masks": [] })),
        ("lifecycle.dispose", json!({ "action": "create" })),
        ("release.target", json!({ "kind": "session" })),
    ];
    for (index, (operation, payload)) in conflicts.into_iter().enumerate() {
        let response = helper.request(&format!("conflict-{index}"), operation, payload)?;
        assert_eq!(response["ok"], false, "{operation}");
    }
    let after = helper.request("after", "status", json!({}))?["result"].clone();
    assert_eq!(after["disposed"], false);
    assert_eq!(after["pendingEvents"], before["pendingEvents"]);
    assert_eq!(after["pendingInputEvents"], before["pendingInputEvents"]);
    assert_eq!(after["pendingOutputBytes"], before["pendingOutputBytes"]);
    Ok(())
}

#[test]
fn handshake_attests_source_compiler_and_open_executable() -> TestResult {
    let (_helper, handshake) = Helper::spawn()?;
    for digest in [
        &handshake["buildDigest"],
        &handshake["build"]["sourceDigest"],
        &handshake["build"]["compilerDigest"],
        &handshake["artifact"]["digest"],
    ] {
        let digest = digest.as_str().ok_or_else(|| io::Error::other("missing digest"))?;
        assert_eq!(digest.len(), 64);
        assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }
    assert!(handshake["artifact"]["bytes"].as_u64().is_some_and(|bytes| bytes > 0));
    let executable = std::fs::read(env!("CARGO_BIN_EXE_sytui-native-test"))?;
    let mut digest = Sha256::new();
    digest.update(&executable);
    assert_eq!(handshake["artifact"]["digest"], hex(&digest.finalize()));
    Ok(())
}

/// The worker phase durations add up to the total, and the dominant one is the largest.
fn assert_worker_phases(receipt: &Value) -> TestResult {
    let phases = &receipt["workerPhases"];
    let phase_names = [
        "applyMicros",
        "styleMicros",
        "layoutMicros",
        "compositionMicros",
        "damageMicros",
        "outputMicros",
        "receiptMicros",
        "schedulingMicros",
    ];
    let durations = phase_names
        .iter()
        .map(|name| phases[*name].as_u64().ok_or_else(|| io::Error::other("worker phase duration")))
        .collect::<Result<Vec<_>, _>>()?;
    assert_eq!(phases["totalMicros"].as_u64(), Some(durations.iter().sum()));
    assert!(phases["dominantSubphase"].as_str().is_some());
    assert_eq!(phases["dominantMicros"].as_u64(), durations.iter().copied().max());
    Ok(())
}

/// Two one-receipt pages share a stream hash and chain through their cursors.
fn assert_receipt_pages(helper: &mut Helper) -> TestResult {
    let first_page = helper.request(
        "receipt-page-0",
        "evidence.receipt",
        json!({ "maximum": 1, "cursor": "0" }),
    )?;
    let second_page = helper.request(
        "receipt-page-1",
        "evidence.receipt",
        json!({ "maximum": 1, "cursor": "1" }),
    )?;
    assert_eq!(first_page["result"]["page"]["count"], 1);
    assert_eq!(first_page["result"]["page"]["hasMore"], true);
    assert_eq!(first_page["result"]["page"]["nextCursor"], "1");
    assert_eq!(second_page["result"]["page"]["count"], 1);
    assert_eq!(second_page["result"]["page"]["hasMore"], false);
    assert_eq!(
        first_page["result"]["page"]["streamHash"],
        second_page["result"]["page"]["streamHash"]
    );
    Ok(())
}

#[test]
fn readiness_receipt_attests_polling_publication_and_drain_counts() -> TestResult {
    let (mut helper, handshake) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(helper.request("probe-start", "evidence.receipt", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "commit",
            "commit.submit",
            json!({
                "bytes": interactive_batch()?,
                "context": {
                    "sessionGeneration": "1",
                    "sceneRevision": "1",
                    "rootEpoch": "1",
                    "columns": 80,
                    "rows": 24,
                },
            }),
        )?["ok"],
        true
    );

    let mut receipt = Value::Null;
    for attempt in 0..256 {
        receipt = helper.request(&format!("receipt-{attempt}"), "evidence.receipt", json!({}))?;
        let ready = receipt["result"]["receipts"]
            .as_array()
            .and_then(|receipts| receipts.first())
            .and_then(|value| value["workerReadyPublicationMicros"].as_u64());
        if ready.is_some() {
            break;
        }
        std::thread::yield_now();
    }
    assert_eq!(receipt["ok"], true);
    assert_eq!(receipt["result"]["schema"], "sytui.native-test-readiness:0.4");
    assert_eq!(receipt["result"]["artifactHash"], handshake["artifact"]["digest"]);
    let before = receipt["result"]["receipts"][0].clone();
    assert!(before["readinessReadCount"].as_u64().is_some_and(|count| count > 0));
    assert!(before["firstReadyEdgeMicros"].as_u64().is_some());
    assert!(before["workerReadyPublicationMicros"].as_u64().is_some());
    assert_eq!(before["workerReadyPublicationCount"], 1);
    let worker_micros = before["workerReadyPublicationMicros"].as_u64().expect("worker latency");
    let observation_micros = before["firstReadyEdgeMicros"].as_u64().expect("observation latency");
    assert!(worker_micros <= observation_micros);
    assert_worker_phases(&before)?;

    let events = helper.request("events", "evidence.events", json!({ "maximum": 1 }))?;
    assert_eq!(events["ok"], true);
    let after = helper.request("receipt-after", "evidence.receipt", json!({}))?;
    let after = &after["result"]["receipts"][0];
    assert_eq!(after["drainBatchCount"], 1);
    assert_eq!(after["drainEventCount"], 1);
    assert_eq!(after["drainDecodeCount"], 1);

    let second = helper.request(
        "commit-2",
        "commit.submit",
        json!({
            "bytes": commit_batch(2)?,
            "context": {
                "sessionGeneration": "1",
                "sceneRevision": "2",
                "rootEpoch": "1",
                "columns": 80,
                "rows": 24,
            },
        }),
    )?;
    assert_eq!(second["ok"], true);
    for attempt in 0..256 {
        let receipt =
            helper.request(&format!("page-ready-{attempt}"), "evidence.receipt", json!({}))?;
        let all_ready = receipt["result"]["receipts"].as_array().is_some_and(|receipts| {
            receipts.len() == 2
                && receipts.iter().all(|value| {
                    value["firstReadyEdgeCount"] == 1 && value["workerReadyPublicationCount"] == 1
                })
        });
        if receipt["result"]["page"]["total"] == 2 && all_ready {
            break;
        }
        std::thread::yield_now();
    }
    assert_receipt_pages(&mut helper)?;
    Ok(())
}

fn hex(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(TABLE[usize::from(byte >> 4)]));
        output.push(char::from(TABLE[usize::from(byte & 0x0f)]));
    }
    output
}
