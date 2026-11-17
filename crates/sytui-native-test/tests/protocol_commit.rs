//! Part of the `protocol` contract, group `commit`; shared fixtures live in `protocol_common`.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod protocol_common;
use protocol_common::*;

use serde_json::{Value, json};
use std::io;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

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
