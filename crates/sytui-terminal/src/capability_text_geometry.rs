//! Terminal text, color, synchronization, and pixel geometry capabilities.
//!
//! Declarations describe what a terminal claims to support. Observations are
//! measured from the live terminal and are kept separately so a declaration
//! cannot silently become proof of pixel geometry.

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, CapabilityState, TerminalColorDepth, TerminalSize,
};

/// Ledger feature key for the resolved color-depth capability.
pub const COLOR_DEPTH_FEATURE: &str = "text.color-depth";
/// Ledger feature key for the resolved synchronized-output capability.
pub const SYNCHRONIZED_OUTPUT_FEATURE: &str = "text.synchronized-output";
/// Ledger feature key for the resolved cell-dimensions capability.
pub const CELL_DIMENSIONS_FEATURE: &str = "geometry.cell-dimensions";
/// Ledger feature key for the resolved window-pixels capability.
pub const WINDOW_PIXELS_FEATURE: &str = "geometry.window-pixels";
/// Ledger feature key for measured native-text alignment.
pub const NATIVE_TEXT_ALIGNMENT_FEATURE: &str = "geometry.native-text-alignment";

/// Pixel dimensions of one terminal cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CellDimensions {
    /// Cell width in pixels.
    pub width: u32,
    /// Cell height in pixels.
    pub height: u32,
}

impl CellDimensions {
    /// Creates cell dimensions. Zero is retained as invalid evidence rather
    /// than being replaced with a guessed default.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    /// Returns whether both dimensions can describe a terminal cell.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.width > 0 && self.height > 0
    }
}

/// Pixel dimensions of the terminal window.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WindowPixels {
    /// Window width in pixels.
    pub width: u32,
    /// Window height in pixels.
    pub height: u32,
}

impl WindowPixels {
    /// Creates window dimensions. Zero is retained as invalid evidence rather
    /// than being replaced with a guessed default.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    /// Returns whether both dimensions can describe a terminal window.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.width > 0 && self.height > 0
    }
}

/// Confidence in the geometry currently available to a caller.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum GeometryConfidence {
    /// No geometry declaration or observation is available.
    #[default]
    Unknown,
    /// Geometry was declared but not observed.
    Declared,
    /// Geometry was observed and is internally consistent.
    Observed,
    /// Geometry is missing, invalid, or contradictory.
    Contradictory,
}

/// Declarative terminal text and geometry values.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TerminalTextGeometryDeclaration {
    /// Declared color depth.
    pub color_depth: Option<TerminalColorDepth>,
    /// Declared synchronized-output support.
    pub synchronized_output: Option<bool>,
    /// Declared cell dimensions.
    pub cell_dimensions: Option<CellDimensions>,
    /// Declared window pixel dimensions.
    pub window_pixels: Option<WindowPixels>,
}

/// Values observed from terminal behavior or a live terminal query.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TerminalTextGeometryObservation {
    /// Observed color depth.
    pub color_depth: Option<TerminalColorDepth>,
    /// Observed synchronized-output support.
    pub synchronized_output: Option<bool>,
    /// Observed cell dimensions.
    pub cell_dimensions: Option<CellDimensions>,
    /// Observed window pixel dimensions.
    pub window_pixels: Option<WindowPixels>,
}

const CONFLICT_DECLARED_COLOR_DEPTH: u8 = 1 << 0;
const CONFLICT_OBSERVED_COLOR_DEPTH: u8 = 1 << 1;
const CONFLICT_DECLARED_SYNCHRONIZED_OUTPUT: u8 = 1 << 2;
const CONFLICT_OBSERVED_SYNCHRONIZED_OUTPUT: u8 = 1 << 3;
const CONFLICT_DECLARED_CELL_DIMENSIONS: u8 = 1 << 4;
const CONFLICT_OBSERVED_CELL_DIMENSIONS: u8 = 1 << 5;
const CONFLICT_DECLARED_WINDOW_PIXELS: u8 = 1 << 6;
const CONFLICT_OBSERVED_WINDOW_PIXELS: u8 = 1 << 7;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct CapabilityConflicts(u8);

impl CapabilityConflicts {
    const fn contains(self, mask: u8) -> bool {
        self.0 & mask != 0
    }

    fn mark(&mut self, mask: u8) {
        self.0 |= mask;
    }

    fn clear(&mut self, mask: u8) {
        self.0 &= !mask;
    }
}

