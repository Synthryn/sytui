//! Parsing of geometry-related request fields: contexts, bindings, masks and pointer requests.

use super::super::{
    MAX_MASK_BYTES, MAX_MASKS, Map, NativeCommitContext, NativeGeometryMask, NativeGeometryRect,
    NativeGeometryTarget, NativeHitTestCaptureRequest, NativeHitTestMask,
    NativeHitTestReleaseRequest, NativeId, NativeTargetBinding, RequestError, Value,
};
use super::{
    bytes::decode_bytes,
    fields::{
        check_dimensions, optional_bool_alias, optional_string, optional_string_alias,
        required_string, required_string_alias, string_field, u32_field,
    },
};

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
        reveal_focus: optional_bool_alias(object, "revealFocus", "reveal_focus")?,
        scroll: None,
        dark: optional_bool_alias(object, "dark", "dark")?,
        hover_capable: optional_bool_alias(object, "hoverCapable", "hover_capable")?,
        delta: None,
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
        if let Some(value) = object.get(key)
            && value.as_str() != Some("1")
        {
            return Err(RequestError::invalid("target belongs to another session"));
        }
    }
    Ok(NativeGeometryTarget {
        node: geometry_id(&required_string(object, "node")?, "node")?,
        generation: geometry_id(&required_string(object, "generation")?, "generation")?,
        native_node: geometry_id(
            &required_string_alias(object, "nativeNode", "native_node")?,
            "nativeNode",
        )?,
    })
}

/// A geometry identity: the decimal text of an unsigned 64-bit integer.
fn geometry_id(text: &str, name: &str) -> Result<NativeId, RequestError> {
    text.parse::<u64>().map(NativeId).map_err(|error| {
        RequestError::invalid(format!("{name} must be an unsigned 64-bit integer string: {error}"))
    })
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
