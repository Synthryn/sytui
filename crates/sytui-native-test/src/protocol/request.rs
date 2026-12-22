mod bytes;
mod fields;
mod geometry;
mod operation;
mod scope;
mod validation;

#[cfg(test)]
pub(crate) use bytes::decode_base64;
pub(crate) use bytes::{base64_encoded_len, decode_bytes, encode_base64};
pub(crate) use fields::{
    check_dimensions, drain_limit, optional_bool_alias, string_field, u32_field, u32_field_or,
};
pub(crate) use geometry::{
    parse_context, parse_hit_test_capture_request, parse_hit_test_mask,
    parse_hit_test_release_request, parse_target,
};
pub(crate) use operation::parse_request;
pub(crate) use scope::{
    canonical_request_number, require_current_scope, same_target, validate_operation_scope,
    validate_request_scope,
};
