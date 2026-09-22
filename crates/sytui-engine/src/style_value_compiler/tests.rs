use super::{
    model::{MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, MAX_STYLE_VALUE_FUNCTION_DEPTH},
    parsing::{function_parts, split_arguments},
};

#[test]
fn function_parser_keeps_its_argument_and_nesting_bounds() {
    let arguments =
        (0..MAX_STYLE_VALUE_FUNCTION_ARGUMENTS).map(|_| "1").collect::<Vec<_>>().join(",");
    assert_eq!(
        split_arguments(&arguments).map(|values| values.len()),
        Ok(MAX_STYLE_VALUE_FUNCTION_ARGUMENTS)
    );
    assert!(split_arguments(&format!("{arguments},1")).is_err());

    let nested = format!(
        "min{}1{}",
        "(".repeat(MAX_STYLE_VALUE_FUNCTION_DEPTH),
        ")".repeat(MAX_STYLE_VALUE_FUNCTION_DEPTH)
    );
    assert!(function_parts(&nested).is_some());
    let too_deep = format!(
        "min{}1{}",
        "(".repeat(MAX_STYLE_VALUE_FUNCTION_DEPTH + 1),
        ")".repeat(MAX_STYLE_VALUE_FUNCTION_DEPTH + 1)
    );
    assert!(function_parts(&too_deep).is_none());
}
