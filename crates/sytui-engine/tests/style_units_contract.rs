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

#[test]
fn generated_nested_ranges_resolve_and_reject_reversed_bounds() {
    for depth in 0..=MAX_STYLE_UNIT_DEPTH {
        let mut value = StyleLength::cells(1);
        for _ in 0..depth {
            value = StyleLength::minmax(StyleLength::cells(0), value);
        }
        let resolved = value
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("bounded nested range should resolve");
        assert_eq!(resolved, ResolvedStyleLength::Cells(1));
    }

    for minimum in 1..=32 {
        let reversed =
            StyleLength::minmax(StyleLength::cells(minimum), StyleLength::cells(minimum - 1));
        let error = reversed
            .resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect_err("reversed generated bounds should fail");
        assert_eq!(error.kind(), StyleUnitErrorKind::InvalidValue);
    }
}

#[test]
fn generated_percentages_are_monotonic_and_stay_checked_at_extremes() {
    let mut previous = 0;
    for basis_points in (0..=MAX_LAYOUT_DIMENSION).step_by(257) {
        let value = StyleLength::percent(basis_points.min(100_000));
        let resolved = value
            .resolve(
                &context().with_containing(LayoutSize { width: 37, height: 10 }),
                StyleUnitAxis::Width,
                StyleResolutionTarget::Cell,
            )
            .expect("bounded percentage should resolve")
            .cells()
            .expect("cell target should produce cells");
        assert!(resolved >= previous, "percentage resolution must be monotonic");
        previous = resolved;
    }

    for basis_points in [0, 1, 10_000, 100_000] {
        let value = StyleLength::percent(basis_points);
        assert!(
            value.resolve(&context(), StyleUnitAxis::Width, StyleResolutionTarget::Cell).is_ok(),
            "canonical extreme percentage {basis_points} should remain admitted"
        );
    }

    let overflow = StyleLength::percent(100_000)
        .resolve(
            &StyleResolutionContext::new(LayoutViewport { columns: 1, rows: 1 })
                .with_containing(LayoutSize { width: MAX_LAYOUT_DIMENSION, height: 1 })
                .with_pixel_metrics(metrics(u32::MAX, 1)),
            StyleUnitAxis::Width,
            StyleResolutionTarget::Native,
        )
        .expect_err("extreme native percentage must not wrap");
    assert_eq!(overflow.kind(), StyleUnitErrorKind::ArithmeticOverflow);
}

#[test]
fn generated_pixel_metrics_cover_half_even_snapping_and_overflow() {
    for (pixels, expected_cells) in [(0, 0), (1, 0), (2, 1), (3, 2), (4, 2), (5, 2), (6, 3)] {
        let resolved = StyleLength::pixel_logical(pixels)
            .resolve(
                &StyleResolutionContext::new(LayoutViewport { columns: 8, rows: 4 })
                    .with_pixel_metrics(metrics(2, 2)),
                StyleUnitAxis::Width,
                StyleResolutionTarget::Cell,
            )
            .expect("pixel conversion should resolve")
            .cells()
            .expect("cell target should produce cells");
        assert_eq!(resolved, expected_cells, "unexpected half-even result for {pixels}px");
    }

    for metric in [1, 2, 17, u32::MAX] {
        let context = StyleResolutionContext::new(LayoutViewport { columns: 8, rows: 4 })
            .with_pixel_metrics(metrics(metric, 1));
        let result = StyleLength::cells(MAX_LAYOUT_DIMENSION).resolve(
            &context,
            StyleUnitAxis::Width,
            StyleResolutionTarget::Native,
        );
        if metric == u32::MAX {
            assert_eq!(
                result.expect_err("large native multiplication must overflow").kind(),
                StyleUnitErrorKind::ArithmeticOverflow
            );
        } else {
            assert!(result.is_ok(), "metric {metric} should remain checked and representable");
        }
    }
}

#[test]
fn generated_signed_inputs_reject_negative_and_oversized_values() {
    for value in [i64::MIN, -100, -1] {
        assert_eq!(
            StyleLength::try_cells(value).expect_err("negative cells must be rejected").kind(),
            StyleUnitErrorKind::InvalidValue
        );
        assert_eq!(
            StyleLength::try_percent(value)
                .expect_err("negative percentages must be rejected")
                .kind(),
            StyleUnitErrorKind::InvalidValue
        );
        assert_eq!(
            StyleLength::try_pixel_logical(value)
                .expect_err("negative pixels must be rejected")
                .kind(),
            StyleUnitErrorKind::InvalidValue
        );
        assert_eq!(
            StyleLength::try_fraction(value)
                .expect_err("negative fractions must be rejected")
                .kind(),
            StyleUnitErrorKind::InvalidValue
        );
    }

    assert_eq!(
        StyleLength::try_cells(i64::from(MAX_LAYOUT_DIMENSION) + 1)
            .expect_err("oversized cells must be rejected")
            .kind(),
        StyleUnitErrorKind::LimitExceeded
    );
    assert_eq!(
        StyleLength::try_percent(100_001)
            .expect_err("oversized percentages must be rejected")
            .kind(),
        StyleUnitErrorKind::LimitExceeded
    );
    assert_eq!(
        StyleLength::try_fraction(0).expect_err("zero fraction must be rejected").kind(),
        StyleUnitErrorKind::InvalidValue
    );
    assert_eq!(
        StyleLength::try_viewport(StyleUnitAxis::Width, -1)
            .expect_err("negative viewport percentage must be rejected")
            .kind(),
        StyleUnitErrorKind::InvalidValue
    );
    assert_eq!(
        StyleLength::try_container(StyleUnitAxis::Height, -1)
            .expect_err("negative container percentage must be rejected")
            .kind(),
        StyleUnitErrorKind::InvalidValue
    );
}

#[test]
fn generated_resizes_are_deterministic_and_missing_observations_fail_closed() {
    let viewport_unit = StyleLength::viewport_width(5_000);
    let container_unit = StyleLength::container_height(5_000);
    for columns in 1..=128 {
        let viewport = LayoutViewport { columns, rows: 24 };
        let context = StyleResolutionContext::new(viewport);
        let first = viewport_unit
            .resolve(&context, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("viewport resize should resolve");
        let second = viewport_unit
            .resolve(&context, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("same viewport should resolve deterministically");
        assert_eq!(first, second);

        let resized =
            StyleResolutionContext::new(LayoutViewport { columns: columns + 1, rows: 24 });
        let resized_value = viewport_unit
            .resolve(&resized, StyleUnitAxis::Width, StyleResolutionTarget::Cell)
            .expect("resized viewport should resolve");
        assert!(resized_value.cells().expect("cell result") >= first.cells().expect("cell result"));
    }

    for axis in [StyleUnitAxis::Width, StyleUnitAxis::Height] {
        assert_eq!(
            StyleLength::pixel_logical(8)
                .resolve(
                    &StyleResolutionContext::new(LayoutViewport { columns: 80, rows: 24 }),
                    axis,
                    StyleResolutionTarget::Cell,
                )
                .expect("missing pixel metrics should remain typed")
                .unresolved(),
            Some(StyleUnresolved::MissingPixelMetrics)
        );
        assert_eq!(
            container_unit
                .resolve(&context(), axis, StyleResolutionTarget::Cell,)
                .expect("missing container should remain typed")
                .unresolved(),
            Some(StyleUnresolved::MissingContainer)
        );
    }
}
