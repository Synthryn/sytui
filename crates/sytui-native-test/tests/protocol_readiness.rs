//! Part of the `protocol` contract, group `readiness`; shared fixtures live in `protocol_common`.

mod protocol_common;
use protocol_common::*;

use serde_json::{Value, json};
use std::io;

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
