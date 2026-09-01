#![expect(
    clippy::expect_used,
    reason = "The manifest fixture is a checked-in test contract and malformed fixtures must fail immediately."
)]

use serde_json::{Map, Value, json};
use sytui_protocol::CellSurfaceErrorKind;
use sytui_terminal::{
    CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION, ChildVtSurfaceErrorKind,
    DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES, DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
    MAX_CHILD_VT_SURFACE_INPUT_BYTES, MAX_CHILD_VT_SURFACE_REGION_CELLS,
};

const MANIFEST: &str = include_str!("../../../spec/sytui/child-vt-surface-manifest.json");
const RELEASE_METADATA: &str = include_str!("../../../packages/sytui/release-metadata.json");

fn manifest() -> Value {
    serde_json::from_str(MANIFEST).expect("child VT surface manifest is valid JSON")
}

fn release_metadata() -> Value {
    serde_json::from_str(RELEASE_METADATA).expect("release metadata is valid JSON")
}

fn object<'a>(value: &'a Value, label: &str) -> &'a Map<String, Value> {
    value.as_object().expect(label)
}

fn string_field<'a>(value: &'a Map<String, Value>, key: &str) -> &'a str {
    value[key].as_str().expect("manifest field is a string")
}

fn assert_exact_keys(value: &Value, expected: &[&str], label: &str) {
    let object = object(value, label);
    let mut actual = object.keys().map(String::as_str).collect::<Vec<_>>();
    let mut expected = expected.to_vec();
    actual.sort_unstable();
    expected.sort_unstable();
    assert_eq!(actual, expected, "{label} fields differ");
}

#[test]
fn manifest_matches_bridge_error_codes_limits_and_projection() {
    let manifest = manifest();
    assert_exact_keys(
        &manifest,
        &[
            "cellSurfaceProjection",
            "contractId",
            "errorCodes",
            "hashAlgorithm",
            "limits",
            "revision",
            "manifestDigest",
        ],
        "child VT surface manifest",
    );
    let manifest_object = object(&manifest, "child VT surface manifest");
    assert_eq!(string_field(manifest_object, "contractId"), "sytui.child.vt.surface");
    assert_eq!(string_field(manifest_object, "revision"), CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION);
    assert_eq!(string_field(manifest_object, "hashAlgorithm"), "sha256");

    let projection =
        manifest_object.get("cellSurfaceProjection").expect("child VT surface projection");
    assert_exact_keys(
        projection,
        &["arithmeticOverflow", "invalidRegion"],
        "child VT surface projection",
    );
    let projection_object = object(projection, "child VT surface projection");
    assert_eq!(
        string_field(projection_object, "arithmeticOverflow"),
        CellSurfaceErrorKind::ArithmeticOverflow.code()
    );
    assert_eq!(
        string_field(projection_object, "invalidRegion"),
        CellSurfaceErrorKind::InvalidBounds.code()
    );

    let expected_error_codes = [
        (ChildVtSurfaceErrorKind::InvalidConfiguration, "invalidConfiguration"),
        (ChildVtSurfaceErrorKind::Parser, "parser"),
        (ChildVtSurfaceErrorKind::Model, "model"),
        (ChildVtSurfaceErrorKind::InvalidState, "invalidState"),
        (ChildVtSurfaceErrorKind::InputLimitExceeded, "inputLimitExceeded"),
        (ChildVtSurfaceErrorKind::InvalidRegion, "invalidRegion"),
        (ChildVtSurfaceErrorKind::RegionLimitExceeded, "regionLimitExceeded"),
        (ChildVtSurfaceErrorKind::ArithmeticOverflow, "arithmeticOverflow"),
    ];
    let error_codes = manifest_object["errorCodes"]
        .as_array()
        .expect("child VT surface error codes are an array");
    assert_eq!(error_codes.len(), expected_error_codes.len());
    let mut codes = Vec::with_capacity(error_codes.len());
    let mut kinds = Vec::with_capacity(error_codes.len());
    for (entry, (expected_kind, expected_name)) in error_codes.iter().zip(expected_error_codes) {
        assert_exact_keys(entry, &["code", "kind"], "child VT surface error code");
        let entry_object = object(entry, "child VT surface error code");
        let code = string_field(entry_object, "code");
        let kind = string_field(entry_object, "kind");
        assert_eq!(code, expected_kind.code());
        assert_eq!(kind, expected_name);
        assert!(!codes.contains(&code), "duplicate child VT surface error code");
        assert!(!kinds.contains(&kind), "duplicate child VT surface error kind");
        codes.push(code);
        kinds.push(kind);
    }

    assert_eq!(
        manifest["limits"],
        json!({
            "defaultInputBytes": DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES,
            "defaultRegionCells": DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
            "maxInputBytes": MAX_CHILD_VT_SURFACE_INPUT_BYTES,
            "maxRegionCells": MAX_CHILD_VT_SURFACE_REGION_CELLS,
        })
    );
}

#[test]
fn manifest_digest_is_pinned_by_release_metadata() {
    let manifest = manifest();
    let manifest_object = object(&manifest, "child VT surface manifest");
    let digest = string_field(manifest_object, "manifestDigest");
    assert_eq!(digest.len(), 64);
    assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));

    let metadata = release_metadata();
    let child_contract =
        metadata["childVtSurfaceContract"].as_object().expect("child VT surface release metadata");
    assert_exact_keys(
        &metadata["childVtSurfaceContract"],
        &["id", "revision", "manifest", "manifestDigest", "migrationKey"],
        "child VT surface release metadata",
    );
    assert_eq!(child_contract["id"], manifest["contractId"]);
    assert_eq!(child_contract["revision"], manifest["revision"]);
    assert_eq!(child_contract["manifest"], "spec/sytui/child-vt-surface-manifest.json");
    assert_eq!(child_contract["manifestDigest"], manifest["manifestDigest"]);
}
