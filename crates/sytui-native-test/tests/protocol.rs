use std::error::Error;
use std::io::{self, BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

type TestResult<T = ()> = Result<T, Box<dyn Error>>;

struct Helper {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: BufReader<std::process::ChildStdout>,
    digest: String,
    scope: Option<(String, String)>,
}

impl Helper {
    fn spawn() -> TestResult<(Self, Value)> {
        let mut child = Command::new(env!("CARGO_BIN_EXE_sytui-native-test"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::other("missing helper stdin"))?;
        let stdout =
            child.stdout.take().ok_or_else(|| io::Error::other("missing helper stdout"))?;
        let mut stdout = BufReader::new(stdout);
        let mut handshake_line = String::new();
        stdout.read_line(&mut handshake_line)?;
        let handshake: Value = serde_json::from_str(&handshake_line)?;
        let digest = handshake["buildDigest"]
            .as_str()
            .ok_or_else(|| io::Error::other("missing build digest"))?
            .to_owned();
        Ok((Self { child, stdin, stdout, digest, scope: None }, handshake))
    }

    fn envelope(&self, request_id: &str, op: &str) -> Map<String, Value> {
        Map::from_iter([
            ("requestId".to_owned(), Value::String(request_id.to_owned())),
            ("op".to_owned(), Value::String(op.to_owned())),
            ("protocol".to_owned(), Value::String("sytui-native-test".to_owned())),
            ("protocolRevision".to_owned(), json!({ "major": 0, "minor": 3 })),
            ("buildDigest".to_owned(), Value::String(self.digest.clone())),
        ])
    }

    fn send(&mut self, request: &Value) -> TestResult<Value> {
        serde_json::to_writer(&mut self.stdin, request)?;
        self.stdin.write_all(b"\n")?;
        self.stdin.flush()?;
        let mut line = String::new();
        self.stdout.read_line(&mut line)?;
        Ok(serde_json::from_str(&line)?)
    }

    fn request(&mut self, request_id: &str, op: &str, payload: Value) -> TestResult<Value> {
        let Value::Object(payload) = payload else {
            return Err(io::Error::other("test payload must be an object").into());
        };
        let mut request = self.envelope(request_id, op);
        if !matches!(op, "lifecycle" | "lifecycle.create" | "create" | "open") {
            if let Some((session_id, generation)) = self.scope.as_ref() {
                request.entry("sessionId").or_insert_with(|| Value::String(session_id.clone()));
                request
                    .entry("sessionGeneration")
                    .or_insert_with(|| Value::String(generation.clone()));
            }
        }
        request.extend(payload);
        let response = self.send(&Value::Object(request))?;
        if response["ok"] == true
            && matches!(op, "lifecycle" | "lifecycle.create" | "create" | "open")
        {
            let session_id = response["result"]["sessionId"]
                .as_str()
                .ok_or_else(|| io::Error::other("create response omitted sessionId"))?;
            let generation = response["result"]["sessionGeneration"]
                .as_str()
                .ok_or_else(|| io::Error::other("create response omitted sessionGeneration"))?;
            self.scope = Some((session_id.to_owned(), generation.to_owned()));
        }
        Ok(response)
    }

    fn flush(&mut self) -> TestResult<Value> {
        for attempt in 0..32 {
            let response = self.request(&format!("flush-{attempt}"), "capture", json!({}))?;
            if response["ok"] == true {
                return Ok(response);
            }
            if response["error"]["message"]
                != "native session did not become ready within the bounded flush budget"
            {
                return Err(
                    io::Error::other(format!("unexpected flush response: {response}")).into()
                );
            }
            std::thread::yield_now();
        }
        Err(io::Error::other("native helper did not flush within the process-test budget").into())
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn drain_pending_output(helper: &mut Helper, request_prefix: &str) -> TestResult<()> {
    for attempt in 0..256 {
        let status =
            helper.request(&format!("{request_prefix}-status-{attempt}"), "status", json!({}))?;
        if status["result"]["pendingOutputBytes"] == 0 {
            return Ok(());
        }
        let output = helper.request(
            &format!("{request_prefix}-drain-{attempt}"),
            "output.drain",
            json!({ "maximum": 256 }),
        )?;
        assert_eq!(output["ok"], true, "{output}");
    }
    Err(io::Error::other("native helper output did not drain within the process-test budget")
        .into())
}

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
    let phases = &before["workerPhases"];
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
    let phase_total = phase_names
        .iter()
        .map(|name| phases[*name].as_u64().expect("worker phase duration"))
        .sum::<u64>();
    assert_eq!(phases["totalMicros"].as_u64(), Some(phase_total));
    assert!(phases["dominantSubphase"].as_str().is_some());
    assert_eq!(
        phases["dominantMicros"].as_u64(),
        phase_names.iter().map(|name| phases[*name].as_u64().expect("worker phase duration")).max()
    );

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
fn awaited_commit_rejects_probe_activation_while_unprobed_commit_is_pending() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "unprobed-commit",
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
    let _ = wait_for_applied(&mut helper, "unprobed-frame", "1")?;
    let before = helper.request("before-rejected-await", "status", json!({}))?;
    assert_eq!(before["result"]["pendingEvents"], 1);

    let rejected = helper.request(
        "rejected-await",
        "commit.submit",
        json!({ "awaitCompletion": true, "bytes": [] }),
    )?;
    assert_eq!(rejected["ok"], false);
    assert_eq!(
        rejected["error"]["message"],
        "completion probe cannot start while native commits are pending"
    );
    let after = helper.request("after-rejected-await", "status", json!({}))?;
    assert_eq!(after["result"]["pendingEvents"], before["result"]["pendingEvents"]);
    assert_eq!(after["result"]["pendingOutputBytes"], before["result"]["pendingOutputBytes"]);

    let mut drained = Value::Null;
    for attempt in 0..256 {
        drained = helper.request(
            &format!("unprobed-events-{attempt}"),
            "evidence.events",
            json!({ "maximum": 1 }),
        )?;
        if drained["result"].as_array().is_some_and(|events| !events.is_empty()) {
            break;
        }
        std::thread::yield_now();
    }
    assert_eq!(drained["ok"], true, "{drained}");
    assert_eq!(drained["result"].as_array().map(Vec::len), Some(1));
    assert_eq!(drained["result"][0]["transaction"], "1");
    Ok(())
}

#[test]
fn mixed_nonawaited_then_awaited_commit_succeeds_after_unprobed_work_is_drained() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "unprobed-commit",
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
    let _ = wait_for_applied(&mut helper, "unprobed-frame", "1")?;
    let captured = helper.flush()?;
    assert_eq!(captured["ok"], true);
    let drained = helper.request("unprobed-drained", "status", json!({}))?;
    assert_eq!(drained["result"]["pendingEvents"], 0);
    assert_eq!(drained["result"]["pendingOutputBytes"], 0);

    let awaited = helper.request(
        "awaited-commit",
        "commit.submit",
        json!({
            "awaitCompletion": true,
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
    assert_eq!(awaited["ok"], true, "{awaited}");
    assert_eq!(awaited["result"]["acknowledgement"]["transaction"], "2");
    assert_eq!(awaited["result"]["event"]["transaction"], "2");
    let drained = helper.request("awaited-drained", "status", json!({}))?;
    assert_eq!(drained["result"]["pendingEvents"], 0);
    assert_eq!(drained["result"]["pendingOutputBytes"], 0);
    Ok(())
}

#[test]
fn awaited_commit_returns_preceding_async_events_once() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    let context = |revision: u64| {
        json!({
            "sessionGeneration": "1",
            "sceneRevision": revision.to_string(),
            "rootEpoch": "1",
            "columns": 80,
            "rows": 24,
        })
    };

    let first = helper.request(
        "first-await",
        "commit.submit",
        json!({
            "awaitCompletion": true,
            "bytes": interactive_batch()?,
            "context": context(1),
        }),
    )?;
    assert_eq!(first["ok"], true, "{first}");
    assert_eq!(first["result"]["event"]["transaction"], "1");

    let async_commit = helper.request(
        "async-a",
        "commit.submit",
        json!({ "bytes": commit_batch(2)?, "context": context(2) }),
    )?;
    assert_eq!(async_commit["ok"], true, "{async_commit}");
    let mut pending = Value::Null;
    for attempt in 0..256 {
        pending = helper.request(&format!("async-a-pending-{attempt}"), "status", json!({}))?;
        if pending["result"]["pendingEvents"] == 1 {
            break;
        }
        std::thread::yield_now();
    }
    assert_eq!(pending["result"]["pendingEvents"], 1, "{pending}");
    let _ = wait_for_applied(&mut helper, "async-a-frame", "2")?;
    drain_pending_output(&mut helper, "async-a-output")?;
    let preserved = helper.request("async-a-event-still-pending", "status", json!({}))?;
    assert_eq!(preserved["result"]["pendingEvents"], 1);

    let awaited = helper.request(
        "awaited-b",
        "commit.submit",
        json!({
            "awaitCompletion": true,
            "bytes": commit_batch(3)?,
            "context": context(3),
        }),
    )?;
    assert_eq!(awaited["ok"], true, "{awaited}");
    assert_eq!(awaited["result"]["precedingEvents"].as_array().map(Vec::len), Some(1));
    assert_eq!(awaited["result"]["precedingEvents"][0]["transaction"], "2");
    assert_eq!(awaited["result"]["event"]["transaction"], "3");
    assert_eq!(awaited["result"]["readiness"]["transaction"], "3");
    assert_eq!(awaited["result"]["readiness"]["drainBatchCount"], 1);
    assert_eq!(awaited["result"]["readiness"]["drainEventCount"], 1);

    let pending = helper.request("awaited-pending", "status", json!({}))?;
    assert_eq!(pending["result"]["pendingEvents"], 0);
    let repeated =
        helper.request("after-await-events", "evidence.events", json!({ "maximum": 1 }))?;
    assert_eq!(repeated["ok"], true, "{repeated}");
    assert_eq!(repeated["result"].as_array().map(Vec::len), Some(0));

    let receipts = helper.request("awaited-receipts", "evidence.receipt", json!({}))?;
    assert_eq!(receipts["ok"], true, "{receipts}");
    for transaction in ["2", "3"] {
        let receipt = receipts["result"]["receipts"]
            .as_array()
            .and_then(|receipts| {
                receipts.iter().find(|receipt| receipt["transaction"] == transaction)
            })
            .ok_or_else(|| {
                io::Error::other(format!("missing receipt for transaction {transaction}"))
            })?;
        assert_eq!(receipt["drainEventCount"], 1, "{receipt}");
        assert_eq!(receipt["drainBatchCount"], 1, "{receipt}");
        assert_eq!(receipt["drainDecodeCount"], 1, "{receipt}");
    }
    Ok(())
}

#[test]
fn oversized_awaited_prefix_keeps_events_and_rejects_duplicate_retry() -> TestResult {
    const PRECEDING_COMMITS: u64 = 40;

    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(
        helper.request(
            "first-await",
            "commit.submit",
            json!({ "awaitCompletion": true, "bytes": interactive_batch()? }),
        )?["ok"],
        true
    );

    for transaction in 2..=PRECEDING_COMMITS + 1 {
        let response = helper.request(
            &format!("async-{transaction}"),
            "commit.submit",
            json!({ "bytes": commit_batch(transaction)? }),
        )?;
        assert_eq!(response["ok"], true, "{response}");
    }
    let last_preceding = (PRECEDING_COMMITS + 1).to_string();
    let _ = wait_for_applied(&mut helper, "async-prefix-frame", &last_preceding)?;
    drain_pending_output(&mut helper, "async-prefix-output")?;

    let retry_payload = json!({
        "awaitCompletion": true,
        "bytes": commit_batch(PRECEDING_COMMITS + 2)?,
    });
    let failed = helper.request("oversized-await", "commit.submit", retry_payload.clone())?;
    assert_eq!(failed["ok"], false, "{failed}");
    assert_eq!(failed["error"]["message"], "response exceeds its byte limit");
    let expected_pending = PRECEDING_COMMITS + 1;
    let after_failure = helper.request("after-size-failure", "status", json!({}))?;
    assert_eq!(after_failure["result"]["pendingEvents"], expected_pending);
    let receipts_before_retry =
        helper.request("receipts-before-retry", "evidence.receipt", json!({}))?;
    assert_eq!(receipts_before_retry["ok"], true, "{receipts_before_retry}");
    assert_eq!(
        receipts_before_retry["result"]["receipts"].as_array().map(Vec::len),
        Some(usize::try_from(PRECEDING_COMMITS + 2).expect("bounded test receipt count")),
    );
    for transaction in ["2", "42"] {
        let receipt = receipts_before_retry["result"]["receipts"]
            .as_array()
            .and_then(|receipts| {
                receipts.iter().find(|receipt| receipt["transaction"] == transaction)
            })
            .ok_or_else(|| {
                io::Error::other(format!("missing receipt for transaction {transaction}"))
            })?;
        assert_eq!(receipt["drainEventCount"], 0, "{receipt}");
    }

    let duplicate = helper.request("oversized-await", "commit.submit", retry_payload)?;
    assert_eq!(duplicate["ok"], false, "{duplicate}");
    assert_eq!(duplicate["error"]["message"], "request ID is stale or duplicated");
    let after_retry = helper.request("after-duplicate-retry", "status", json!({}))?;
    assert_eq!(after_retry["result"]["pendingEvents"], expected_pending);
    Ok(())
}

#[test]
fn compact_completion_handles_1000_by_100_frames_and_preserves_retry_integrity() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);

    let compact = helper.request(
        "large-compact",
        "commit.submit",
        json!({
            "awaitCompletion": true,
            "compactEvidence": true,
            "bytes": large_frame_batch()?,
            "context": {
                "sessionGeneration": "1",
                "sceneRevision": "1",
                "rootEpoch": "1",
                "columns": 1000,
                "rows": 100,
            },
        }),
    )?;
    assert_eq!(compact["ok"], true, "{compact}");
    assert_eq!(compact["result"]["acknowledgement"]["transaction"], "1");
    assert_eq!(compact["result"]["readiness"]["transaction"], "1");
    assert_eq!(compact["result"]["readiness"]["drainBatchCount"], 1);
    assert_eq!(compact["result"]["readiness"]["drainEventCount"], 1);
    assert!(compact["result"]["workerPhases"].is_object());
    assert!(
        compact["result"]["event"]["applied"]["geometry"]["placementCount"]
            .as_u64()
            .is_some_and(|count| count > 0)
    );
    let drained = helper.request("large-drained", "status", json!({}))?;
    assert_eq!(drained["result"]["pendingEvents"], 0);
    assert_eq!(drained["result"]["pendingOutputBytes"], 0);

    let retry = helper.request(
        "large-retry",
        "commit.submit",
        json!({
            "awaitCompletion": true,
            "compactEvidence": true,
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
    assert_eq!(retry["ok"], true, "{retry}");
    let retry_drained = helper.request("large-retry-drained", "status", json!({}))?;
    assert_eq!(retry_drained["result"]["pendingEvents"], 0);
    assert_eq!(retry_drained["result"]["pendingOutputBytes"], 0);
    Ok(())
}

#[test]
fn awaited_commit_options_are_validated_before_acceptance() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    let bytes = interactive_batch()?;
    let context = json!({
        "sessionGeneration": "1",
        "sceneRevision": "1",
        "rootEpoch": "1",
        "columns": 80,
        "rows": 24,
    });

    for (request_id, options) in [
        ("bad-await", json!({ "awaitCompletion": "true" })),
        ("bad-compact", json!({ "awaitCompletion": true, "compactEvidence": "true" })),
        ("conflicting-await-alias", json!({ "awaitCompletion": true, "await_completion": false })),
    ] {
        let mut payload = options.as_object().cloned().expect("options object");
        payload.insert("bytes".to_owned(), json!(bytes));
        payload.insert("context".to_owned(), context.clone());
        let response = helper.request(request_id, "commit.submit", Value::Object(payload))?;
        assert_eq!(response["ok"], false, "{response}");
        let status = helper.request(&format!("{request_id}-status"), "status", json!({}))?;
        assert_eq!(status["result"]["pendingEvents"], 0);
        assert_eq!(status["result"]["pendingOutputBytes"], 0);
    }

    let accepted = helper.request(
        "valid-await",
        "commit.submit",
        json!({ "awaitCompletion": true, "bytes": bytes, "context": context }),
    )?;
    assert_eq!(accepted["ok"], true, "{accepted}");
    assert_eq!(accepted["result"]["acknowledgement"]["transaction"], "1");
    let status = helper.request("valid-await-status", "status", json!({}))?;
    assert_eq!(status["result"]["pendingEvents"], 0);
    assert_eq!(status["result"]["pendingOutputBytes"], 0);
    Ok(())
}

#[test]
fn readiness_ack_retires_exact_prefix_and_retries_after_injected_failure() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(helper.request("probe", "evidence.receipt", json!({}))?["ok"], true);
    for transaction in 1..=2 {
        assert_eq!(
            helper.request(
                &format!("commit-{transaction}"),
                "commit.submit",
                json!({
                    "bytes": if transaction == 1 { interactive_batch()? } else { commit_batch(2)? },
                    "context": {
                        "sessionGeneration": "1",
                        "sceneRevision": transaction.to_string(),
                        "rootEpoch": "1",
                        "columns": 80,
                        "rows": 24,
                    },
                }),
            )?["ok"],
            true
        );
    }
    let mut page = None;
    for attempt in 0..256 {
        let response = helper.request(
            &format!("page-{attempt}"),
            "evidence.receipt",
            json!({ "maximum": 2, "cursor": "0" }),
        )?;
        if response["result"]["receipts"].as_array().is_some_and(|receipts| {
            receipts.len() == 2
                && receipts.iter().all(|receipt| {
                    receipt["firstReadyEdgeCount"] == 1
                        && receipt["workerReadyPublicationCount"] == 1
                })
        }) {
            page = Some(response);
            break;
        }
        std::thread::yield_now();
    }
    page.ok_or_else(|| io::Error::other("readiness did not become ready"))?;
    let page = helper.request(
        "page-prefix",
        "evidence.receipt",
        json!({ "maximum": 1, "cursor": "0" }),
    )?;
    let page_hash = page["result"]["page"]["pageHash"].clone();
    let stream_hash = page["result"]["page"]["streamHash"].clone();
    let acknowledge = json!({
        "cursor": "1",
        "pageHash": page_hash,
        "streamHash": stream_hash,
    });
    let ack = helper.request("ack", "evidence.receipt", json!({ "acknowledge": acknowledge }))?;
    assert_eq!(ack["ok"], true);
    assert_eq!(ack["result"]["acknowledged"], true);
    assert_eq!(ack["result"]["receipts"].as_array().map(Vec::len), Some(1));
    let drained = helper.request("drained", "status", json!({}))?;
    assert_eq!(drained["result"]["pendingEvents"], 0);
    assert_eq!(drained["result"]["pendingOutputBytes"], 0);
    let remaining =
        helper.request("remaining", "evidence.receipt", json!({ "maximum": 2, "cursor": "0" }))?;
    assert_eq!(remaining["result"]["page"]["total"], 1);
    assert_eq!(remaining["result"]["receipts"][0]["transaction"], "2");

    let duplicate =
        helper.request("duplicate", "evidence.receipt", json!({ "acknowledge": acknowledge }))?;
    assert_eq!(duplicate["ok"], false);
    let foreign = helper.request(
        "foreign",
        "evidence.receipt",
        json!({
            "acknowledge": {
                "cursor": "1",
                "pageHash": "0".repeat(64),
                "streamHash": stream_hash,
            },
        }),
    )?;
    assert_eq!(foreign["ok"], false);
    let preserved =
        helper.request("preserved", "evidence.receipt", json!({ "maximum": 2, "cursor": "0" }))?;
    assert_eq!(preserved["result"]["page"]["total"], 1);

    assert_eq!(
        helper.request(
            "commit-3",
            "commit.submit",
            json!({
                "bytes": commit_batch(3)?,
                "context": {
                    "sessionGeneration": "1",
                    "sceneRevision": "3",
                    "rootEpoch": "1",
                    "columns": 80,
                    "rows": 24,
                },
            }),
        )?["ok"],
        true
    );
    let mut pending = None;
    for attempt in 0..256 {
        let response = helper.request(
            &format!("pending-{attempt}"),
            "evidence.receipt",
            json!({ "maximum": 2, "cursor": "0" }),
        )?;
        if response["result"]["receipts"].as_array().is_some_and(|receipts| {
            receipts.len() == 2
                && receipts.iter().all(|receipt| receipt["workerPhases"].is_object())
        }) {
            pending = Some(helper.request(
                "pending-prefix",
                "evidence.receipt",
                json!({ "maximum": 1, "cursor": "0" }),
            )?);
            break;
        }
        std::thread::yield_now();
    }
    let pending = pending.ok_or_else(|| io::Error::other("readiness did not finalize commit 3"))?;
    assert_eq!(pending["result"]["page"]["total"], 2);
    let page_hash = pending["result"]["page"]["pageHash"].clone();
    let stream_hash = pending["result"]["page"]["streamHash"].clone();
    let injected = helper.request(
        "inject",
        "evidence.receipt",
        json!({
            "acknowledge": {
                "cursor": "1",
                "pageHash": page_hash,
                "streamHash": stream_hash,
                "failAfterBatches": 1,
            },
        }),
    )?;
    assert_eq!(injected["ok"], false);
    assert_eq!(
        injected["error"]["message"],
        "injected readiness acknowledgement failure; retry the same acknowledgement"
    );
    let retry = helper.request(
        "retry",
        "evidence.receipt",
        json!({
            "acknowledge": {
                "cursor": "1",
                "pageHash": pending["result"]["page"]["pageHash"],
                "streamHash": pending["result"]["page"]["streamHash"],
            },
        }),
    )?;
    assert_eq!(retry["ok"], true);
    assert_eq!(retry["result"]["acknowledged"], true);
    let retry_drained = helper.request("retry-drained", "status", json!({}))?;
    assert_eq!(retry_drained["result"]["pendingEvents"], 0);
    assert_eq!(retry_drained["result"]["pendingOutputBytes"], 0);
    Ok(())
}

#[test]
fn readiness_ack_preflights_tail_and_rejects_oversized_ranges_without_mutation() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    assert_eq!(helper.request("probe", "evidence.receipt", json!({}))?["ok"], true);
    for transaction in 1..=2 {
        assert_eq!(
            helper.request(
                &format!("commit-{transaction}"),
                "commit.submit",
                json!({
                    "bytes": if transaction == 1 { interactive_batch()? } else { commit_batch(2)? },
                    "context": {
                        "sessionGeneration": "1",
                        "sceneRevision": transaction.to_string(),
                        "rootEpoch": "1",
                        "columns": 80,
                        "rows": 24,
                    },
                }),
            )?["ok"],
            true
        );
    }
    for attempt in 0..256 {
        let settled = helper.request(
            &format!("settled-{attempt}"),
            "evidence.receipt",
            json!({ "maximum": 2, "cursor": "0" }),
        )?;
        if settled["result"]["receipts"].as_array().is_some_and(|receipts| {
            receipts.len() == 2
                && receipts.iter().all(|receipt| {
                    receipt["firstReadyEdgeCount"] == 1
                        && receipt["workerReadyPublicationCount"] == 1
                })
        }) {
            break;
        }
        std::thread::yield_now();
    }
    let settled = helper.request("settled-final", "evidence.receipt", json!({ "maximum": 1 }))?;
    let page_hash = settled["result"]["page"]["pageHash"].clone();
    let stream_hash = settled["result"]["page"]["streamHash"].clone();
    let before = helper.request("before", "status", json!({}))?["result"].clone();
    let forged = helper.request(
        "forged",
        "evidence.receipt",
        json!({
            "acknowledge": {
                "cursor": "257",
                "pageHash": page_hash,
                "streamHash": stream_hash,
            },
        }),
    )?;
    assert_eq!(forged["ok"], false);
    let after = helper.request("after", "status", json!({}))?["result"].clone();
    assert_eq!(after["pendingEvents"], before["pendingEvents"]);
    assert_eq!(after["pendingOutputBytes"], before["pendingOutputBytes"]);

    let acknowledged = helper.request(
        "ack",
        "evidence.receipt",
        json!({
            "acknowledge": {
                "cursor": "1",
                "pageHash": page_hash,
                "streamHash": stream_hash,
            },
        }),
    )?;
    assert_eq!(acknowledged["ok"], true);
    let drained = helper.request("drained", "status", json!({}))?["result"].clone();
    assert_eq!(drained["pendingEvents"], 0);
    assert_eq!(drained["pendingOutputBytes"], 0);
    let remaining = helper.request("remaining", "evidence.receipt", json!({}))?;
    assert_eq!(remaining["result"]["page"]["total"], 1);
    assert_eq!(remaining["result"]["receipts"][0]["drainEventCount"], 1);
    assert_eq!(remaining["result"]["receipts"][0]["drainDecodeCount"], 1);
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

fn handle(node: u64) -> TestResult<HostHandle> {
    Ok(HostHandle::new(SessionId::new(1)?, NodeId::new(node)?, NodeGeneration::new(1)?))
}

fn interactive_batch() -> TestResult<Vec<u8>> {
    let root = handle(1)?;
    let child = handle(2)?;
    Ok(MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("width", MAX_TEXT_BYTES)?,
                value: PropertyValue::Text(BoundedText::try_from_str("cells:8", MAX_TEXT_BYTES)?),
            },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("height", MAX_TEXT_BYTES)?,
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText {
                handle: child,
                parent: root,
                text: BoundedText::try_from_str("ready", MAX_TEXT_BYTES)?,
            },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1)? },
        ],
    )?
    .encode()?)
}

