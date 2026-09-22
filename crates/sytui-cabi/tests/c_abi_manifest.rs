#![expect(
    clippy::expect_used,
    reason = "The checked-in ABI manifest is a test fixture and malformed data must fail immediately."
)]
#![allow(
    unsafe_code,
    reason = "ABI conformance calls unsafe C entry points with validated local storage."
)]
#![allow(
    clippy::undocumented_unsafe_blocks,
    reason = "ABI conformance calls unsafe C entry points with validated local storage."
)]

use std::{collections::BTreeMap, fmt::Write};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use sytui_cabi::{
    SYTUI_C_ABI_MAJOR, SYTUI_C_ABI_MANIFEST_DIGEST, SYTUI_C_ABI_MIN_MINOR, SYTUI_C_ABI_MINOR,
    SYTUI_C_ABI_VERSION, SYTUI_MAX_BATCH_BYTES, SYTUI_STATUS_ALLOCATION_FAILED,
    SYTUI_STATUS_INCOMPATIBLE_VERSION, SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_INVALID_ARGUMENT,
    SYTUI_STATUS_INVALID_BUFFER, SYTUI_STATUS_INVALID_HANDLE, SYTUI_STATUS_OK, SYTUI_STATUS_PANIC,
    SYTUI_STATUS_PROTOCOL_ERROR, SYTUI_STATUS_QUEUE_FULL, SYTUI_STATUS_RUNTIME_ERROR, SytuiError,
    SytuiVersion, sytui_abi_negotiate, sytui_runtime_create, sytui_runtime_release,
};

const MANIFEST: &str = include_str!("../../../spec/sytui/c-abi-manifest.json");
const HEADER: &str = include_str!("../include/sytui_cabi.h");
const SOURCE: &str = include_str!("../src/lib.rs");
const README: &str = include_str!("../README.md");

fn manifest() -> Value {
    serde_json::from_str(MANIFEST).expect("C ABI manifest is valid JSON")
}

fn root_object(value: &Value) -> &Map<String, Value> {
    value.as_object().expect("C ABI manifest root is an object")
}

fn object_field<'a>(object: &'a Map<String, Value>, name: &str) -> &'a Map<String, Value> {
    object[name].as_object().expect("manifest field is an object")
}

fn string_field<'a>(object: &'a Map<String, Value>, name: &str) -> &'a str {
    object[name].as_str().expect("manifest field is a string")
}

fn number_field(object: &Map<String, Value>, name: &str) -> u64 {
    object[name].as_u64().expect("manifest field is an unsigned integer")
}

fn header_macro(name: &str) -> &str {
    HEADER
        .lines()
        .find_map(|line| line.strip_prefix("#define ").filter(|line| line.starts_with(name)))
        .and_then(|line| line.split_once(' ').map(|(_, value)| value.trim()))
        .expect("header macro exists")
}

fn header_number(name: &str) -> u64 {
    let value = header_macro(name);
    let value = if let Some(value) = value.strip_prefix("UINT16_C(") {
        value.strip_suffix(')').expect("integer macro closes")
    } else if let Some(value) = value.strip_prefix("UINT32_C(") {
        value.strip_suffix(')').expect("integer macro closes")
    } else if let Some(value) = value.strip_prefix("UINT64_C(") {
        value.strip_suffix(')').expect("integer macro closes")
    } else {
        value
    };
    value.parse().expect("header macro is an integer")
}

fn canonical_json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => value.to_string(),
        Value::String(value) => serde_json::to_string(value).expect("JSON string encoding"),
        Value::Array(values) => {
            format!("[{}]", values.iter().map(canonical_json).collect::<Vec<_>>().join(","))
        }
        Value::Object(values) => format!(
            "{{{}}}",
            values
                .iter()
                .map(|(key, value)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(key).expect("JSON key encoding"),
                        canonical_json(value)
                    )
                })
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}

fn manifest_digest(value: &Value) -> String {
    let mut payload = value.clone();
    payload.as_object_mut().expect("manifest root object").remove("manifestDigest");
    let mut hasher = Sha256::new();
    hasher.update(canonical_json(&payload).as_bytes());
    let mut digest = String::with_capacity(64);
    for byte in hasher.finalize() {
        write!(&mut digest, "{byte:02x}").expect("writing digest to a string");
    }
    digest
}

