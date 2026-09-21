mod bytes;
mod fields;
mod geometry;
mod operation;
mod scope;
mod validation;

#[cfg_attr(
    not(test),
    expect(
        unused_imports,
        reason = "Keep the crate-private request facade stable while the decoder is test-only."
    )
)]
pub(crate) use bytes::{base64_encoded_len, decode_base64, decode_bytes, encode_base64};
#[expect(
    unused_imports,
    reason = "Keep the crate-private request facade stable while implementations live in private domain modules."
)]
pub(crate) use fields::{
    check_dimensions, drain_limit, optional_bool_alias, optional_string, optional_string_alias,
    required_string, required_string_alias, string_field, take_alias, take_string, u32_field,
    u32_field_or,
};
#[expect(
    unused_imports,
    reason = "Keep the crate-private request facade stable while implementations live in private domain modules."
)]
pub(crate) use geometry::{
    parse_context, parse_hit_test_capture_request, parse_hit_test_mask,
    parse_hit_test_release_request, parse_target, parse_target_bindings, required_pointer_id,
};
#[expect(
    unused_imports,
    reason = "Keep the crate-private request facade stable while implementations live in private domain modules."
)]
pub(crate) use operation::{
    evidence_operation, input_operation, lifecycle_operation, mask_operation, output_operation,
    parse_request, reject_operation_action, release_operation, require_matching_action,
    resolve_operation, session_operation,
};
#[expect(
    unused_imports,
    reason = "Keep the crate-private request facade stable while implementations live in private domain modules."
)]
pub(crate) use scope::{
    canonical_request_number, normalize_op, require_current_scope, same_target,
    validate_operation_scope, validate_request_scope, validate_revision,
};
#[expect(
    unused_imports,
    reason = "Keep the crate-private request facade stable while implementations live in private domain modules."
)]
pub(crate) use validation::{
    is_envelope_field, is_known_request_field, reject_alias_group, validate_nested_aliases,
    validate_nested_object_aliases, validate_semantic_aliases,
};