fn commit_batch(transaction: u64) -> TestResult<Vec<u8>> {
    Ok(MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(transaction)? }],
    )?
    .encode()?)
}

fn large_frame_batch() -> TestResult<Vec<u8>> {
    let root = handle(1)?;
    let child = handle(2)?;
    Ok(MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("width", MAX_TEXT_BYTES)?,
                value: PropertyValue::Text(BoundedText::try_from_str(
                    "cells:1000",
                    MAX_TEXT_BYTES,
                )?),
            },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("height", MAX_TEXT_BYTES)?,
                value: PropertyValue::Integer(100),
            },
            Mutation::CreateText {
                handle: child,
                parent: root,
                text: BoundedText::try_from_str("compact", MAX_TEXT_BYTES)?,
            },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1)? },
        ],
    )?
    .encode()?)
}

fn target(value: &Value) -> Value {
    json!({
        "node": value["node"],
        "generation": value["generation"],
        "nativeNode": value["nativeNode"],
    })
}

struct InteractiveScene {
    witness: Value,
    child_placement: Value,
    root_placement: Value,
    child_target: Value,
    root_target: Value,
}

fn prepare_scene(helper: &mut Helper) -> TestResult<InteractiveScene> {
    assert_eq!(helper.request("create", "create", json!({}))?["ok"], true);
    let commit = helper.request(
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
                "targetBindings": [
                    { "publicNode": "1", "nativeNode": "1", "generation": "1" },
                    { "publicNode": "2", "nativeNode": "2", "generation": "1" },
                ],
            },
        }),
    )?;
    assert_eq!(commit["ok"], true);
    assert_eq!(helper.flush()?["ok"], true);
    let frame = helper.request("frame", "evidence.frame", json!({}))?;
    let applied = &frame["result"];
    let placements = applied["geometry"]["placements"]
        .as_array()
        .ok_or_else(|| io::Error::other("missing placements"))?;
    let regions = applied["geometry"]["hitRegions"]
        .as_array()
        .ok_or_else(|| io::Error::other("missing hit regions"))?;
    let placement = |node: &str| {
        placements
            .iter()
            .find(|placement| placement["node"] == node)
            .map(target)
            .ok_or_else(|| io::Error::other(format!("missing placement {node}")))
    };
    let hit_target = |node: &str| {
        regions
            .iter()
            .find(|region| region["target"]["node"] == node)
            .map(|region| target(&region["target"]))
            .ok_or_else(|| io::Error::other(format!("missing target {node}")))
    };
    Ok(InteractiveScene {
        witness: json!({
            "sessionId": "1",
            "sessionGeneration": applied["sessionGeneration"],
            "transaction": applied["transaction"],
            "sceneRevision": applied["sceneRevision"],
            "rootEpoch": applied["rootEpoch"],
            "columns": applied["columns"],
            "rows": applied["rows"],
            "geometryHash": applied["geometry"]["geometryHash"],
        }),
        child_placement: placement("2")?,
        root_placement: placement("1")?,
        child_target: hit_target("2")?,
        root_target: hit_target("1")?,
    })
}