fn rust_status(name: &str) -> u32 {
    match name {
        "ok" => SYTUI_STATUS_OK,
        "invalidArgument" => SYTUI_STATUS_INVALID_ARGUMENT,
        "invalidHandle" => SYTUI_STATUS_INVALID_HANDLE,
        "incompatibleVersion" => SYTUI_STATUS_INCOMPATIBLE_VERSION,
        "invalidBuffer" => SYTUI_STATUS_INVALID_BUFFER,
        "protocolError" => SYTUI_STATUS_PROTOCOL_ERROR,
        "runtimeError" => SYTUI_STATUS_RUNTIME_ERROR,
        "queueFull" => SYTUI_STATUS_QUEUE_FULL,
        "allocationFailed" => SYTUI_STATUS_ALLOCATION_FAILED,
        "internalError" => SYTUI_STATUS_INTERNAL_ERROR,
        "panic" => SYTUI_STATUS_PANIC,
        _ => unreachable!("unknown manifest status {name}"),
    }
}

fn c_status_suffix(name: &str) -> &str {
    match name {
        "ok" => "OK",
        "invalidArgument" => "INVALID_ARGUMENT",
        "invalidHandle" => "INVALID_HANDLE",
        "incompatibleVersion" => "INCOMPATIBLE_VERSION",
        "invalidBuffer" => "INVALID_BUFFER",
        "protocolError" => "PROTOCOL_ERROR",
        "runtimeError" => "RUNTIME_ERROR",
        "queueFull" => "QUEUE_FULL",
        "allocationFailed" => "ALLOCATION_FAILED",
        "internalError" => "INTERNAL_ERROR",
        "panic" => "PANIC",
        _ => unreachable!("unknown manifest status {name}"),
    }
}

fn rust_layout(name: &str) -> (usize, BTreeMap<&'static str, usize>) {
    match name {
        "version" => (
            std::mem::size_of::<sytui_cabi::SytuiVersion>(),
            BTreeMap::from([
                ("major", std::mem::offset_of!(sytui_cabi::SytuiVersion, major)),
                ("minor", std::mem::offset_of!(sytui_cabi::SytuiVersion, minor)),
            ]),
        ),
        "error" => (
            std::mem::size_of::<SytuiError>(),
            BTreeMap::from([
                ("code", std::mem::offset_of!(SytuiError, code)),
                ("reserved", std::mem::offset_of!(SytuiError, reserved)),
                ("detail", std::mem::offset_of!(SytuiError, detail)),
                ("expected", std::mem::offset_of!(SytuiError, expected)),
                ("actual", std::mem::offset_of!(SytuiError, actual)),
            ]),
        ),
        "commitReceipt" => (
            std::mem::size_of::<sytui_cabi::SytuiCommitReceipt>(),
            BTreeMap::from([
                ("accepted", std::mem::offset_of!(sytui_cabi::SytuiCommitReceipt, accepted)),
                ("woke", std::mem::offset_of!(sytui_cabi::SytuiCommitReceipt, woke)),
                ("reserved", std::mem::offset_of!(sytui_cabi::SytuiCommitReceipt, reserved)),
                ("queued", std::mem::offset_of!(sytui_cabi::SytuiCommitReceipt, queued)),
                ("transaction", std::mem::offset_of!(sytui_cabi::SytuiCommitReceipt, transaction)),
            ]),
        ),
        "event" => (
            std::mem::size_of::<sytui_cabi::SytuiEvent>(),
            BTreeMap::from([
                ("transaction", std::mem::offset_of!(sytui_cabi::SytuiEvent, transaction)),
                ("nodeCount", std::mem::offset_of!(sytui_cabi::SytuiEvent, node_count)),
                ("revision", std::mem::offset_of!(sytui_cabi::SytuiEvent, revision)),
                ("columns", std::mem::offset_of!(sytui_cabi::SytuiEvent, columns)),
                ("rows", std::mem::offset_of!(sytui_cabi::SytuiEvent, rows)),
                ("noop", std::mem::offset_of!(sytui_cabi::SytuiEvent, noop)),
                ("reserved", std::mem::offset_of!(sytui_cabi::SytuiEvent, reserved)),
                ("outputBytes", std::mem::offset_of!(sytui_cabi::SytuiEvent, output_bytes)),
            ]),
        ),
        "output" => (
            std::mem::size_of::<sytui_cabi::SytuiOutput>(),
            BTreeMap::from([
                ("bytes", std::mem::offset_of!(sytui_cabi::SytuiOutput, bytes)),
                ("len", std::mem::offset_of!(sytui_cabi::SytuiOutput, len)),
                ("transaction", std::mem::offset_of!(sytui_cabi::SytuiOutput, transaction)),
                ("offset", std::mem::offset_of!(sytui_cabi::SytuiOutput, offset)),
                ("total", std::mem::offset_of!(sytui_cabi::SytuiOutput, total)),
            ]),
        ),
        "snapshot" => (
            std::mem::size_of::<sytui_cabi::SytuiSnapshot>(),
            BTreeMap::from([
                ("bytes", std::mem::offset_of!(sytui_cabi::SytuiSnapshot, bytes)),
                ("len", std::mem::offset_of!(sytui_cabi::SytuiSnapshot, len)),
            ]),
        ),
        _ => unreachable!("layout {name} has no Rust representation in this test"),
    }
}

