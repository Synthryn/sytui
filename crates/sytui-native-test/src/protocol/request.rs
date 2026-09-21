use super::{
    HELPER_PROTOCOL_MAJOR, HELPER_PROTOCOL_MINOR, HELPER_PROTOCOL_NAME, MAX_DRAIN, MAX_FRAME_CELLS,
    MAX_FRAME_DIMENSION, MAX_MASK_BYTES, MAX_MASKS, MAX_REQUEST_BYTES, MAX_REQUEST_ID_BYTES, Map,
    NativeCommitContext, NativeGeometryMask, NativeGeometryRect, NativeGeometryTarget,
    NativeHitTestCaptureRequest, NativeHitTestMask, NativeHitTestReleaseRequest,
    NativeTargetBinding, Request, RequestError, Server, Value,
};

pub(crate) fn parse_request(value: Value, build_digest: &str) -> Result<Request, RequestError> {
    let Value::Object(mut object) = value else {
        return Err(RequestError::invalid("request must be a JSON object"));
    };
    let id = take_string(
        &mut object,
        &["requestId", "request_id"],
        "requestId",
        MAX_REQUEST_ID_BYTES,
        false,
    )?;
    let op = take_string(&mut object, &["op", "operation"], "op", 64, false)?;
    let protocol = object
        .remove("protocol")
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| RequestError::invalid("request protocol is required"))?;
    if protocol != HELPER_PROTOCOL_NAME {
        return Err(RequestError::invalid("request protocol is unsupported"));
    }
    let revision =
        take_alias(&mut object, &["protocolRevision", "protocol_revision"], "protocolRevision")?
            .ok_or_else(|| RequestError::invalid("request protocol revision is required"))?;
    validate_revision(&revision)?;
    let request_build_digest =
        take_alias(&mut object, &["buildDigest", "build_digest"], "buildDigest")?
            .and_then(|value| value.as_str().map(str::to_owned))
            .ok_or_else(|| RequestError::invalid("request build digest is required"))?;
    if request_build_digest != build_digest {
        return Err(RequestError::invalid("request build digest does not match helper build"));
    }
    if let Some(payload) = take_alias(&mut object, &["payload", "args"], "payload")? {
        let Value::Object(payload) = payload else {
            return Err(RequestError::invalid("request payload must be a JSON object"));
        };
        for (key, value) in payload {
            if is_envelope_field(&key) {
                return Err(RequestError::invalid(format!(
                    "request envelope field {key} is not permitted in payload"
                )));
            }
            if object.insert(key.clone(), value).is_some() {
                return Err(RequestError::invalid(format!("request field {key} is duplicated")));
            }
        }
    }
    for key in object.keys() {
        if !is_known_request_field(key) {
            return Err(RequestError::invalid(format!("request field {key} is unsupported")));
        }
    }
    let op = normalize_op(&op);
    validate_semantic_aliases(&op, &object)?;
    let op = resolve_operation(&op, &object)?;
    Ok(Request { id, op, value: object })
}

