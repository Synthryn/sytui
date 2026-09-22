use super::{
    model::{GridPlacementErrorKind, GridPlacementLine},
    validation::resolve_axis,
};

#[test]
fn zero_span_preserves_its_validation_error() {
    let error = resolve_axis(GridPlacementLine::Span(0), GridPlacementLine::Auto, 1, "row")
        .expect_err("zero span");

    assert_eq!(error.kind(), GridPlacementErrorKind::InvalidInput);
    assert_eq!(error.message(), "grid placement spans must be positive");
}