#[test]
fn manifest_digest_revision_values_and_statuses_are_canonical() {
    let manifest = manifest();
    let root = root_object(&manifest);
    assert_eq!(string_field(root, "contractId"), "sytui.c-abi");
    assert_eq!(string_field(root, "revision"), "0.5");
    assert_eq!(string_field(root, "hashAlgorithm"), "sha256");
    assert_eq!(string_field(root, "digestScope"), "canonical-json-with-manifestDigest-omitted");
    assert_eq!(string_field(root, "manifestDigest"), SYTUI_C_ABI_MANIFEST_DIGEST);
    assert_eq!(manifest_digest(&manifest), SYTUI_C_ABI_MANIFEST_DIGEST);
    assert_eq!(
        header_macro("SYTUI_C_ABI_MANIFEST_DIGEST"),
        format!("\"{SYTUI_C_ABI_MANIFEST_DIGEST}\"")
    );

    let abi = object_field(root, "abi");
    assert_eq!(number_field(abi, "major"), u64::from(SYTUI_C_ABI_MAJOR));
    assert_eq!(number_field(abi, "minimumMinor"), u64::from(SYTUI_C_ABI_MIN_MINOR));
    assert_eq!(number_field(abi, "minor"), u64::from(SYTUI_C_ABI_MINOR));
    assert_eq!(header_number("SYTUI_C_ABI_MAJOR"), u64::from(SYTUI_C_ABI_MAJOR));
    assert_eq!(header_number("SYTUI_C_ABI_MIN_MINOR"), u64::from(SYTUI_C_ABI_MIN_MINOR));
    assert_eq!(header_number("SYTUI_C_ABI_MINOR"), u64::from(SYTUI_C_ABI_MINOR));
    assert_eq!(header_number("SYTUI_MAX_BATCH_BYTES"), SYTUI_MAX_BATCH_BYTES);
    assert_eq!(header_number("SYTUI_MAX_SNAPSHOT_BYTES"), sytui_cabi::SYTUI_MAX_SNAPSHOT_BYTES);
    let cell_frame = object_field(root, "cellFrame");
    let cell_frame_revision = object_field(cell_frame, "revision");
    assert_eq!(number_field(cell_frame_revision, "major"), 0);
    assert_eq!(number_field(cell_frame_revision, "minor"), 2);
    assert_eq!(number_field(cell_frame, "headerBytes"), 104);
    assert_eq!(header_number("SYTUI_CELL_FRAME_HEADER_BYTES"), 104);
    assert_eq!(number_field(cell_frame, "profileHashBytes"), 64);
    assert_eq!(header_number("SYTUI_CELL_FRAME_MAJOR"), 0);
    assert_eq!(header_number("SYTUI_CELL_FRAME_MINOR"), 2);
    assert_eq!(header_number("SYTUI_CELL_FRAME_PROFILE_HASH_BYTES"), 64);
    assert!(HEADER.contains("SYTUI_CELL_FRAME_DEFAULT_UNICODE_PROFILE_HASH"));
    assert!(HEADER.contains("SYTUI_CELL_FRAME_CJK_WIDE_UNICODE_PROFILE_HASH"));
    let profiles = object_field(cell_frame, "profiles");
    assert_eq!(
        string_field(profiles, "sytui-unicode-17-narrow-v1"),
        "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47"
    );
    assert_eq!(
        string_field(profiles, "sytui-unicode-17-cjk-wide-v1"),
        "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f"
    );

    let statuses = object_field(root, "statusCodes");
    for (name, value) in statuses {
        assert_eq!(value.as_u64(), Some(u64::from(rust_status(name))), "status {name}");
        assert_eq!(
            header_number(&format!("SYTUI_STATUS_{}", c_status_suffix(name))),
            value.as_u64().unwrap()
        );
    }
}

