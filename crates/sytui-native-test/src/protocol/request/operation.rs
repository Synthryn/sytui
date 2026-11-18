//! Parsing of requests and resolution of the operation each one names.

use super::super::{HELPER_PROTOCOL_NAME, MAX_REQUEST_ID_BYTES, Map, Request, RequestError, Value};
use super::{
    fields::{take_alias, take_string},
    scope::{normalize_op, validate_revision},
    validation::{is_envelope_field, is_known_request_field, validate_semantic_aliases},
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