/// Revisioned declarations and observations for text and terminal geometry.
///
/// Color depth and synchronized output are independent features. Pixel
/// compositing is reported as available only when both cell and window pixel
/// dimensions have current, consistent observations; declarations alone never
/// enable it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalTextGeometryCapabilities {
    /// Values supplied as declarations, kept separate from observations.
    pub declared: TerminalTextGeometryDeclaration,
    /// Values obtained from terminal observations, kept separate from
    /// declarations.
    pub observed: TerminalTextGeometryObservation,
    ledger: CapabilityLedger,
    conflicts: CapabilityConflicts,
    /// Whether the observed pixel dimensions agree with the current cell
    /// viewport. `Some(false)` is a fail-closed contradiction.
    geometry_consistent: Option<bool>,
    /// Capture identity paired with the resolved alignment ledger record.
    alignment_capture_id: Option<u64>,
}

impl TerminalTextGeometryCapabilities {
    /// Creates an empty capability set for a session generation.
    #[must_use]
    pub const fn new(session_generation: u64) -> Self {
        Self {
            declared: TerminalTextGeometryDeclaration {
                color_depth: None,
                synchronized_output: None,
                cell_dimensions: None,
                window_pixels: None,
            },
            observed: TerminalTextGeometryObservation {
                color_depth: None,
                synchronized_output: None,
                cell_dimensions: None,
                window_pixels: None,
            },
            ledger: CapabilityLedger::new(session_generation),
            conflicts: CapabilityConflicts(0),
            geometry_consistent: None,
            alignment_capture_id: None,
        }
    }

