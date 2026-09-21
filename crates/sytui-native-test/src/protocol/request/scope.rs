use super::super::{
    HELPER_PROTOCOL_MAJOR, HELPER_PROTOCOL_MINOR, NativeGeometryTarget, Request, RequestError,
    Server, Value,
};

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