fn pointer_request(scene: &InteractiveScene, pointer: &str, child: bool) -> Value {
    let mut request = scene.witness.clone();
    request["pointerId"] = Value::String(pointer.to_owned());
    let (placement, target) = if child {
        (&scene.child_placement, &scene.child_target)
    } else {
        (&scene.root_placement, &scene.root_target)
    };
    request["placement"] = placement.clone();
    request["target"] = target.clone();
    request
}

fn wait_for_applied(
    helper: &mut Helper,
    request_prefix: &str,
    transaction: &str,
) -> TestResult<Value> {
    for attempt in 0..256 {
        let response =
            helper.request(&format!("{request_prefix}-{attempt}"), "evidence.frame", json!({}))?;
        if response["ok"] == true && response["result"]["transaction"] == transaction {
            return Ok(response["result"].clone());
        }
        std::thread::yield_now();
    }
    Err(io::Error::other(format!("commit {transaction} did not become applied")).into())
}

fn mask_request(applied: &Value) -> TestResult<Value> {
    let region = applied["geometry"]["hitRegions"]
        .as_array()
        .and_then(|regions| regions.iter().find(|region| region["target"]["node"] == "2"))
        .ok_or_else(|| io::Error::other("applied frame omitted the child hit region"))?;
    let bounds = if region["clipRect"].is_null() {
        region["rect"].clone()
    } else {
        region["clipRect"].clone()
    };
    let pixels = bounds["width"]
        .as_u64()
        .and_then(|width| bounds["height"].as_u64().and_then(|height| width.checked_mul(height)))
        .and_then(|pixels| usize::try_from(pixels).ok())
        .ok_or_else(|| io::Error::other("child hit mask bounds are invalid"))?;
    let hit_target = target(&region["target"]);
    Ok(json!({
        "masks": [{
            "transaction": applied["transaction"],
            "sessionGeneration": applied["sessionGeneration"],
            "sceneRevision": applied["sceneRevision"],
            "rootEpoch": applied["rootEpoch"],
            "columns": applied["columns"],
            "rows": applied["rows"],
            "geometryHash": applied["geometry"]["geometryHash"],
            "region": hit_target,
            "target": hit_target,
            "bounds": bounds,
            "depth": 1,
            "shapeGeneration": "1",
            "data": vec![u8::MAX; pixels],
        }],
    }))
}

