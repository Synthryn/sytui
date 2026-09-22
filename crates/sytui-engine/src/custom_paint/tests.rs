use super::*;

use sytui_protocol::Revision;

use crate::{PaintColor, PaintPoint, PaintRect};

fn registration(fallback: CustomPaintFallback) -> CustomPaintRegistration {
    CustomPaintRegistration::new(
        "charts.sparkline",
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayloadKind::Path,
        fallback,
    )
    .expect("registration")
}

fn semantics() -> CustomPaintSemantics {
    CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "sparkline")
        .expect("semantics")
}

fn geometry() -> CustomPaintGeometry {
    CustomPaintGeometry::from_bounds(PaintRect::new(0, 0, 8, 4))
}

fn payload() -> CustomPaintPayload {
    CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 2)),
            CustomPaintPathCommand::LineTo(PaintPoint::new(4, 0)),
        ],
        fill: PaintColor::rgb(1, 2, 3),
    }
}

#[test]
fn aggregate_usage_overflow_is_rejected_without_wraparound() {
    let mut registry = CustomPaintRegistry::new();
    registry
        .register(registration(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
            PaintColor::rgb(1, 2, 3),
        ))))
        .expect("registration");
    let node = registry
        .instantiate(
            "charts.sparkline",
            CURRENT_CUSTOM_PAINT_REVISION,
            payload(),
            geometry(),
            semantics(),
        )
        .expect("node");
    let usage = CustomPaintUsage { payload_bytes: usize::MAX, ..CustomPaintUsage::default() };
    assert_eq!(
        usage.add_node(&node).expect_err("aggregate overflow").kind(),
        CustomPaintErrorKind::ArithmeticOverflow
    );
}

#[test]
fn registry_requires_current_version_and_rejects_unknown_nodes() {
    let mut registry = CustomPaintRegistry::new();
    let future = CustomPaintRegistration::new(
        "future",
        Revision::new(0, 2),
        CustomPaintPayloadKind::Solid,
        CustomPaintFallback::unsupported(CustomPaintCapability::KittyGraphics),
    )
    .expect("descriptor can be built before admission");
    assert_eq!(
        registry.register(future).expect_err("future revision").kind(),
        CustomPaintErrorKind::IncompatibleRevision
    );

    let descriptor = registration(CustomPaintFallback::cell(CustomPaintCellFallback::solid(
        PaintColor::rgb(1, 2, 3),
    )));
    let unregistered = CustomPaintNode::new(descriptor.clone(), payload(), geometry(), semantics())
        .expect("shape is locally valid");
    assert_eq!(
        unregistered.validate().expect_err("registry marker is required").kind(),
        CustomPaintErrorKind::UnknownRegistration
    );
    registry.register(descriptor).expect("registration");
    assert_eq!(
        registry
            .node(
                "missing",
                CURRENT_CUSTOM_PAINT_REVISION,
                payload(),
                PaintRect::new(0, 0, 8, 4),
                None,
                PaintRect::new(0, 0, 8, 4),
                semantics(),
            )
            .expect_err("unknown identity")
            .kind(),
        CustomPaintErrorKind::UnknownRegistration
    );
}

#[test]
fn geometry_damage_must_cover_clipped_output() {
    let error = CustomPaintGeometry::new(
        PaintRect::new(0, 0, 8, 4),
        Some(PaintRect::new(2, 1, 4, 2)),
        PaintRect::new(0, 0, 2, 1),
    )
    .validate()
    .expect_err("damage under-reports output");
    assert_eq!(error.kind(), CustomPaintErrorKind::InvalidDamage);
}

#[test]
fn payload_schema_and_path_bounds_are_checked() {
    let error = CustomPaintPayload::Text { text: String::from("text") }
        .validate(CustomPaintPayloadKind::Path, PaintRect::new(0, 0, 8, 4))
        .expect_err("schema mismatch");
    assert_eq!(error.kind(), CustomPaintErrorKind::InvalidPayload);

    let error = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(PaintPoint::new(0, 0)),
            CustomPaintPathCommand::LineTo(PaintPoint::new(9, 0)),
        ],
        fill: PaintColor::default(),
    }
    .validate(CustomPaintPayloadKind::Path, PaintRect::new(0, 0, 8, 4))
    .expect_err("path escapes bounds");
    assert_eq!(error.kind(), CustomPaintErrorKind::InvalidPayload);
}