pub(crate) fn resolve_operation(
    op: &str,
    object: &Map<String, Value>,
) -> Result<String, RequestError> {
    let action = object
        .get("action")
        .map(|value| {
            value.as_str().ok_or_else(|| RequestError::invalid("operation action must be a string"))
        })
        .transpose()?;
    let canonical = match op {
        "lifecycle" => lifecycle_operation(action.unwrap_or("create"))?,
        "lifecycle.create" | "create" | "open" => {
            require_matching_action(action, &["create", "open", "start"], "lifecycle.create")?;
            "lifecycle.create"
        }
        "lifecycle.dispose" | "dispose" | "close" => {
            require_matching_action(action, &["dispose", "close", "stop"], "lifecycle.dispose")?;
            "lifecycle.dispose"
        }
        "session" => session_operation(action.unwrap_or("diagnostics"))?,
        "session.status" | "status" | "diagnostics" => {
            require_matching_action(action, &["diagnostics", "status"], "session.status")?;
            "session.status"
        }
        "session.observation" => {
            require_matching_action(action, &["observation", "terminal"], op)?;
            op
        }
        "session.snapshot" => {
            require_matching_action(action, &["snapshot", "authority"], op)?;
            op
        }
        "session.frame" => {
            require_matching_action(action, &["frame", "lastApplied", "last_applied"], op)?;
            op
        }
        "input" => input_operation(action.unwrap_or("feed"))?,
        "input.feed" => {
            require_matching_action(action, &["feed", "inject"], "input.feed")?;
            "input.feed"
        }
        "input.drain" | "input.resize" | "input.eof" | "input.signal" | "input.composition"
        | "input.advance" => {
            require_matching_action(action, &[op.trim_start_matches("input.")], op)?;
            op
        }
        "output" => output_operation(action.unwrap_or("drain"))?,
        "output.drain" | "output.peek" => {
            require_matching_action(action, &[op.trim_start_matches("output.")], op)?;
            op
        }
        "evidence" => evidence_operation(action.unwrap_or("snapshot"))?,
        "evidence.snapshot" => {
            require_matching_action(action, &["snapshot", "authority"], "evidence.snapshot")?;
            "evidence.snapshot"
        }
        "evidence.events" => {
            require_matching_action(action, &["events", "commits"], "evidence.events")?;
            "evidence.events"
        }
        "evidence.frame" => {
            require_matching_action(action, &["frame", "lastApplied"], "evidence.frame")?;
            "evidence.frame"
        }
        "evidence.hit" => {
            require_matching_action(action, &["hit", "hitTest"], "evidence.hit")?;
            "evidence.hit"
        }
        "evidence.diagnostics" => {
            require_matching_action(action, &["diagnostics"], op)?;
            op
        }
        "evidence.receipt" => {
            require_matching_action(action, &["receipt", "readiness"], op)?;
            op
        }
        "mask" => mask_operation(action.unwrap_or("list"))?,
        "mask.list" => {
            require_matching_action(action, &["list", "get"], "mask.list")?;
            "mask.list"
        }
        "mask.set" => {
            require_matching_action(action, &["set"], "mask.set")?;
            "mask.set"
        }
        "release" | "release.target" | "release.session" | "release.pointer" => {
            if action.is_some() {
                return Err(RequestError::invalid("release operations do not accept action"));
            }
            release_operation(op, object)?
        }
        "commit" | "commit.submit" => {
            reject_operation_action(action, "commit.submit")?;
            "commit.submit"
        }
        "capture" | "capture.pointer" => {
            reject_operation_action(action, op)?;
            op
        }
        _ => op,
    };
    Ok(canonical.to_owned())
}

pub(crate) fn require_matching_action(
    action: Option<&str>,
    allowed: &[&str],
    operation: &str,
) -> Result<(), RequestError> {
    if action.is_some_and(|action| !allowed.contains(&action)) {
        return Err(RequestError::invalid(format!("operation action conflicts with {operation}")));
    }
    Ok(())
}

pub(crate) fn reject_operation_action(
    action: Option<&str>,
    operation: &str,
) -> Result<(), RequestError> {
    if action.is_some() {
        return Err(RequestError::invalid(format!("{operation} does not accept action")));
    }
    Ok(())
}

pub(crate) fn lifecycle_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "create" | "open" | "start" => Ok("lifecycle.create"),
        "dispose" | "close" | "stop" => Ok("lifecycle.dispose"),
        _ => Err(RequestError::invalid("lifecycle action is unsupported")),
    }
}

pub(crate) fn session_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "diagnostics" | "status" => Ok("session.status"),
        "observation" | "terminal" => Ok("session.observation"),
        "snapshot" | "authority" => Ok("session.snapshot"),
        "lastApplied" | "last_applied" | "frame" => Ok("session.frame"),
        _ => Err(RequestError::invalid("session action is unsupported")),
    }
}

pub(crate) fn input_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "feed" | "inject" => Ok("input.feed"),
        "drain" => Ok("input.drain"),
        "resize" => Ok("input.resize"),
        "eof" => Ok("input.eof"),
        "signal" => Ok("input.signal"),
        "composition" => Ok("input.composition"),
        "advance" => Ok("input.advance"),
        _ => Err(RequestError::invalid("input action is unsupported")),
    }
}

pub(crate) fn output_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "drain" => Ok("output.drain"),
        "peek" => Ok("output.peek"),
        _ => Err(RequestError::invalid("output action is unsupported")),
    }
}