#[test]
fn mask_replacement_accounts_for_an_undrained_completion() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    assert_eq!(helper.request("accounting-create", "create", json!({}))?["ok"], true);
    let context = |revision: &str| {
        json!({
            "sessionGeneration": "1",
            "sceneRevision": revision,
            "rootEpoch": revision,
            "columns": 80,
            "rows": 24,
            "targetBindings": [
                { "publicNode": "1", "nativeNode": "1", "generation": "1" },
                { "publicNode": "2", "nativeNode": "2", "generation": "1" },
            ],
        })
    };
    assert_eq!(
        helper.request(
            "accounting-commit-1",
            "commit.submit",
            json!({ "bytes": interactive_batch()?, "context": context("1") }),
        )?["ok"],
        true
    );
    let _ = wait_for_applied(&mut helper, "accounting-frame-1", "1")?;
    let mask = helper.request("accounting-mask", "mask.set", json!({ "masks": [] }))?;
    assert_eq!(mask["ok"], true);

    let first_drain =
        helper.request("accounting-drain-1", "evidence.events", json!({ "maximum": 1 }))?;
    assert_eq!(first_drain["ok"], true);
    assert_eq!(first_drain["result"].as_array().map(Vec::len), Some(1));

    assert_eq!(
        helper.request(
            "accounting-commit-2",
            "commit.submit",
            json!({ "bytes": commit_batch(2)?, "context": context("2") }),
        )?["ok"],
        true
    );
    let applied = wait_for_applied(&mut helper, "accounting-frame-2", "2")?;
    let second_drain =
        helper.request("accounting-drain-2", "evidence.events", json!({ "maximum": 1 }))?;
    assert_eq!(second_drain["ok"], true);
    assert_eq!(second_drain["result"].as_array().map(Vec::len), Some(1));
    assert_eq!(
        helper.request("accounting-mask-after-drain-2", "mask.set", mask_request(&applied)?,)?["ok"],
        true
    );
    Ok(())
}

