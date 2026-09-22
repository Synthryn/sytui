use super::*;

#[test]
fn inspection_error_codes_remain_stable() {
    assert_eq!(StyleInspectionErrorKind::InvalidInput.as_str(), "invalid-input");
    assert_eq!(StyleInspectionErrorKind::LimitExceeded.as_str(), "limit-exceeded");
    assert_eq!(
        StyleInspectionError::invalid("invalid projection").to_string(),
        "invalid projection"
    );
}