#[test]
fn manifest_layouts_match_repr_c_rust_types_and_header_assertions() {
    let manifest = manifest();
    let layouts = object_field(root_object(&manifest), "layouts");
    for name in ["version", "error", "commitReceipt", "event", "output", "snapshot"] {
        let layout = object_field(layouts, name);
        let (size, offsets) = rust_layout(name);
        assert_eq!(number_field(layout, "size"), u64::try_from(size).expect("size fits"));
        let fields = object_field(layout, "fields");
        for (field, offset) in offsets {
            assert_eq!(number_field(fields, field), u64::try_from(offset).expect("offset fits"));
        }
        let c_name = match name {
            "version" => "SytuiVersion",
            "error" => "SytuiError",
            "commitReceipt" => "SytuiCommitReceipt",
            "event" => "SytuiEvent",
            "output" => "SytuiOutput",
            "snapshot" => "SytuiSnapshot",
            _ => panic!("unknown layout {name}"),
        };
        assert!(HEADER.contains(&format!("sizeof({c_name}) == {size}")));
    }
    let event_drain = object_field(layouts, "eventDrain");
    assert_eq!(event_drain["pointerFields"], Value::Bool(true));
    assert_eq!(number_field(object_field(event_drain, "fields"), "events"), 0);
    assert_eq!(number_field(object_field(event_drain, "fields"), "len"), 8);
}

#[test]
fn manifest_ownership_and_exports_match_header_and_rust_surface() {
    let manifest = manifest();
    let root = root_object(&manifest);
    let ownership = object_field(root, "ownership");
    assert_eq!(string_field(ownership, "runtime"), "caller-owned-release-sytui_runtime_release");
    assert_eq!(string_field(ownership, "session"), "caller-owned-release-sytui_session_release");
    assert_eq!(string_field(ownership, "batch"), "borrowed-for-submit-call");
    assert_eq!(string_field(ownership, "cellFrame"), "borrowed-for-submit-call");
    assert_eq!(string_field(ownership, "events"), "rust-owned-release-sytui_event_drain_release");
    assert_eq!(string_field(ownership, "output"), "rust-owned-release-sytui_output_release");
    assert_eq!(string_field(ownership, "snapshot"), "rust-owned-release-sytui_snapshot_release");
    assert_eq!(string_field(ownership, "error"), "caller-owned-cleared-by-sytui_error_clear");
    assert!(HEADER.contains("batch` is borrowed for the duration"));
    assert!(HEADER.contains("event array is Rust-owned until sytui_event_drain_release"));
    assert!(HEADER.contains("output bytes are Rust-owned until sytui_output_release"));
    assert!(HEADER.contains("Do not modify `events` or `len` before release"));
    assert!(HEADER.contains("Do not modify `bytes` or `len` before release"));
    assert!(HEADER.contains("returned bytes remain readable until sytui_snapshot_release"));
    assert!(README.contains("caller owns runtime and session pointer slots"));
    assert!(README.contains("do not modify the pointer or length fields in their"));

    let exports = root_object(&manifest)["exports"].as_array().expect("exports are an array");
    for export in exports {
        let export = export.as_str().expect("export is a string");
        assert!(HEADER.contains(&format!("{export}(")), "header export {export}");
        assert!(SOURCE.contains(&format!("fn {export}")), "Rust export {export}");
    }
}

