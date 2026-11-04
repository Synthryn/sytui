use super::super::{Map, RequestError, Value};
use super::fields::string_field;

pub(crate) fn validate_semantic_aliases(
    op: &str,
    object: &Map<String, Value>,
) -> Result<(), RequestError> {
    validate_nested_object_aliases(object)?;
    reject_alias_group(
        object,
        &["sessionId", "session_id", "targetSessionId"],
        "request session ID",
    )?;
    reject_alias_group(
        object,
        &["sessionGeneration", "session_generation", "targetSessionGeneration"],
        "request session generation",
    )?;
    reject_alias_group(object, &["maximum", "max"], "maximum")?;
    reject_alias_group(object, &["kind", "targetKind"], "release kind")?;
    if matches!(op, "commit" | "commit.submit") {
        reject_alias_group(object, &["bytes", "mutation"], "commit bytes")?;
    }
    if matches!(op, "input" | "input.feed") {
        reject_alias_group(object, &["bytes", "input"], "input bytes")?;
    }
    let release_target = op == "release.target"
        || (op == "release"
            && string_field(object, "kind").or_else(|| string_field(object, "targetKind"))
                == Some("target"));
    if release_target {
        reject_alias_group(object, &["target", "placement"], "release target")?;
    }
    if let Some(Value::Array(masks)) = object.get("masks") {
        for mask in masks {
            if let Value::Object(mask) = mask {
                reject_alias_group(mask, &["region", "placement"], "mask region")?;
            }
        }
    }
    let mask_set =
        op == "mask.set" || (op == "mask" && string_field(object, "action") == Some("set"));
    if mask_set && !object.contains_key("masks") {
        reject_alias_group(object, &["region", "placement"], "mask region")?;
    }
    Ok(())
}

pub(crate) fn validate_nested_aliases(value: &Value) -> Result<(), RequestError> {
    match value {
        Value::Array(values) => {
            for value in values {
                validate_nested_aliases(value)?;
            }
        }
        Value::Object(object) => validate_nested_object_aliases(object)?,
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
    Ok(())
}

pub(crate) fn validate_nested_object_aliases(
    object: &Map<String, Value>,
) -> Result<(), RequestError> {
    for (names, label) in [
        (&["sessionId", "session_id"][..], "session ID"),
        (&["sessionGeneration", "session_generation"][..], "session generation"),
        (&["nativeNode", "native_node"][..], "native node"),
        (&["publicNode", "public_node"][..], "public node"),
        (&["sceneRevision", "scene_revision"][..], "scene revision"),
        (&["rootEpoch", "root_epoch"][..], "root epoch"),
        (&["targetBindings", "target_bindings"][..], "target bindings"),
        (&["colorDepth", "color_depth"][..], "color depth"),
        (&["noColor", "no_color"][..], "no-color flag"),
        (&["unicodeProfile", "unicode_profile"][..], "Unicode profile"),
        (&["fullFrame", "full_frame"][..], "full-frame flag"),
        (&["recoveryOfTransaction", "recovery_of_transaction"][..], "recovery transaction"),
        (&["revealFocus", "reveal_focus"][..], "reveal-focus flag"),
    ] {
        reject_alias_group(object, names, label)?;
    }
    if object.contains_key("session") {
        reject_alias_group(object, &["session", "sessionId", "session_id"], "target session")?;
    }
    for nested in object.values() {
        validate_nested_aliases(nested)?;
    }
    Ok(())
}

pub(crate) fn reject_alias_group(
    object: &Map<String, Value>,
    names: &[&str],
    label: &str,
) -> Result<(), RequestError> {
    if names.iter().filter(|name| object.contains_key(**name)).count() > 1 {
        return Err(RequestError::invalid(format!("{label} aliases are mutually exclusive")));
    }
    Ok(())
}

pub(crate) fn is_known_request_field(value: &str) -> bool {
    matches!(
        value,
        "action"
            | "bytes"
            | "mutation"
            | "context"
            | "awaitCompletion"
            | "await_completion"
            | "compactEvidence"
            | "compact_evidence"
            | "input"
            | "maximum"
            | "max"
            | "cursor"
            | "acknowledge"
            | "columns"
            | "rows"
            | "column"
            | "row"
            | "signal"
            | "phase"
            | "preedit"
            | "generation"
            | "pointerId"
            | "kind"
            | "targetKind"
            | "target"
            | "targetBindings"
            | "target_bindings"
            | "placement"
            | "mask"
            | "masks"
            | "sessionId"
            | "session_id"
            | "sessionGeneration"
            | "session_generation"
            | "targetSessionId"
            | "targetSessionGeneration"
            | "transaction"
            | "sceneRevision"
            | "rootEpoch"
            | "geometryHash"
            | "index"
            | "region"
            | "data"
            | "depth"
            | "shapeGeneration"
            | "session"
            | "bounds"
    )
}

pub(crate) fn is_envelope_field(value: &str) -> bool {
    matches!(
        value,
        "requestId"
            | "request_id"
            | "op"
            | "operation"
            | "protocol"
            | "protocolRevision"
            | "protocol_revision"
            | "buildDigest"
            | "build_digest"
            | "payload"
            | "args"
    )
}
