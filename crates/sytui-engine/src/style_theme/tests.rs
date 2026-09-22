use super::*;
use crate::StyleValue;

#[test]
fn theme_text_value_bound_remains_inclusive() {
    let valid = StyleTokenValue::literal(StyleValue::Text("x".repeat(MAX_STYLE_THEME_VALUE_BYTES)));
    assert!(valid.is_ok());

    let oversized =
        StyleTokenValue::literal(StyleValue::Text("x".repeat(MAX_STYLE_THEME_VALUE_BYTES + 1)));
    assert!(oversized.is_err());
}
