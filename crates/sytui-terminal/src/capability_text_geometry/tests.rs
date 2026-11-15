use super::{
    CELL_DIMENSIONS_FEATURE, COLOR_DEPTH_FEATURE, CellDimensions, GeometryConfidence,
    NATIVE_TEXT_ALIGNMENT_FEATURE, TerminalTextGeometryCapabilities,
    TerminalTextGeometryDeclaration, TerminalTextGeometryObservation, WINDOW_PIXELS_FEATURE,
    WindowPixels,
};
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    TerminalColorDepth,
};

#[test]
fn declarations_and_observations_remain_separate() {
    let mut capabilities = TerminalTextGeometryCapabilities::new(4);
    capabilities.declare(TerminalTextGeometryDeclaration {
        color_depth: Some(TerminalColorDepth::TrueColor),
        synchronized_output: Some(false),
        cell_dimensions: Some(CellDimensions::new(8, 16)),
        window_pixels: Some(WindowPixels::new(800, 480)),
    });

    assert_eq!(capabilities.observed, TerminalTextGeometryObservation::default());
    assert_eq!(capabilities.geometry_confidence(), GeometryConfidence::Declared);
    assert!(!capabilities.supports_compositing());
    assert!(capabilities.supports_truecolor());
    assert_eq!(capabilities.synchronized_output(), Some(false));
}

#[test]
fn observed_geometry_enables_only_when_complete() {
    let mut capabilities = TerminalTextGeometryCapabilities::default();
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    assert_eq!(capabilities.geometry_confidence(), GeometryConfidence::Observed);
    assert!(!capabilities.supports_compositing());

    capabilities.observe_window_pixels(WindowPixels::new(800, 480));
    assert!(capabilities.supports_compositing());
}

#[test]
fn color_and_synchronization_are_independent() {
    let mut capabilities = TerminalTextGeometryCapabilities::default();
    capabilities.declare_color_depth(TerminalColorDepth::TrueColor);
    assert!(capabilities.supports_truecolor());
    assert_eq!(capabilities.ledger().get(COLOR_DEPTH_FEATURE).state, CapabilityEvidence::Supported);
    assert_eq!(capabilities.synchronized_output(), None);

    capabilities.observe_synchronized_output(false);
    assert!(capabilities.supports_truecolor());
    assert_eq!(capabilities.synchronized_updates(), Some(false));
}

#[test]
fn repeated_color_depth_conflicts_keep_ledger_and_accessor_conservative() {
    let mut capabilities = TerminalTextGeometryCapabilities::default();
    capabilities.observe_color_depth(TerminalColorDepth::TrueColor);
    capabilities.observe_color_depth(TerminalColorDepth::Ansi256);
    capabilities.observe_color_depth(TerminalColorDepth::TrueColor);

    assert_eq!(capabilities.color_depth(), None);
    assert_eq!(capabilities.ledger().get(COLOR_DEPTH_FEATURE).state, CapabilityEvidence::Unknown);
    assert!(!capabilities.supports_truecolor());
}

#[test]
fn contradictory_values_fail_closed() {
    let cases = [
        (CellDimensions::new(8, 16), CellDimensions::new(9, 16)),
        (CellDimensions::new(8, 16), CellDimensions::new(8, 17)),
    ];
    for (declared, observed) in cases {
        let mut capabilities = TerminalTextGeometryCapabilities::default();
        capabilities.declare_cell_dimensions(declared);
        capabilities.observe_cell_dimensions(observed);
        capabilities.observe_window_pixels(WindowPixels::new(800, 480));

        assert_eq!(capabilities.geometry_confidence(), GeometryConfidence::Contradictory);
        assert_eq!(capabilities.cell_dimensions(), None);
        assert_eq!(
            capabilities.ledger().get(CELL_DIMENSIONS_FEATURE).state,
            CapabilityEvidence::Unknown
        );
        assert!(!capabilities.supports_compositing());
    }
}