pub(crate) fn evidence_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "snapshot" | "authority" => Ok("evidence.snapshot"),
        "events" | "commits" => Ok("evidence.events"),
        "frame" | "lastApplied" => Ok("evidence.frame"),
        "hit" | "hitTest" => Ok("evidence.hit"),
        "diagnostics" => Ok("evidence.diagnostics"),
        "receipt" | "readiness" => Ok("evidence.receipt"),
        _ => Err(RequestError::invalid("evidence action is unsupported")),
    }
}

pub(crate) fn mask_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "list" | "get" => Ok("mask.list"),
        "set" => Ok("mask.set"),
        _ => Err(RequestError::invalid("mask action is unsupported")),
    }
}

pub(crate) fn release_operation<'a>(
    op: &'a str,
    object: &Map<String, Value>,
) -> Result<&'a str, RequestError> {
    let kind = object
        .get("kind")
        .or_else(|| object.get("targetKind"))
        .map(|value| {
            value.as_str().ok_or_else(|| RequestError::invalid("release kind must be a string"))
        })
        .transpose()?;
    let canonical = match op {
        "release" => match kind {
            Some("target") => "release.target",
            Some("session") => "release.session",
            Some("pointer") => "release.pointer",
            Some(_) => return Err(RequestError::invalid("release kind is unsupported")),
            None => return Err(RequestError::invalid("release kind is required")),
        },
        "release.target" => "release.target",
        "release.session" => "release.session",
        "release.pointer" => "release.pointer",
        _ => return Err(RequestError::invalid("release operation is unsupported")),
    };
    if kind.is_some_and(|kind| !canonical.ends_with(kind)) {
        return Err(RequestError::invalid("release kind conflicts with the requested operation"));
    }
    Ok(canonical)
}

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

pub(crate) fn take_alias(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
) -> Result<Option<Value>, RequestError> {
    let present = names.iter().filter(|name| object.contains_key(**name)).count();
    if present > 1 {
        return Err(RequestError::invalid(format!(
            "request {label} aliases are mutually exclusive"
        )));
    }
    Ok(names.iter().find_map(|name| object.remove(*name)))
}

pub(crate) fn validate_request_scope(
    server: &Server,
    request: &Request,
) -> Result<(), RequestError> {
    let expected = server.session_generation.to_string();
    for key in [
        "sessionId",
        "session_id",
        "sessionGeneration",
        "session_generation",
        "targetSessionId",
        "targetSessionGeneration",
    ] {
        if let Some(value) = request.value.get(key) {
            let Some(value) = value.as_str() else {
                return Err(RequestError::invalid(format!("{key} must be a string")));
            };
            if server.session.is_none() || value != expected {
                return Err(RequestError::invalid("request targets a stale or foreign session"));
            }
        }
    }
    Ok(())
}

pub(crate) fn require_current_scope(
    server: &Server,
    request: &Request,
) -> Result<(), RequestError> {
    if server.session.is_none() {
        return Err(RequestError::state("operation requires an active session"));
    }
    let expected = server.session_generation.to_string();
    for key in ["sessionId", "sessionGeneration"] {
        if request.value.get(key).and_then(Value::as_str) != Some(expected.as_str()) {
            return Err(RequestError::invalid("operation requires the current session scope"));
        }
    }
    Ok(())
}

pub(crate) fn validate_operation_scope(
    server: &Server,
    request: &Request,
) -> Result<(), RequestError> {
    if matches!(request.op.as_str(), "lifecycle" | "lifecycle.create" | "create" | "open") {
        return Ok(());
    }
    require_current_scope(server, request)
}

pub(crate) fn same_target(left: &NativeGeometryTarget, right: &NativeGeometryTarget) -> bool {
    left.node == right.node
        && left.generation == right.generation
        && left.native_node == right.native_node
}

pub(crate) fn canonical_request_number(value: &str) -> Option<u64> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    value.parse().ok()
}

pub(crate) fn normalize_op(op: &str) -> String {
    op.trim().replace('_', ".").to_ascii_lowercase()
}

pub(crate) fn validate_revision(value: &Value) -> Result<(), RequestError> {
    let (major, minor) = match value {
        Value::String(version) => {
            let mut parts = version.split('.');
            let major = parts.next().and_then(|value| value.parse::<u16>().ok());
            let minor = parts.next().and_then(|value| value.parse::<u16>().ok());
            if parts.next().is_some() { (None, None) } else { (major, minor) }
        }
        Value::Object(object) => (
            object.get("major").and_then(Value::as_u64).and_then(|value| u16::try_from(value).ok()),
            object.get("minor").and_then(Value::as_u64).and_then(|value| u16::try_from(value).ok()),
        ),
        _ => (None, None),
    };
    if major != Some(HELPER_PROTOCOL_MAJOR) || minor != Some(HELPER_PROTOCOL_MINOR) {
        return Err(RequestError::invalid("request protocol revision is incompatible"));
    }
    Ok(())
}