#[test]
fn header_documents_pointer_and_concurrent_session_requirements() {
    let header = HEADER
        .split_whitespace()
        .filter(|word| !matches!(*word, "/*" | "*" | "*/"))
        .collect::<Vec<_>>()
        .join(" ");
    assert!(header.contains("Do not modify input-buffer bytes while a call uses them."));
    assert!(
        header
            .contains("True write-only output arguments need not be initialized before the call.")
    );
    assert!(header.contains(
        "the `out` slots passed to `sytui_runtime_create`, `sytui_runtime_open_session`, and `sytui_runtime_open_session_with_size` must be initialized to NULL."
    ));
    assert!(header.contains(
        "The `runtime` slot passed to `sytui_runtime_release` and `session` slot passed to `sytui_session_release` must be initialized to NULL or a live owner pointer returned by the matching create/open function."
    ));
    assert!(
        header.contains("Each input byte range must be disjoint from every writable argument.")
    );
    assert!(header.contains(
        "Writable pointer arguments, including optional error storage, output storage, and caller-owned handle pointer slots, must not overlap one another or the storage of any runtime or session handle passed to or consumed by the call."
    ));
    assert!(header.contains("While a call is active, do not modify its input bytes or access its writable storage through another reference."));
    assert!(header.contains("A runtime or session handle used by an operation must remain allocated until that operation returns."));
    assert!(header.contains("Do not release a handle while another call is using it"));
    assert!(
        header.contains(
            "Concurrent operations on the same live session are synchronized and supported"
        )
    );
    assert!(
        header.contains("Releasing a handle concurrently with a call using it is not supported.")
    );
}

#[test]
fn minimum_range_is_enforced_by_negotiate_and_create_contract() {
    let mut output = SytuiVersion::default();
    let mut error = SytuiError::default();
    for requested in [
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: SYTUI_C_ABI_MIN_MINOR },
        SYTUI_C_ABI_VERSION,
    ] {
        // SAFETY: Both output pointers refer to writable local storage.
        assert_eq!(
            unsafe { sytui_abi_negotiate(requested, &mut output, &mut error) },
            SYTUI_STATUS_OK
        );
        assert_eq!(output, SYTUI_C_ABI_VERSION);
    }
    for requested in [
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 0 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 1 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 2 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: SYTUI_C_ABI_MINOR + 1 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR + 1, minor: SYTUI_C_ABI_MINOR },
    ] {
        output = SytuiVersion::default();
        // SAFETY: Both output pointers refer to writable local storage.
        assert_eq!(
            unsafe { sytui_abi_negotiate(requested, &mut output, &mut error) },
            SYTUI_STATUS_INCOMPATIBLE_VERSION
        );
        assert_eq!(output, SytuiVersion::default());
        assert_eq!(error.code, SYTUI_STATUS_INCOMPATIBLE_VERSION);
    }

    for requested in [
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 0 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 1 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: 2 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR, minor: SYTUI_C_ABI_MINOR + 1 },
        SytuiVersion { major: SYTUI_C_ABI_MAJOR + 1, minor: SYTUI_C_ABI_MINOR },
    ] {
        let mut runtime: *mut sytui_cabi::SytuiRuntime = std::ptr::null_mut();
        // SAFETY: The output and error pointers refer to writable local
        // storage, and the rejected version prevents allocation.
        assert_eq!(
            unsafe { sytui_runtime_create(requested, &mut runtime, &mut error) },
            SYTUI_STATUS_INCOMPATIBLE_VERSION
        );
        assert!(runtime.is_null());
    }

    let mut runtime: *mut sytui_cabi::SytuiRuntime = std::ptr::null_mut();
    // SAFETY: The output and error pointers refer to writable local storage.
    assert_eq!(
        unsafe { sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error) },
        SYTUI_STATUS_OK
    );
    assert!(!runtime.is_null());
    // SAFETY: The slot contains the owner returned by the preceding create.
    assert_eq!(unsafe { sytui_runtime_release(&mut runtime, &mut error) }, SYTUI_STATUS_OK);
    assert!(runtime.is_null());
}