#[test]
fn resize_clears_only_geometry_observations() {
    let mut capabilities = TerminalTextGeometryCapabilities::default();
    capabilities.declare_color_depth(TerminalColorDepth::TrueColor);
    capabilities.observe_synchronized_output(true);
    capabilities.declare_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.declare_window_pixels(WindowPixels::new(800, 480));
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(WindowPixels::new(800, 480));
    assert!(capabilities.supports_compositing());

    capabilities.resize();

    assert_eq!(capabilities.session_generation(), 0);
    assert_eq!(capabilities.color_depth(), Some(TerminalColorDepth::TrueColor));
    assert_eq!(capabilities.synchronized_output(), Some(true));
    assert_eq!(capabilities.declared.cell_dimensions, None);
    assert_eq!(capabilities.declared.window_pixels, None);
    assert_eq!(capabilities.observed.cell_dimensions, None);
    assert_eq!(capabilities.observed.window_pixels, None);
    assert_eq!(
        capabilities.ledger().get(CELL_DIMENSIONS_FEATURE).state,
        CapabilityEvidence::Unknown
    );
    assert_eq!(capabilities.ledger().get(WINDOW_PIXELS_FEATURE).state, CapabilityEvidence::Unknown);
    assert!(!capabilities.supports_compositing());

    capabilities.observe_cell_dimensions(CellDimensions::new(10, 20));
    capabilities.observe_window_pixels(WindowPixels::new(1000, 600));
    assert_eq!(capabilities.geometry_confidence(), GeometryConfidence::Observed);
    assert!(capabilities.supports_compositing());
    assert_eq!(
        capabilities.ledger().get(CELL_DIMENSIONS_FEATURE).state,
        CapabilityEvidence::Supported
    );
    assert_eq!(
        capabilities.ledger().get(WINDOW_PIXELS_FEATURE).state,
        CapabilityEvidence::Supported
    );
}

fn alignment_record(
    generation: u64,
    state: CapabilityEvidence,
    source: CapabilityEvidenceSource,
) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(state, source, CapabilityConfidence::Observed, generation, 0)
}

#[test]
fn only_capture_correlated_alignment_can_enable_composition() {
    let mut capabilities = TerminalTextGeometryCapabilities::new(7);
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(WindowPixels::new(640, 384));

    let synthetic =
        alignment_record(7, CapabilityEvidence::Supported, CapabilityEvidenceSource::Observation);
    assert!(!capabilities.observe_native_text_alignment(1, synthetic));
    assert!(!capabilities.supports_native_text_alignment());
    assert_eq!(
        capabilities.ledger().get(NATIVE_TEXT_ALIGNMENT_FEATURE).state,
        CapabilityEvidence::Unknown
    );

    let captured =
        alignment_record(7, CapabilityEvidence::Supported, CapabilityEvidenceSource::Capture);
    assert!(capabilities.observe_native_text_alignment(1, captured));
    assert!(capabilities.supports_native_text_alignment());
    assert_eq!(capabilities.native_text_alignment_capture_id(), Some(1));
    assert_eq!(
        capabilities.ledger().get(NATIVE_TEXT_ALIGNMENT_FEATURE).source,
        CapabilityEvidenceSource::Capture
    );
}

#[test]
fn unknown_or_contradictory_alignment_disables_composition() {
    let mut capabilities = TerminalTextGeometryCapabilities::new(7);
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(WindowPixels::new(640, 384));
    assert!(capabilities.observe_native_text_alignment(
        1,
        alignment_record(7, CapabilityEvidence::Supported, CapabilityEvidenceSource::Capture,)
    ));
    assert!(capabilities.supports_native_text_alignment());

    assert!(!capabilities.observe_native_text_alignment(
        1,
        alignment_record(8, CapabilityEvidence::Supported, CapabilityEvidenceSource::Capture,)
    ));
    assert!(capabilities.supports_native_text_alignment());

    assert!(capabilities.observe_native_text_alignment(
        1,
        alignment_record(7, CapabilityEvidence::Unsupported, CapabilityEvidenceSource::Capture,)
    ));
    assert!(!capabilities.supports_native_text_alignment());
    assert_eq!(
        capabilities.ledger().get(NATIVE_TEXT_ALIGNMENT_FEATURE).state,
        CapabilityEvidence::Unknown
    );
}

#[test]
fn resize_and_metric_updates_clear_alignment_record() {
    let mut capabilities = TerminalTextGeometryCapabilities::new(7);
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(WindowPixels::new(640, 384));
    assert!(capabilities.observe_native_text_alignment(
        1,
        alignment_record(7, CapabilityEvidence::Supported, CapabilityEvidenceSource::Capture,)
    ));
    assert!(capabilities.supports_native_text_alignment());

    capabilities.observe_cell_dimensions(CellDimensions::new(9, 18));
    assert!(capabilities.native_text_alignment().is_none());
    assert!(!capabilities.supports_native_text_alignment());
    capabilities.observe_window_pixels(WindowPixels::new(720, 432));
    assert!(!capabilities.supports_native_text_alignment());

    assert!(capabilities.observe_native_text_alignment(
        1,
        alignment_record(7, CapabilityEvidence::Supported, CapabilityEvidenceSource::Capture,)
    ));
    capabilities.clear_native_text_alignment();
    assert!(capabilities.native_text_alignment().is_none());
    assert!(capabilities.native_text_alignment_capture_id().is_none());
    assert!(!capabilities.supports_native_text_alignment());

    capabilities.resize();
    assert!(capabilities.native_text_alignment().is_none());
}