pub(crate) fn parse_context(value: &Value) -> Result<NativeCommitContext, RequestError> {
    let Value::Object(object) = value else {
        return Err(RequestError::invalid("commit context must be an object"));
    };
    let columns = u32_field(object, "columns")?;
    let rows = u32_field(object, "rows")?;
    check_dimensions(columns, rows)?;
    Ok(NativeCommitContext {
        session_generation: string_field(object, "sessionGeneration")
            .or_else(|| string_field(object, "session_generation"))
            .unwrap_or("1")
            .to_owned(),
        scene_revision: string_field(object, "sceneRevision")
            .or_else(|| string_field(object, "scene_revision"))
            .unwrap_or("0")
            .to_owned(),
        root_epoch: string_field(object, "rootEpoch")
            .or_else(|| string_field(object, "root_epoch"))
            .unwrap_or("0")
            .to_owned(),
        columns,
        rows,
        frame: optional_string(object, "frame")?,
        target_bindings: parse_target_bindings(
            object.get("targetBindings").or_else(|| object.get("target_bindings")),
        )?,
        overlays: None,
        color_depth: optional_string_alias(object, "colorDepth", "color_depth")?,
        no_color: optional_bool_alias(object, "noColor", "no_color")?,
        profile: None,
        unicode_profile: optional_string_alias(object, "unicodeProfile", "unicode_profile")?,
        capability_snapshot: None,
        style_states: None,
        selection: None,
        reduced_motion: None,
        modes: None,
        full_frame: optional_bool_alias(object, "fullFrame", "full_frame")?,
        recovery_of_transaction: optional_string_alias(
            object,
            "recoveryOfTransaction",
            "recovery_of_transaction",
        )?,
    })
}