    /// Returns the capability session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.ledger.session_generation()
    }

    /// Returns the evidence ledger used for feature state and revisions.
    #[must_use]
    pub const fn ledger(&self) -> &CapabilityLedger {
        &self.ledger
    }

    /// Records any present declaration fields without erasing prior fields.
    pub fn declare(&mut self, declaration: TerminalTextGeometryDeclaration) {
        if let Some(value) = declaration.color_depth {
            self.declare_color_depth(value);
        }
        if let Some(value) = declaration.synchronized_output {
            self.declare_synchronized_output(value);
        }
        if let Some(value) = declaration.cell_dimensions {
            self.declare_cell_dimensions(value);
        }
        if let Some(value) = declaration.window_pixels {
            self.declare_window_pixels(value);
        }
    }

    /// Records any present observation fields without erasing prior fields.
    pub fn observe(&mut self, observation: TerminalTextGeometryObservation) {
        if let Some(value) = observation.color_depth {
            self.observe_color_depth(value);
        }
        if let Some(value) = observation.synchronized_output {
            self.observe_synchronized_output(value);
        }
        if let Some(value) = observation.cell_dimensions {
            self.observe_cell_dimensions(value);
        }
        if let Some(value) = observation.window_pixels {
            self.observe_window_pixels(value);
        }
    }

    /// Records a declared color depth.
    pub fn declare_color_depth(&mut self, value: TerminalColorDepth) {
        set_value(
            &mut self.declared.color_depth,
            &mut self.conflicts,
            CONFLICT_DECLARED_COLOR_DEPTH,
            value,
        );
        self.reconcile_color_ledger(
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }

    /// Records an observed color depth.
    pub fn observe_color_depth(&mut self, value: TerminalColorDepth) {
        set_value(
            &mut self.observed.color_depth,
            &mut self.conflicts,
            CONFLICT_OBSERVED_COLOR_DEPTH,
            value,
        );
        self.reconcile_color_ledger(
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        );
    }

    /// Returns the consistent color depth, preferring an observation.
    #[must_use]
    pub fn color_depth(&self) -> Option<TerminalColorDepth> {
        resolved(
            self.declared.color_depth,
            self.observed.color_depth,
            self.conflicts.contains(CONFLICT_DECLARED_COLOR_DEPTH)
                || self.conflicts.contains(CONFLICT_OBSERVED_COLOR_DEPTH),
        )
    }

    /// Returns whether truecolor was established independently of sync output.
    #[must_use]
    pub fn supports_truecolor(&self) -> bool {
        self.color_depth() == Some(TerminalColorDepth::TrueColor)
    }

    /// Records a declared synchronized-output capability.
    pub fn declare_synchronized_output(&mut self, value: bool) {
        set_value(
            &mut self.declared.synchronized_output,
            &mut self.conflicts,
            CONFLICT_DECLARED_SYNCHRONIZED_OUTPUT,
            value,
        );
        self.reconcile_synchronization_ledger(
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }

    /// Records observed synchronized-output behavior.
    pub fn observe_synchronized_output(&mut self, value: bool) {
        self.observe_synchronized_output_with_evidence(
            value,
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        );
    }

    /// Records synchronized-output behavior with explicit evidence provenance.
    pub fn observe_synchronized_output_with_evidence(
        &mut self,
        value: bool,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        set_value(
            &mut self.observed.synchronized_output,
            &mut self.conflicts,
            CONFLICT_OBSERVED_SYNCHRONIZED_OUTPUT,
            value,
        );
        self.reconcile_synchronization_ledger(source, confidence);
        self.ledger.get(SYNCHRONIZED_OUTPUT_FEATURE)
    }

    /// Applies a generation-scoped synchronized-output evidence record.
    ///
    /// Stale or unknown records are ignored so an absent or malformed probe
    /// reply cannot become a positive capability claim.
    pub fn observe_synchronized_output_evidence(
        &mut self,
        evidence: CapabilityEvidenceRecord,
    ) -> CapabilityEvidenceRecord {
        if !evidence.is_current(self.session_generation()) || evidence.state.is_unknown() {
            return self.ledger.get(SYNCHRONIZED_OUTPUT_FEATURE);
        }
        self.observe_synchronized_output_with_evidence(
            evidence.state.is_supported(),
            evidence.source,
            evidence.confidence,
        )
    }

    /// Returns synchronized-output support without inferring it from color.
    #[must_use]
    pub fn synchronized_output(&self) -> Option<bool> {
        resolved(
            self.declared.synchronized_output,
            self.observed.synchronized_output,
            self.conflicts.contains(CONFLICT_DECLARED_SYNCHRONIZED_OUTPUT)
                || self.conflicts.contains(CONFLICT_OBSERVED_SYNCHRONIZED_OUTPUT),
        )
    }

    /// Alias for callers that name the feature synchronized updates.
    #[must_use]
    pub fn synchronized_updates(&self) -> Option<bool> {
        self.synchronized_output()
    }

    /// Records declared cell dimensions.
    pub fn declare_cell_dimensions(&mut self, value: CellDimensions) {
        self.geometry_consistent = None;
        self.clear_alignment();
        set_value(
            &mut self.declared.cell_dimensions,
            &mut self.conflicts,
            CONFLICT_DECLARED_CELL_DIMENSIONS,
            value,
        );
        self.reconcile_geometry_ledger(
            CELL_DIMENSIONS_FEATURE,
            self.cell_dimensions(),
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }

    /// Records observed cell dimensions.
    pub fn observe_cell_dimensions(&mut self, value: CellDimensions) {
        self.observe_cell_dimensions_with(
            value,
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        );
    }

    /// Records cell dimensions returned by a bounded terminal probe.
    pub fn observe_cell_dimensions_from_probe(&mut self, value: CellDimensions) {
        self.observe_cell_dimensions_with(
            value,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
    }

    fn observe_cell_dimensions_with(
        &mut self,
        value: CellDimensions,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        self.geometry_consistent = None;
        self.clear_alignment();
        set_value(
            &mut self.observed.cell_dimensions,
            &mut self.conflicts,
            CONFLICT_OBSERVED_CELL_DIMENSIONS,
            value,
        );
        self.reconcile_geometry_ledger(
            CELL_DIMENSIONS_FEATURE,
            self.cell_dimensions(),
            source,
            confidence,
        );
    }

    /// Returns consistent cell dimensions, preferring an observation.
    #[must_use]
    pub fn cell_dimensions(&self) -> Option<CellDimensions> {
        resolved_geometry(
            self.declared.cell_dimensions,
            self.observed.cell_dimensions,
            self.conflicts.contains(CONFLICT_DECLARED_CELL_DIMENSIONS)
                || self.conflicts.contains(CONFLICT_OBSERVED_CELL_DIMENSIONS),
        )
        .filter(|value| value.is_valid())
        .filter(|_| self.geometry_consistent != Some(false))
    }

    /// Records declared window pixel dimensions.
    pub fn declare_window_pixels(&mut self, value: WindowPixels) {
        self.geometry_consistent = None;
        self.clear_alignment();
        set_value(
            &mut self.declared.window_pixels,
            &mut self.conflicts,
            CONFLICT_DECLARED_WINDOW_PIXELS,
            value,
        );
        self.reconcile_geometry_ledger(
            WINDOW_PIXELS_FEATURE,
            self.window_pixels(),
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }

    /// Records observed window pixel dimensions.
    pub fn observe_window_pixels(&mut self, value: WindowPixels) {
        self.observe_window_pixels_with(
            value,
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        );
    }

    /// Records window pixel dimensions returned by a bounded terminal probe.
    pub fn observe_window_pixels_from_probe(&mut self, value: WindowPixels) {
        self.observe_window_pixels_with(
            value,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
    }

    fn observe_window_pixels_with(
        &mut self,
        value: WindowPixels,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        self.geometry_consistent = None;
        self.clear_alignment();
        set_value(
            &mut self.observed.window_pixels,
            &mut self.conflicts,
            CONFLICT_OBSERVED_WINDOW_PIXELS,
            value,
        );
        self.reconcile_geometry_ledger(
            WINDOW_PIXELS_FEATURE,
            self.window_pixels(),
            source,
            confidence,
        );
    }

    /// Returns consistent window pixel dimensions, preferring an observation.
    #[must_use]
    pub fn window_pixels(&self) -> Option<WindowPixels> {
        resolved_geometry(
            self.declared.window_pixels,
            self.observed.window_pixels,
            self.conflicts.contains(CONFLICT_DECLARED_WINDOW_PIXELS)
                || self.conflicts.contains(CONFLICT_OBSERVED_WINDOW_PIXELS),
        )
        .filter(|value| value.is_valid())
        .filter(|_| self.geometry_consistent != Some(false))
    }

    /// Reconciles observed pixel dimensions against the current cell viewport.
    ///
    /// A terminal may report individually valid dimensions that do not belong
    /// to the current viewport. Such a report is retained as diagnostic state
    /// but cannot enable pixel output until a later observation is consistent.
    #[must_use]
    pub fn reconcile_with_size(&mut self, size: TerminalSize) -> GeometryConfidence {
        self.geometry_consistent = None;
        let cell = self.cell_dimensions();
        let window = self.window_pixels();
        let consistent = match (size.is_valid(), cell, window) {
            (true, Some(cell), Some(window)) => {
                let expected_width = u64::from(size.columns) * u64::from(cell.width);
                let expected_height = u64::from(size.rows) * u64::from(cell.height);
                expected_width == u64::from(window.width)
                    && expected_height == u64::from(window.height)
            }
            (false, Some(_), Some(_)) => false,
            _ => return self.geometry_confidence(),
        };
        self.geometry_consistent = Some(consistent);
        if !consistent {
            self.clear_alignment();
            let _ = self.ledger.clear(CELL_DIMENSIONS_FEATURE);
            let _ = self.ledger.clear(WINDOW_PIXELS_FEATURE);
        }
        self.geometry_confidence()
    }

    /// Return the latest capture-correlated native-text alignment record.
    #[must_use]
    pub fn native_text_alignment(&self) -> Option<CapabilityEvidenceRecord> {
        let record = self.ledger.get(NATIVE_TEXT_ALIGNMENT_FEATURE);
        if record.state.is_unknown()
            && matches!(record.source, CapabilityEvidenceSource::Unknown)
            && matches!(record.confidence, CapabilityConfidence::Unknown)
        {
            None
        } else {
            Some(record)
        }
    }

    /// Return the capture identity paired with the alignment record.
    #[must_use]
    pub const fn native_text_alignment_capture_id(&self) -> Option<u64> {
        self.alignment_capture_id
    }

    /// Record a generation-scoped capture-correlated native-text alignment
    /// record.
    ///
    /// Only the alignment record produced by the physical capture adapter can
    /// enable the composited tier. Synthetic or generic observations remain
    /// disabled, even when their state is `Supported`. The adapter must publish
    /// this record only after the engine's current `PixelGeometry` accepts the
    /// same non-zero capture identity and one-pixel tolerance.
    pub fn observe_native_text_alignment(
        &mut self,
        capture_id: u64,
        evidence: CapabilityEvidenceRecord,
    ) -> bool {
        if capture_id == 0 {
            self.clear_alignment();
            return false;
        }
        if !evidence.is_current(self.session_generation()) {
            return false;
        }
        if evidence.state.is_unknown()
            || !matches!(evidence.source, CapabilityEvidenceSource::Capture)
        {
            self.clear_alignment();
            return false;
        }
        let _ = self.ledger.observe(
            NATIVE_TEXT_ALIGNMENT_FEATURE,
            evidence.state,
            evidence.source,
            evidence.confidence,
        );
        self.alignment_capture_id = Some(capture_id);
        true
    }

    /// Return whether the current observed geometry and alignment support
    /// native text over pixel backgrounds.
    #[must_use]
    pub fn supports_native_text_alignment(&self) -> bool {
        let resolved = self.ledger.get(NATIVE_TEXT_ALIGNMENT_FEATURE);
        self.alignment_capture_id.is_some()
            && self.supports_compositing()
            && resolved.is_current(self.session_generation())
            && resolved.enables()
            && matches!(resolved.source, CapabilityEvidenceSource::Capture)
    }

    /// Invalidate alignment after a layout reflow or any capture identity
    /// change while preserving independent terminal geometry observations.
    pub fn clear_native_text_alignment(&mut self) {
        self.clear_alignment();
    }

    /// Alias for [`Self::reconcile_with_size`].
    #[must_use]
    pub fn reconcile(&mut self, size: TerminalSize) -> GeometryConfidence {
        self.reconcile_with_size(size)
    }

    /// Discards current observed pixel dimensions without touching text or
    /// synchronized-output evidence.
    pub fn clear_observed_geometry(&mut self) {
        self.observed.cell_dimensions = None;
        self.observed.window_pixels = None;
        self.geometry_consistent = None;
        self.clear_alignment();
        self.conflicts.clear(CONFLICT_OBSERVED_CELL_DIMENSIONS);
        self.conflicts.clear(CONFLICT_OBSERVED_WINDOW_PIXELS);
        let _ = self.ledger.clear(CELL_DIMENSIONS_FEATURE);
        let _ = self.ledger.clear(WINDOW_PIXELS_FEATURE);
    }

    /// Invalidates pixel geometry after a malformed or contradictory report.
    pub fn invalidate_geometry(&mut self) {
        self.clear_observed_geometry();
        self.geometry_consistent = Some(false);
    }

    /// Returns the confidence of the current geometry evidence.
    #[must_use]
    pub fn geometry_confidence(&self) -> GeometryConfidence {
        let declared =
            self.declared.cell_dimensions.is_some() || self.declared.window_pixels.is_some();
        let observed =
            self.observed.cell_dimensions.is_some() || self.observed.window_pixels.is_some();
        let contradictory = self.conflicts.contains(CONFLICT_DECLARED_CELL_DIMENSIONS)
            || self.conflicts.contains(CONFLICT_OBSERVED_CELL_DIMENSIONS)
            || self.conflicts.contains(CONFLICT_DECLARED_WINDOW_PIXELS)
            || self.conflicts.contains(CONFLICT_OBSERVED_WINDOW_PIXELS)
            || mismatched(self.declared.cell_dimensions, self.observed.cell_dimensions)
            || mismatched(self.declared.window_pixels, self.observed.window_pixels)
            || self.declared.cell_dimensions.is_some_and(|value| !value.is_valid())
            || self.observed.cell_dimensions.is_some_and(|value| !value.is_valid())
            || self.declared.window_pixels.is_some_and(|value| !value.is_valid())
            || self.observed.window_pixels.is_some_and(|value| !value.is_valid())
            || self.geometry_consistent == Some(false);

        if contradictory {
            GeometryConfidence::Contradictory
        } else if observed {
            GeometryConfidence::Observed
        } else if declared {
            GeometryConfidence::Declared
        } else {
            GeometryConfidence::Unknown
        }
    }

    /// Returns whether both current pixel geometry observations are usable.
    ///
    /// Declarations are intentionally insufficient: a caller must observe the
    /// current cell and window pixel dimensions before enabling composition.
    #[must_use]
    pub fn supports_compositing(&self) -> bool {
        self.geometry_confidence() == GeometryConfidence::Observed
            && self.observed.cell_dimensions.is_some_and(CellDimensions::is_valid)
            && self.observed.window_pixels.is_some_and(WindowPixels::is_valid)
            && self.cell_dimensions() == self.observed.cell_dimensions
            && self.window_pixels() == self.observed.window_pixels
    }

    /// Returns whether current pixel geometry is observed and complete.
    #[must_use]
    pub fn has_observed_pixel_geometry(&self) -> bool {
        self.supports_compositing()
    }

    /// Invalidates geometry evidence after a resize while preserving text,
    /// color, and synchronized-output declarations and observations.
    pub fn resize(&mut self) {
        self.clear_observed_geometry();
        self.declared.cell_dimensions = None;
        self.declared.window_pixels = None;
        self.conflicts.clear(CONFLICT_DECLARED_CELL_DIMENSIONS);
        self.conflicts.clear(CONFLICT_DECLARED_WINDOW_PIXELS);
        self.reconcile_color_ledger(
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
        self.reconcile_synchronization_ledger(
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }

    /// Alias for [`Self::resize`].
    pub fn on_resize(&mut self) {
        self.resize();
    }

    fn clear_alignment(&mut self) {
        self.alignment_capture_id = None;
        let _ = self.ledger.clear(NATIVE_TEXT_ALIGNMENT_FEATURE);
    }

    fn record(
        &mut self,
        feature: &str,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        let _ = self.ledger.observe(feature, state, source, confidence);
    }

    fn reconcile_color_ledger(
        &mut self,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        self.reconcile_state(
            COLOR_DEPTH_FEATURE,
            self.color_depth().map(color_state),
            source,
            confidence,
        );
    }

    fn reconcile_synchronization_ledger(
        &mut self,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        self.reconcile_state(
            SYNCHRONIZED_OUTPUT_FEATURE,
            self.synchronized_output().map(bool_state),
            source,
            confidence,
        );
    }

    fn reconcile_geometry_ledger<T: Copy + Eq>(
        &mut self,
        feature: &str,
        value: Option<T>,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        self.reconcile_state(
            feature,
            value.map(|_| CapabilityEvidence::Supported),
            source,
            confidence,
        );
    }

    fn reconcile_state(
        &mut self,
        feature: &str,
        state: Option<CapabilityState>,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        let (state, source, confidence) = if let Some(state) = state {
            (state, source, confidence)
        } else {
            // Contradictory observations must not leave the previous ledger
            // state enabled. Clear it before recording conservative unknown.
            let current = self.ledger.get(feature);
            let _ = self.ledger.clear(feature);
            (CapabilityEvidence::Unknown, current.source, current.confidence)
        };
        self.record(feature, state, source, confidence);
    }
}

impl Default for TerminalTextGeometryCapabilities {
    fn default() -> Self {
        Self::new(0)
    }
}

fn set_value<T: Copy + Eq>(
    slot: &mut Option<T>,
    conflicts: &mut CapabilityConflicts,
    mask: u8,
    value: T,
) {
    if let Some(previous) = *slot {
        if previous != value {
            conflicts.mark(mask);
        }
    } else {
        *slot = Some(value);
    }
}

fn resolved<T: Copy + Eq>(declared: Option<T>, observed: Option<T>, conflict: bool) -> Option<T> {
    if conflict {
        return None;
    }
    match (declared, observed) {
        (Some(declared), Some(observed)) if declared != observed => None,
        (_, Some(observed)) => Some(observed),
        (Some(declared), None) => Some(declared),
        (None, None) => None,
    }
}

fn resolved_geometry<T: Copy + Eq>(
    declared: Option<T>,
    observed: Option<T>,
    conflict: bool,
) -> Option<T> {
    resolved(declared, observed, conflict)
}

fn mismatched<T: Eq>(declared: Option<T>, observed: Option<T>) -> bool {
    matches!((declared, observed), (Some(declared), Some(observed)) if declared != observed)
}

fn color_state(value: TerminalColorDepth) -> CapabilityState {
    if value == TerminalColorDepth::Monochrome {
        CapabilityEvidence::Unsupported
    } else {
        CapabilityEvidence::Supported
    }
}

fn bool_state(value: bool) -> CapabilityState {
    if value { CapabilityEvidence::Supported } else { CapabilityEvidence::Unsupported }
}

#[cfg(test)]
mod tests {
    use super::{
        CELL_DIMENSIONS_FEATURE, COLOR_DEPTH_FEATURE, CellDimensions, GeometryConfidence,
        NATIVE_TEXT_ALIGNMENT_FEATURE, TerminalTextGeometryCapabilities,
        TerminalTextGeometryDeclaration, TerminalTextGeometryObservation, WINDOW_PIXELS_FEATURE,
        WindowPixels,
    };
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, TerminalColorDepth,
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
        assert_eq!(
            capabilities.ledger().get(COLOR_DEPTH_FEATURE).state,
            CapabilityEvidence::Supported
        );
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
        assert_eq!(
            capabilities.ledger().get(COLOR_DEPTH_FEATURE).state,
            CapabilityEvidence::Unknown
        );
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
        assert_eq!(
            capabilities.ledger().get(WINDOW_PIXELS_FEATURE).state,
            CapabilityEvidence::Unknown
        );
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

        let synthetic = alignment_record(
            7,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Observation,
        );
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
}