#[test]
fn executable_hit_capture_and_release_fail_closed_before_mutation() -> TestResult {
    let (mut helper, _) = Helper::spawn()?;
    let scene = prepare_scene(&mut helper)?;
    let hit = helper.request("hit", "evidence.hit", json!({ "column": 1, "row": 0 }))?;
    assert_eq!(hit["ok"], true);
    assert_eq!(hit["result"]["target"]["node"], "2");
    let target_release = json!({
        "sessionId": "1",
        "sessionGeneration": "1",
        "target": scene.child_target,
    });
    assert_eq!(
        helper.request("initial-target-release", "release.target", target_release.clone())?["ok"],
        true
    );
    assert_eq!(
        helper.request("stale-target-release", "release.target", target_release)?["ok"],
        false
    );

    assert_eq!(
        helper.request("capture-1", "capture.pointer", pointer_request(&scene, "1", true))?["ok"],
        true
    );
    assert_eq!(
        helper.request("wrong-release", "release.pointer", pointer_request(&scene, "1", false),)?["ok"],
        false
    );
    let captured = helper.request(
        "captured-hit",
        "evidence.hit",
        json!({ "column": 20, "row": 10, "pointerId": "1" }),
    )?;
    assert_eq!(captured["result"]["target"]["node"], "2");
    assert_eq!(captured["result"]["captured"], true);
    assert_eq!(
        helper.request("release-1", "release.pointer", pointer_request(&scene, "1", true))?["ok"],
        true
    );

    assert_eq!(
        helper.request("capture-2", "capture.pointer", pointer_request(&scene, "2", true))?["ok"],
        true
    );
    let confused = helper.request(
        "confused-release",
        "release.target",
        json!({
            "kind": "session",
            "sessionId": "1",
            "sessionGeneration": "1",
            "target": scene.root_target,
        }),
    )?;
    assert_eq!(confused["ok"], false);
    assert_eq!(helper.request("status", "status", json!({}))?["ok"], true);
    let released = helper.request(
        "target-release",
        "release.target",
        json!({
            "sessionId": "1",
            "sessionGeneration": "1",
            "target": scene.child_target,
        }),
    )?;
    assert_eq!(released["ok"], true);
    let hit = helper.request(
        "released-hit",
        "evidence.hit",
        json!({ "column": 1, "row": 0, "pointerId": "2" }),
    )?;
    assert_eq!(hit["result"]["captured"], false);
    Ok(())
}