pub(crate) fn parse_target_bindings(
    value: Option<&Value>,
) -> Result<Option<Vec<NativeTargetBinding>>, RequestError> {
    let Some(value) = value else { return Ok(None) };
    let Value::Array(values) = value else {
        return Err(RequestError::invalid("targetBindings must be an array"));
    };
    if values.len() > MAX_MASKS {
        return Err(RequestError::invalid("targetBindings exceed their count limit"));
    }
    values
        .iter()
        .map(|value| {
            let Value::Object(binding) = value else {
                return Err(RequestError::invalid("target binding must be an object"));
            };
            Ok(NativeTargetBinding {
                public_node: required_string_alias(binding, "publicNode", "public_node")?,
                native_node: required_string_alias(binding, "nativeNode", "native_node")?,
                generation: required_string(binding, "generation")?,
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

pub(crate) fn parse_target(value: &Value) -> Result<NativeGeometryTarget, RequestError> {
    let Value::Object(object) = value else {
        return Err(RequestError::invalid("target must be an object"));
    };
    for key in ["session", "sessionId", "session_id"] {
        if let Some(value) = object.get(key) {
            if value.as_str() != Some("1") {
                return Err(RequestError::invalid("target belongs to another session"));
            }
        }
    }
    Ok(NativeGeometryTarget {
        node: required_string(object, "node")?,
        generation: required_string(object, "generation")?,
        native_node: required_string_alias(object, "nativeNode", "native_node")?,
    })
}

pub(crate) fn parse_hit_test_mask(
    object: &Map<String, Value>,
) -> Result<NativeHitTestMask, RequestError> {
    let bounds =
        object.get("bounds").ok_or_else(|| RequestError::invalid("mask bounds are missing"))?;
    let Value::Object(bounds) = bounds else {
        return Err(RequestError::invalid("mask bounds must be an object"));
    };
    let mask = NativeGeometryMask {
        bounds: NativeGeometryRect {
            column: i32::try_from(
                bounds
                    .get("column")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| RequestError::invalid("mask column is invalid"))?,
            )
            .map_err(|_| RequestError::invalid("mask column is out of range"))?,
            row: i32::try_from(
                bounds
                    .get("row")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| RequestError::invalid("mask row is invalid"))?,
            )
            .map_err(|_| RequestError::invalid("mask row is out of range"))?,
            width: u32_field(bounds, "width")?,
            height: u32_field(bounds, "height")?,
        },
        depth: u32_field(object, "depth")?,
        shape_generation: required_string(object, "shapeGeneration")?,
        data: decode_bytes(
            object.get("data").ok_or_else(|| RequestError::invalid("mask data is missing"))?,
            MAX_MASK_BYTES,
        )?,
    };
    let region = parse_target(
        object
            .get("region")
            .or_else(|| object.get("placement"))
            .ok_or_else(|| RequestError::invalid("mask region is missing"))?,
    )?;
    let target = parse_target(
        object.get("target").ok_or_else(|| RequestError::invalid("mask target is missing"))?,
    )?;
    Ok(NativeHitTestMask {
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        region,
        target,
        mask,
    })
}

pub(crate) fn parse_hit_test_capture_request(
    object: &Map<String, Value>,
) -> Result<NativeHitTestCaptureRequest, RequestError> {
    Ok(NativeHitTestCaptureRequest {
        pointer_id: required_pointer_id(object)?,
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        placement: parse_target(
            object
                .get("placement")
                .ok_or_else(|| RequestError::invalid("pointer capture placement is missing"))?,
        )?,
        target: parse_target(
            object
                .get("target")
                .ok_or_else(|| RequestError::invalid("pointer capture target is missing"))?,
        )?,
    })
}

pub(crate) fn parse_hit_test_release_request(
    object: &Map<String, Value>,
) -> Result<NativeHitTestReleaseRequest, RequestError> {
    Ok(NativeHitTestReleaseRequest {
        pointer_id: required_pointer_id(object)?,
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        placement: parse_target(
            object
                .get("placement")
                .ok_or_else(|| RequestError::invalid("pointer release placement is missing"))?,
        )?,
        target: parse_target(
            object
                .get("target")
                .ok_or_else(|| RequestError::invalid("pointer release target is missing"))?,
        )?,
    })
}

pub(crate) fn required_pointer_id(object: &Map<String, Value>) -> Result<String, RequestError> {
    let value = required_string(object, "pointerId")?;
    if value == "0" || value.parse::<u64>().is_err() || value.starts_with('0') {
        return Err(RequestError::invalid("pointerId must be a canonical non-zero uint64"));
    }
    Ok(value)
}

pub(crate) fn decode_bytes(value: &Value, maximum: usize) -> Result<Vec<u8>, RequestError> {
    let bytes = match value {
        Value::String(value) => {
            if value.len() > base64_encoded_len(maximum)? {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            decode_base64(value)?
        }
        Value::Array(values) => {
            if values.len() > maximum {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            values
                .iter()
                .map(|value| {
                    value.as_u64().and_then(|value| u8::try_from(value).ok()).ok_or_else(|| {
                        RequestError::invalid("byte array contains a non-byte value")
                    })
                })
                .collect::<Result<Vec<_>, _>>()?
        }
        _ => return Err(RequestError::invalid("bytes must be base64 text or an array of bytes")),
    };
    if bytes.len() > maximum {
        return Err(RequestError::invalid("byte payload exceeds its bound"));
    }
    Ok(bytes)
}

pub(crate) fn decode_base64(value: &str) -> Result<Vec<u8>, RequestError> {
    if value.len() > MAX_REQUEST_BYTES {
        return Err(RequestError::invalid("base64 payload exceeds its bound"));
    }
    let bytes = value.as_bytes();
    if bytes.len() % 4 != 0 {
        return Err(RequestError::invalid("base64 payload has invalid padding"));
    }
    let mut result = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut index = 0;
    while index < bytes.len() {
        let a = base64_value(bytes[index])?;
        let b = base64_value(bytes[index + 1])?;
        let third_padding = bytes[index + 2] == b'=';
        let fourth_padding = bytes[index + 3] == b'=';
        if third_padding && !fourth_padding {
            return Err(RequestError::invalid("base64 payload has invalid padding"));
        }
        if (third_padding || fourth_padding) && index + 4 != bytes.len() {
            return Err(RequestError::invalid("base64 padding is only permitted at the end"));
        }
        let c = if third_padding { 0 } else { base64_value(bytes[index + 2])? };
        let d = if fourth_padding { 0 } else { base64_value(bytes[index + 3])? };
        if third_padding && b & 0x0f != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        if fourth_padding && !third_padding && c & 0x03 != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        result.push((a << 2) | (b >> 4));
        if !third_padding {
            result.push((b << 4) | (c >> 2));
        }
        if !fourth_padding {
            result.push((c << 6) | d);
        }
        index += 4;
    }
    Ok(result)
}

pub(crate) fn base64_value(value: u8) -> Result<u8, RequestError> {
    match value {
        b'A'..=b'Z' => Ok(value - b'A'),
        b'a'..=b'z' => Ok(value - b'a' + 26),
        b'0'..=b'9' => Ok(value - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(RequestError::invalid("base64 payload contains an invalid character")),
    }
}

pub(crate) fn encode_base64(value: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let capacity = value.len().div_ceil(3).saturating_mul(4);
    let mut output = String::with_capacity(capacity);
    for chunk in value.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied();
        let third = chunk.get(2).copied();
        output.push(char::from(TABLE[usize::from(first >> 2)]));
        output.push(char::from(
            TABLE[usize::from(((first & 0x03) << 4) | (second.unwrap_or(0) >> 4))],
        ));
        output.push(second.map_or('=', |second| {
            char::from(TABLE[usize::from(((second & 0x0f) << 2) | (third.unwrap_or(0) >> 6))])
        }));
        output.push(third.map_or('=', |third| char::from(TABLE[usize::from(third & 0x3f)])));
    }
    output
}

pub(crate) fn base64_encoded_len(length: usize) -> Result<usize, RequestError> {
    length
        .checked_add(2)
        .map(|value| value / 3)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| RequestError::state("base64 output size overflowed"))
}

pub(crate) fn required_string(
    object: &Map<String, Value>,
    name: &str,
) -> Result<String, RequestError> {
    string_field(object, name)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
}
pub(crate) fn required_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<String, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
}
pub(crate) fn take_string(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
    maximum: usize,
    allow_empty: bool,
) -> Result<String, RequestError> {
    let value = take_alias(object, names, label)?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| RequestError::invalid(format!("{label} must be a string")))?;
    if (!allow_empty && value.is_empty())
        || value.len() > maximum
        || value.chars().any(char::is_control)
    {
        return Err(RequestError::invalid(format!("{label} is outside its bound")));
    }
    Ok(value)
}
pub(crate) fn string_field<'a>(object: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    object.get(name).and_then(Value::as_str)
}
pub(crate) fn optional_string(
    object: &Map<String, Value>,
    name: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(name)
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
                .and_then(|value| {
                    if value.len() > 65_536 || value.chars().any(char::is_control) {
                        Err(RequestError::invalid(format!("{name} is outside its bound")))
                    } else {
                        Ok(value)
                    }
                })
        })
        .transpose()
}
pub(crate) fn optional_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
        })
        .transpose()
}
pub(crate) fn optional_bool_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<bool>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_bool()
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a boolean")))
        })
        .transpose()
}
pub(crate) fn u32_field(object: &Map<String, Value>, name: &str) -> Result<u32, RequestError> {
    object
        .get(name)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
}
pub(crate) fn u32_field_or(
    object: &Map<String, Value>,
    name: &str,
    fallback: u32,
) -> Result<u32, RequestError> {
    object.get(name).map_or(Ok(fallback), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
    })
}
pub(crate) fn drain_limit(value: Option<&Value>) -> Result<u32, RequestError> {
    let value = value.map_or(Ok(MAX_DRAIN), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid("drain maximum must be a uint32"))
    })?;
    if value > MAX_DRAIN {
        return Err(RequestError::invalid("drain maximum exceeds its bound"));
    }
    Ok(value)
}
pub(crate) fn check_dimensions(columns: u32, rows: u32) -> Result<(), RequestError> {
    if columns == 0 || rows == 0 || columns > MAX_FRAME_DIMENSION || rows > MAX_FRAME_DIMENSION {
        return Err(RequestError::invalid("frame dimensions exceed their bound"));
    }
    let cells = usize::try_from(columns)
        .ok()
        .and_then(|columns| usize::try_from(rows).ok().and_then(|rows| columns.checked_mul(rows)))
        .ok_or_else(|| RequestError::invalid("frame dimensions overflow"))?;
    if cells > MAX_FRAME_CELLS {
        return Err(RequestError::invalid("frame cell count exceeds its bound"));
    }
    Ok(())
}
