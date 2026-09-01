use sytui_terminal::{
    CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION, ChildVtSurfaceErrorKind,
    DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES, DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
    MAX_CHILD_VT_SURFACE_INPUT_BYTES, MAX_CHILD_VT_SURFACE_REGION_CELLS,
};

const MANIFEST: &str = include_str!("../../../spec/sytui/child-vt-surface-manifest.json");

#[test]
fn manifest_matches_bridge_error_codes_limits_and_projection() {
    assert!(MANIFEST.contains("\"contractId\": \"sytui.child.vt.surface\""));
    assert!(
        MANIFEST.contains(&format!("\"revision\": \"{CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION}\""))
    );
    for kind in [
        ChildVtSurfaceErrorKind::InvalidConfiguration,
        ChildVtSurfaceErrorKind::Parser,
        ChildVtSurfaceErrorKind::Model,
        ChildVtSurfaceErrorKind::InvalidState,
        ChildVtSurfaceErrorKind::InputLimitExceeded,
        ChildVtSurfaceErrorKind::InvalidRegion,
        ChildVtSurfaceErrorKind::RegionLimitExceeded,
        ChildVtSurfaceErrorKind::ArithmeticOverflow,
    ] {
        assert!(MANIFEST.contains(kind.code()), "manifest is missing {}", kind.code());
    }
    assert!(MANIFEST.contains("\"arithmeticOverflow\": \"cell_surface.arithmetic_overflow\""));
    assert!(MANIFEST.contains("\"invalidRegion\": \"cell_surface.invalid_bounds\""));
    for value in [
        DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES,
        DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
        MAX_CHILD_VT_SURFACE_INPUT_BYTES,
        MAX_CHILD_VT_SURFACE_REGION_CELLS,
    ] {
        assert!(MANIFEST.contains(&value.to_string()), "manifest is missing limit {value}");
    }
}

#[test]
fn manifest_contains_one_sha256_digest() {
    let marker = "\"manifestDigest\": \"";
    let digest = MANIFEST
        .split(marker)
        .nth(1)
        .and_then(|value| value.split('"').next())
        .expect("manifest digest");
    assert_eq!(digest.len(), 64);
    assert!(digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
}
