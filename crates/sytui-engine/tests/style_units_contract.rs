#![expect(
    clippy::expect_used,
    reason = "Contract fixtures fail immediately when their observed metrics are malformed."
)]

use sytui_engine::{
    LayoutLength, LayoutSize, LayoutViewport, MAX_LAYOUT_DIMENSION, MAX_STYLE_UNIT_DEPTH,
    PixelDimensions, ResolvedStyleLength, StyleLength, StyleResolutionContext,
    StyleResolutionTarget, StyleUnitAxis, StyleUnitErrorKind, StyleUnresolved,
};

fn metrics(width: u32, height: u32) -> PixelDimensions {
    PixelDimensions::try_new(width, height).expect("pixel metrics should be positive")
}

fn context() -> StyleResolutionContext {
    StyleResolutionContext::with_sizes(
        LayoutSize { width: 20, height: 10 },
        LayoutViewport { columns: 80, rows: 24 },
    )
    .with_pixel_metrics(metrics(8, 16))
}

#[test]
fn canonical_layout_lengths_are_reused_without_reencoding() {
    let value = StyleLength::from_layout(LayoutLength::percent(12_500));

    assert_eq!(value.layout_length(), Some(LayoutLength::percent(12_500)));
    assert!(value.is_context_dependent());
    assert_eq!(StyleLength::cells(3).layout_length(), Some(LayoutLength::fixed(3)));
}

#[test]
fn percentages_use_deterministic_half_even_cell_snapping() {
    let value = StyleLength::percent(3_500);
    let containing = context().with_containing(LayoutSize { width: 10, height: 10 });

    assert_eq!(
        value
            .resolve(&containing, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("percentage should resolve"),
        ResolvedStyleLength::Cells(4),
    );
    assert_eq!(
        StyleLength::percent(2_500)
            .resolve(&containing, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("percentage should resolve"),
        ResolvedStyleLength::Cells(2),
    );
    assert_eq!(
        value
            .resolve(&containing, StyleUnitAxis::Width, StyleResolutionTarget::Native)
            .expect("percentage should resolve"),
        ResolvedStyleLength::Pixels(28),
    );
}

#[test]
fn logical_pixels_require_metrics_for_cells_and_preserve_native_pixels() {
    let value = StyleLength::pixel_logical(12);

    assert_eq!(
        value
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("pixel value should resolve"),
        ResolvedStyleLength::Cells(2),
    );
    assert_eq!(
        value
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Native)
            .expect("pixel value should resolve"),
        ResolvedStyleLength::Pixels(12),
    );
    assert_eq!(
        value
            .resolve(
                &StyleResolutionContext::new(LayoutViewport { columns: 80, rows: 24 }),
                StyleUnitAxis::Width,
                StyleResolutionTarget::Cell,
            )
            .expect("missing metrics should remain explicit"),
        ResolvedStyleLength::Unresolved(StyleUnresolved::MissingPixelMetrics),
    );
}

#[test]
fn viewport_and_container_units_follow_nested_and_resized_contexts() {
    let viewport = StyleLength::viewport_width(5_000);
    let container = StyleLength::container_width(5_000);

    assert_eq!(
        viewport
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("viewport unit should resolve"),
        ResolvedStyleLength::Cells(40),
    );
    assert_eq!(
        container
            .resolve(
                &context().with_container(LayoutSize { width: 20, height: 8 }),
                StyleUnitAxis::Width,
                StyleResolutionTarget::Cell,
            )
            .expect("container unit should resolve"),
        ResolvedStyleLength::Cells(10),
    );
    assert_eq!(
        container
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("missing container should remain explicit"),
        ResolvedStyleLength::Unresolved(StyleUnresolved::MissingContainer),
    );

    let resized = StyleResolutionContext::with_sizes(
        LayoutSize { width: 25, height: 10 },
        LayoutViewport { columns: 100, rows: 24 },
    );
    assert_eq!(
        viewport
            .resolve(&resized, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("resized viewport should resolve"),
        ResolvedStyleLength::Cells(50),
    );
}

#[test]
fn auto_and_flex_are_explicit_when_layout_measurement_is_not_available() {
    assert_eq!(
        StyleLength::auto()
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("auto should remain a valid unresolved value"),
        ResolvedStyleLength::Unresolved(StyleUnresolved::MissingIntrinsic),
    );
    assert_eq!(
        StyleLength::auto()
            .resolve(
                &context().with_intrinsic(LayoutSize { width: 7, height: 2 }),
                StyleUnitAxis::Width,
                StyleResolutionTarget::Cell,
            )
            .expect("intrinsic auto should resolve"),
        ResolvedStyleLength::Cells(7),
    );
    assert_eq!(
        StyleLength::fraction(2)
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("flex should remain a valid unresolved value"),
        ResolvedStyleLength::Unresolved(StyleUnresolved::Flexible),
    );
}

#[test]
fn minmax_clamps_to_the_containing_extent_and_rejects_reversed_bounds() {
    let bounded = StyleLength::minmax(StyleLength::cells(4), StyleLength::cells(8));
    assert_eq!(
        bounded
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("minmax should resolve"),
        ResolvedStyleLength::Cells(8),
    );

    let reversed = StyleLength::minmax(StyleLength::cells(9), StyleLength::cells(8));
    let error = reversed
        .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
        .expect_err("reversed minmax should fail");
    assert_eq!(error.kind(), StyleUnitErrorKind::InvalidValue);

    let clamped = StyleLength::percent(10_000)
        .resolve_bounded(
            &context(),
            StyleUnitAxis::Width,
            StyleResolutionTarget::Cell,
            Some(&StyleLength::cells(3)),
            Some(&StyleLength::cells(10)),
        )
        .expect("typed bounds should resolve");
    assert_eq!(clamped, ResolvedStyleLength::Cells(10));
}

#[test]
fn invalid_values_and_checked_overflow_fail_before_lowering() {
    assert_eq!(
        StyleLength::try_cells(-1).expect_err("negative cells should fail").kind(),
        StyleUnitErrorKind::InvalidValue,
    );
    assert_eq!(
        StyleLength::try_percent(-1).expect_err("negative percentages should fail").kind(),
        StyleUnitErrorKind::InvalidValue,
    );
    assert_eq!(
        StyleLength::try_pixel_logical(-1).expect_err("negative pixels should fail").kind(),
        StyleUnitErrorKind::InvalidValue,
    );

    let overflow = StyleLength::cells(MAX_LAYOUT_DIMENSION)
        .resolve(
            &StyleResolutionContext::new(LayoutViewport { columns: 1, rows: 1 })
                .with_pixel_metrics(metrics(u32::MAX, 1)),
            StyleUnitAxis::Width,
            StyleResolutionTarget::Native,
        )
        .expect_err("native multiplication should be checked");
    assert_eq!(overflow.kind(), StyleUnitErrorKind::ArithmeticOverflow);
}

#[test]
fn nested_ranges_are_bounded_and_unsupported_names_are_explicit() {
    let mut value = StyleLength::cells(1);
    for _ in 0..=MAX_STYLE_UNIT_DEPTH {
        value = StyleLength::minmax(StyleLength::cells(0), value);
    }
    assert_eq!(
        value.validate().expect_err("nested ranges should be bounded").kind(),
        StyleUnitErrorKind::LimitExceeded,
    );
    assert_eq!(
        sytui_engine::StyleUnitError::unsupported("rem").kind(),
        StyleUnitErrorKind::UnsupportedUnit,
    );
}
