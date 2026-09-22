//! Bounded discovery of terminal cell and window pixel geometry.
//!
//! The terminal's current cell size is supplied by the platform.  XTWINOPS
//! reports provide the corresponding pixel dimensions; both reports must be
//! present and agree with that cell viewport before pixel output is enabled.

use core::fmt;
use std::collections::VecDeque;

#[cfg(test)]
use crate::TerminalInputEvent;
use crate::{
    CapabilityEvidenceRecord, CellDimensions, GeometryConfidence, InputReplyKind,
    ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeLimits, ProbeMatcher,
    ProbeRequest, ProbeSpec, ProbeStart, ProbeSubmission, ProbeToken, TerminalSize,
    TerminalTextGeometryCapabilities, WindowPixels,
};

/// Query for the terminal window pixel dimensions.
pub const WINDOW_PIXELS_QUERY: &[u8] = b"\x1b[14t";
/// Query for one terminal cell's pixel dimensions.
pub const CELL_DIMENSIONS_QUERY: &[u8] = b"\x1b[16t";
/// XTWINOPS report marker for window pixel dimensions.
pub const WINDOW_PIXELS_REPORT: u32 = 4;
/// XTWINOPS report marker for cell pixel dimensions.
pub const CELL_DIMENSIONS_REPORT: u32 = 6;
/// Maximum payload accepted by the geometry report decoder.
pub const MAX_GEOMETRY_REPORT_BYTES: usize = 64;
/// Relative deadline used by geometry queries, bounded by the coordinator.
pub const DEFAULT_GEOMETRY_DEADLINE_MS: u64 = 5_000;

const WINDOW_PROBE_NAME: &str = "geometry.window-pixels";
const CELL_PROBE_NAME: &str = "geometry.cell-dimensions";

/// One of the two independent pixel geometry queries.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum GeometryProbeKind {
    /// Query one cell's width and height in pixels.
    CellDimensions,
    /// Query the terminal window's width and height in pixels.
    WindowPixels,
}

impl GeometryProbeKind {
    /// Kinds in deterministic query order.
    pub const ALL: [Self; 2] = [Self::WindowPixels, Self::CellDimensions];

    /// Return the XTWINOPS query bytes for this kind.
    #[must_use]
    pub const fn query(self) -> &'static [u8] {
        match self {
            Self::CellDimensions => CELL_DIMENSIONS_QUERY,
            Self::WindowPixels => WINDOW_PIXELS_QUERY,
        }
    }

    /// Return the report marker expected in the reply payload.
    #[must_use]
    pub const fn report_marker(self) -> u32 {
        match self {
            Self::CellDimensions => CELL_DIMENSIONS_REPORT,
            Self::WindowPixels => WINDOW_PIXELS_REPORT,
        }
    }

    /// Return the bounded coordinator name used for this query.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::CellDimensions => CELL_PROBE_NAME,
            Self::WindowPixels => WINDOW_PROBE_NAME,
        }
    }
}

/// A decoded XTWINOPS geometry report.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GeometryReport {
    /// A cell-pixel report.
    CellDimensions(CellDimensions),
    /// A window-pixel report.
    WindowPixels(WindowPixels),
}

impl GeometryReport {
    /// Return the report kind.
    #[must_use]
    pub const fn kind(self) -> GeometryProbeKind {
        match self {
            Self::CellDimensions(_) => GeometryProbeKind::CellDimensions,
            Self::WindowPixels(_) => GeometryProbeKind::WindowPixels,
        }
    }
}

/// Why a geometry reply could not be admitted as evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GeometryReportError {
    /// The payload was empty.
    Empty,
    /// The payload exceeded the decoder bound.
    TooLong,
    /// The report marker does not belong to the active query.
    WrongKind,
    /// The report did not contain exactly marker, height, and width.
    InvalidFieldCount,
    /// A dimension was not an unsigned decimal integer.
    InvalidDimension,
    /// A dimension was zero.
    ZeroDimension,
}

impl fmt::Display for GeometryReportError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Empty => "geometry report is empty",
            Self::TooLong => "geometry report exceeds its bounded size",
            Self::WrongKind => "geometry report marker does not match the query",
            Self::InvalidFieldCount => "geometry report must contain three fields",
            Self::InvalidDimension => "geometry report dimension is invalid",
            Self::ZeroDimension => "geometry report dimension is zero",
        })
    }
}

impl std::error::Error for GeometryReportError {}

/// Errors returned while starting or consuming geometry queries.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GeometryProbeError {
    /// The supplied terminal cell viewport is unusable.
    InvalidSize(TerminalSize),
    /// The shared asynchronous probe coordinator rejected an operation.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for GeometryProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSize(size) => {
                write!(formatter, "geometry probe requires a positive terminal size: {size:?}")
            }
            Self::Coordination(error) => {
                write!(formatter, "geometry probe coordination failed: {error}")
            }
        }
    }
}

impl std::error::Error for GeometryProbeError {}

impl From<ProbeCoordinationError> for GeometryProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}

/// Current geometry evidence and its generation-scoped viewport.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GeometrySnapshot {
    /// Generation that owns the snapshot.
    pub generation: ProbeGeneration,
    /// Current terminal dimensions in cells.
    pub size: TerminalSize,
    /// Observed dimensions of one cell in pixels.
    pub cell_dimensions: Option<CellDimensions>,
    /// Observed dimensions of the terminal window in pixels.
    pub window_pixels: Option<WindowPixels>,
    /// Confidence resolved from the available observations.
    pub confidence: GeometryConfidence,
    /// Latest capture-correlated native-text alignment record.
    pub native_text_alignment: Option<CapabilityEvidenceRecord>,
    /// Capture identity paired with the alignment record.
    pub native_text_alignment_capture_id: Option<u64>,
}

/// Events produced after correlating terminal input with geometry queries.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GeometryProbeEvent {
    /// The underlying bounded coordinator event.
    Probe(ProbeEvent),
    /// A matched reply was malformed and was not used as geometry evidence.
    Malformed {
        /// Query whose reply was malformed.
        kind: GeometryProbeKind,
        /// Decoder reason.
        error: GeometryReportError,
    },
    /// Geometry evidence changed after a valid report or invalidation.
    Snapshot(GeometrySnapshot),
}

#[derive(Debug)]
struct GeometryProbeState {
    capabilities: TerminalTextGeometryCapabilities,
    generation: ProbeGeneration,
    size: TerminalSize,
    pending: VecDeque<GeometryProbeKind>,
    cell_token: Option<ProbeToken>,
    window_token: Option<ProbeToken>,
    deadline_ms: u64,
    events: VecDeque<GeometryProbeEvent>,
}

/// Passive adapter that reconciles bounded cell/window pixel query replies.
///
/// A [`crate::ProbeDispatcher`] owns coordination and calls this adapter with starts
/// and events. The adapter never drains shared input or owns a coordinator.
#[derive(Debug)]
pub struct GeometryProbe {
    state: GeometryProbeState,
}

/// Alias using the longer discovery terminology.
pub type GeometryDiscovery = GeometryProbe;
/// Alias with the terminal namespace made explicit.
pub type TerminalGeometryProbe = GeometryProbe;

impl GeometryProbe {
    /// Construct a passive geometry adapter with default generation.
    ///
    /// # Errors
    ///
    /// Returns an error when `size` or `limits` is invalid.
    pub fn new(size: TerminalSize, limits: ProbeLimits) -> Result<Self, GeometryProbeError> {
        if !size.is_valid() {
            return Err(GeometryProbeError::InvalidSize(size));
        }
        limits.validate().map_err(|error| {
            GeometryProbeError::Coordination(ProbeCoordinationError::Limits(error))
        })?;
        Ok(Self::with_generation_and_deadline(
            size,
            ProbeGeneration::default(),
            limits.max_deadline_ms,
        ))
    }

    /// Construct a passive adapter for an explicit generation.
    ///
    /// # Errors
    ///
    /// Returns [`GeometryProbeError::InvalidSize`] when `size` is invalid.
    pub fn with_generation(
        size: TerminalSize,
        generation: ProbeGeneration,
    ) -> Result<Self, GeometryProbeError> {
        if !size.is_valid() {
            return Err(GeometryProbeError::InvalidSize(size));
        }
        Ok(Self::with_generation_and_deadline(size, generation, DEFAULT_GEOMETRY_DEADLINE_MS))
    }

    fn with_generation_and_deadline(
        size: TerminalSize,
        generation: ProbeGeneration,
        deadline_ms: u64,
    ) -> Self {
        let pending = GeometryProbeKind::ALL.into_iter().collect();
        let capabilities = TerminalTextGeometryCapabilities::new(generation.session());
        Self {
            state: GeometryProbeState {
                capabilities,
                generation,
                size,
                pending,
                cell_token: None,
                window_token: None,
                deadline_ms: deadline_ms.max(1),
                events: VecDeque::new(),
            },
        }
    }

    /// Return the current geometry capabilities.
    #[must_use]
    pub const fn capabilities(&self) -> &TerminalTextGeometryCapabilities {
        &self.state.capabilities
    }

    /// Return the current terminal cell viewport.
    #[must_use]
    pub const fn size(&self) -> TerminalSize {
        self.state.size
    }

    /// Return the generation that owns current observations.
    #[must_use]
    pub fn generation(&self) -> &ProbeGeneration {
        &self.state.generation
    }

    /// Return whether both pixel dimensions are current and consistent.
    #[must_use]
    pub fn supports_compositing(&self) -> bool {
        self.state.capabilities.supports_compositing()
    }

    /// Return whether current pixel geometry also has measured native-text
    /// alignment within the one-pixel tolerance.
    #[must_use]
    pub fn supports_native_text_alignment(&self) -> bool {
        self.state.capabilities.supports_native_text_alignment()
    }

    /// Return confidence for the current geometry evidence.
    #[must_use]
    pub fn geometry_confidence(&self) -> GeometryConfidence {
        self.state.capabilities.geometry_confidence()
    }

    /// Return the observed cell-pixel dimensions, when consistent.
    #[must_use]
    pub fn cell_dimensions(&self) -> Option<CellDimensions> {
        self.state.capabilities.cell_dimensions()
    }

    /// Return the observed window-pixel dimensions, when consistent.
    #[must_use]
    pub fn window_pixels(&self) -> Option<WindowPixels> {
        self.state.capabilities.window_pixels()
    }

    /// Record a generation-scoped capture-correlated native-text alignment
    /// record.
    pub fn observe_native_text_alignment(
        &mut self,
        capture_id: u64,
        evidence: CapabilityEvidenceRecord,
    ) -> bool {
        self.state.capabilities.observe_native_text_alignment(capture_id, evidence)
    }

    /// Invalidate alignment after a layout reflow without discarding cell or
    /// window pixel observations.
    pub fn clear_native_text_alignment(&mut self) {
        self.state.capabilities.clear_native_text_alignment();
    }

    /// Return a copy of the current geometry snapshot.
    #[must_use]
    pub fn snapshot(&self) -> GeometrySnapshot {
        GeometrySnapshot {
            generation: self.state.generation.clone(),
            size: self.state.size,
            cell_dimensions: self.state.capabilities.cell_dimensions(),
            window_pixels: self.state.capabilities.window_pixels(),
            confidence: self.state.capabilities.geometry_confidence(),
            native_text_alignment: self.state.capabilities.native_text_alignment(),
            native_text_alignment_capture_id: self
                .state
                .capabilities
                .native_text_alignment_capture_id(),
        }
    }

    /// Return whether there is a query that has not yet been started.
    #[must_use]
    pub fn has_pending_queries(&self) -> bool {
        !self.state.pending.is_empty()
    }

    /// Return whether a query of `kind` is currently admitted.
    #[must_use]
    pub fn is_active(&self, kind: GeometryProbeKind) -> bool {
        self.token(kind).is_some()
    }

    /// Return the dispatcher token for a currently admitted query.
    #[must_use]
    pub fn token(&self, kind: GeometryProbeKind) -> Option<ProbeToken> {
        self.token_for_kind(kind)
    }

    /// Return pending query submissions in deterministic order.
    ///
    /// # Errors
    ///
    /// Returns an error if constructing a bounded submission fails.
    pub fn submissions(&self) -> Result<Vec<ProbeSubmission>, GeometryProbeError> {
        self.state
            .pending
            .iter()
            .copied()
            .filter(|kind| self.token(*kind).is_none())
            .map(|kind| self.submission(kind))
            .collect()
    }

    /// Start pending queries through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator rejects the timestamp or query.
    #[cfg(test)]
    fn start(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, GeometryProbeError> {
        self.start_pending(dispatcher, at_ms)
    }

    /// Start pending queries through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns an error when the dispatcher rejects a non-capacity operation.
    #[cfg(test)]
    fn start_pending(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, GeometryProbeError> {
        let submissions = self.submissions()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.start_available(submissions, at_ms, &mut sinks).map_err(GeometryProbeError::from)
    }

    /// Poll deadlines and consume correlated geometry reports.
    ///
    /// # Errors
    ///
    /// Returns an error when a timestamp, generation, or coordinator operation
    /// is invalid.
    #[cfg(test)]
    fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<GeometryProbeEvent>, GeometryProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(GeometryProbeError::from)?;
        Ok(self.drain_events())
    }

    /// Invalidate geometry and acquire a fresh generation after a resize.
    ///
    /// # Errors
    ///
    /// Returns an error when the new size or generation cannot be admitted.
    #[cfg(test)]
    fn resize(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        size: TerminalSize,
        at_ms: u64,
    ) -> Result<Vec<GeometryProbeEvent>, GeometryProbeError> {
        if !size.is_valid() {
            return Err(GeometryProbeError::InvalidSize(size));
        }
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.resize(size, at_ms, &mut sinks).map_err(GeometryProbeError::from)?;
        Ok(self.drain_events())
    }

    /// Reset the adapter for a new generation without taking ownership of the
    /// shared dispatcher. The dispatcher must cancel old starts before this
    /// method is called, or the old starts will be ignored by the adapter.
    fn set_generation(&mut self, generation: &ProbeGeneration) {
        if generation.session() < self.state.generation.session()
            || self.state.generation == *generation
        {
            return;
        }
        self.state.generation = generation.clone();
        self.state.capabilities = TerminalTextGeometryCapabilities::new(generation.session());
        self.state.pending = GeometryProbeKind::ALL.into_iter().collect();
        self.state.cell_token = None;
        self.state.window_token = None;
        self.state.events.clear();
    }

    /// Drain adapter events produced by the last dispatcher operation.
    #[must_use]
    pub fn drain_events(&mut self) -> Vec<GeometryProbeEvent> {
        self.state.events.drain(..).collect()
    }

    /// Decode one report payload for a known query kind.
    ///
    /// # Errors
    ///
    /// Returns a report error when the bounded payload is malformed.
    pub fn parse_report(
        kind: GeometryProbeKind,
        payload: &str,
    ) -> Result<GeometryReport, GeometryReportError> {
        if payload.is_empty() {
            return Err(GeometryReportError::Empty);
        }
        if payload.len() > MAX_GEOMETRY_REPORT_BYTES {
            return Err(GeometryReportError::TooLong);
        }
        let fields = payload.split(';').collect::<Vec<_>>();
        if fields.len() != 3 {
            return Err(GeometryReportError::InvalidFieldCount);
        }
        let marker = parse_dimension(fields[0])?;
        if marker != kind.report_marker() {
            return Err(GeometryReportError::WrongKind);
        }
        let height = parse_dimension(fields[1])?;
        let width = parse_dimension(fields[2])?;
        let dimensions = match kind {
            GeometryProbeKind::CellDimensions => {
                GeometryReport::CellDimensions(CellDimensions::new(width, height))
            }
            GeometryProbeKind::WindowPixels => {
                GeometryReport::WindowPixels(WindowPixels::new(width, height))
            }
        };
        Ok(dimensions)
    }

    fn submission(&self, kind: GeometryProbeKind) -> Result<ProbeSubmission, GeometryProbeError> {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, "t")?
            .with_payload_prefix(format!("{};", kind.report_marker()))?;
        let request = ProbeRequest {
            query_bytes: kind.query().len(),
            deadline_ms: self.state.deadline_ms,
            max_retries: 0,
            image_query_bytes: 0,
        };
        let spec = ProbeSpec::new(kind.name(), request, matcher)?;
        Ok(ProbeSubmission::new(spec, kind.query()))
    }

    fn apply_event(&mut self, event: &ProbeEvent) {
        let token = event_token(event);
        if self.state.cell_token != Some(token) && self.state.window_token != Some(token) {
            return;
        }
        let mut output = vec![GeometryProbeEvent::Probe(event.clone())];
        if !event_belongs_to_generation(event, &self.state.generation) {
            if matches!(event, ProbeEvent::StaleGeneration { .. }) {
                self.state.capabilities.invalidate_geometry();
                output.push(GeometryProbeEvent::Snapshot(self.snapshot()));
            }
            self.push_events(output);
            return;
        }
        match event {
            ProbeEvent::Completed { token, name, payload, .. } => {
                let Some(kind) = kind_from_name(name) else {
                    self.push_events(output);
                    return;
                };
                if self.token(kind) != Some(*token) {
                    self.push_events(output);
                    return;
                }
                self.set_token(kind, None);
                match Self::parse_report(kind, payload) {
                    Ok(GeometryReport::CellDimensions(value)) => {
                        self.state.capabilities.observe_cell_dimensions_from_probe(value);
                        let snapshot = self.reconcile();
                        output.push(GeometryProbeEvent::Snapshot(snapshot));
                    }
                    Ok(GeometryReport::WindowPixels(value)) => {
                        self.state.capabilities.observe_window_pixels_from_probe(value);
                        let snapshot = self.reconcile();
                        output.push(GeometryProbeEvent::Snapshot(snapshot));
                    }
                    Err(error) => {
                        self.state.capabilities.invalidate_geometry();
                        output.push(GeometryProbeEvent::Malformed { kind, error });
                        output.push(GeometryProbeEvent::Snapshot(self.snapshot()));
                    }
                }
            }
            ProbeEvent::TimedOut { token, .. }
            | ProbeEvent::Cancelled { token, .. }
            | ProbeEvent::Closed { token, .. }
            | ProbeEvent::Rejected { token, .. } => {
                self.clear_token(*token);
            }
            ProbeEvent::StaleGeneration { .. }
            | ProbeEvent::Duplicate { .. }
            | ProbeEvent::Late { .. } => {}
        }
        self.push_events(output);
    }

    fn reconcile(&mut self) -> GeometrySnapshot {
        let _ = self.state.capabilities.reconcile_with_size(self.state.size);
        self.snapshot()
    }

    fn token_for_kind(&self, kind: GeometryProbeKind) -> Option<ProbeToken> {
        match kind {
            GeometryProbeKind::CellDimensions => self.state.cell_token,
            GeometryProbeKind::WindowPixels => self.state.window_token,
        }
    }

    fn set_token(&mut self, kind: GeometryProbeKind, token: Option<ProbeToken>) {
        match kind {
            GeometryProbeKind::CellDimensions => self.state.cell_token = token,
            GeometryProbeKind::WindowPixels => self.state.window_token = token,
        }
    }

    fn clear_token(&mut self, token: ProbeToken) {
        if self.state.cell_token == Some(token) {
            self.state.cell_token = None;
        }
        if self.state.window_token == Some(token) {
            self.state.window_token = None;
        }
    }

    fn push_events(&mut self, events: Vec<GeometryProbeEvent>) {
        for event in events {
            if self.state.events.len() < 64 {
                self.state.events.push_back(event);
            }
        }
    }
}

impl ProbeEventSink for GeometryProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        if start.generation != self.state.generation {
            return;
        }
        let Some(kind) = kind_from_name(&start.name) else { return };
        self.set_token(kind, Some(start.token));
        if let Some(index) = self.state.pending.iter().position(|pending| *pending == kind) {
            let _ = self.state.pending.remove(index);
        }
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_event(event);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }

    fn probe_resized(&mut self, size: TerminalSize) {
        if size.is_valid() {
            self.state.size = size;
        }
    }
}

fn event_token(event: &ProbeEvent) -> ProbeToken {
    match event {
        ProbeEvent::Completed { token, .. }
        | ProbeEvent::TimedOut { token, .. }
        | ProbeEvent::Cancelled { token, .. }
        | ProbeEvent::Closed { token, .. }
        | ProbeEvent::Rejected { token, .. }
        | ProbeEvent::StaleGeneration { token, .. }
        | ProbeEvent::Duplicate { token, .. }
        | ProbeEvent::Late { token, .. } => *token,
    }
}

fn event_belongs_to_generation(event: &ProbeEvent, generation: &ProbeGeneration) -> bool {
    match event {
        ProbeEvent::Completed { generation: event_generation, .. }
        | ProbeEvent::TimedOut { generation: event_generation, .. }
        | ProbeEvent::Cancelled { generation: event_generation, .. }
        | ProbeEvent::Closed { generation: event_generation, .. }
        | ProbeEvent::Duplicate { generation: event_generation, .. }
        | ProbeEvent::Late { generation: event_generation, .. } => event_generation == generation,
        ProbeEvent::Rejected { .. } => true,
        ProbeEvent::StaleGeneration { expected, .. } => expected == generation,
    }
}

fn kind_from_name(name: &str) -> Option<GeometryProbeKind> {
    match name {
        CELL_PROBE_NAME => Some(GeometryProbeKind::CellDimensions),
        WINDOW_PROBE_NAME => Some(GeometryProbeKind::WindowPixels),
        _ => None,
    }
}

fn parse_dimension(value: &str) -> Result<u32, GeometryReportError> {
    let parsed = value.parse::<u32>().map_err(|_| GeometryReportError::InvalidDimension)?;
    if parsed == 0 { Err(GeometryReportError::ZeroDimension) } else { Ok(parsed) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TerminalIo;
    use crate::testing::{FakeTerminalAction, FakeTerminalPeer};

    fn limits() -> ProbeLimits {
        ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT }
    }

    fn records(
        peer: &mut FakeTerminalPeer,
        probe: &mut GeometryProbe,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Vec<GeometryProbeEvent> {
        probe.poll(dispatcher, peer.poll_events(), at_ms).expect("geometry records")
    }

    #[test]
    fn report_decoder_accepts_height_then_width_and_rejects_bad_fields() {
        assert_eq!(
            GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;16;8"),
            Ok(GeometryReport::CellDimensions(CellDimensions::new(8, 16)))
        );
        assert_eq!(
            GeometryProbe::parse_report(GeometryProbeKind::WindowPixels, "4;480;800"),
            Ok(GeometryReport::WindowPixels(WindowPixels::new(800, 480)))
        );
        assert_eq!(
            GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;0;8"),
            Err(GeometryReportError::ZeroDimension)
        );
        assert_eq!(
            GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, "6;16"),
            Err(GeometryReportError::InvalidFieldCount)
        );
    }

    #[test]
    fn fake_peer_completes_out_of_order_and_reconciles_current_size() {
        let mut peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", 20, 0),
            FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 5, 0),
        ])
        .expect("script");
        let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
        let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
        let starts = probe.start(&mut dispatcher, 0).expect("starts");
        assert_eq!(starts.len(), 2);
        for start in &starts {
            peer.write(&start.query).expect("query");
        }
        peer.advance(5);
        let _ = records(&mut peer, &mut probe, &mut dispatcher, 5);
        assert!(!probe.supports_compositing());
        peer.advance(15);
        let _ = records(&mut peer, &mut probe, &mut dispatcher, 20);
        assert!(probe.supports_compositing());
        assert_eq!(probe.capabilities().cell_dimensions(), Some(CellDimensions::new(8, 16)));
        assert_eq!(probe.capabilities().window_pixels(), Some(WindowPixels::new(800, 480)));
        assert_eq!(
            probe.capabilities().ledger().get(crate::CELL_DIMENSIONS_FEATURE).source,
            crate::CapabilityEvidenceSource::ProbeReply
        );
    }

    #[test]
    fn default_capacity_admits_queries_serially() {
        let mut probe =
            GeometryProbe::new(TerminalSize::new(80, 24), ProbeLimits::DEFAULT).expect("probe");
        let mut dispatcher = crate::ProbeDispatcher::new(ProbeLimits::DEFAULT).expect("dispatcher");
        let first = probe.start(&mut dispatcher, 10).expect("first query");
        assert_eq!(first.len(), 1);
        assert!(probe.has_pending_queries());
        assert_eq!(probe.start(&mut dispatcher, 10).expect("capacity is deferred").len(), 0);
    }

    #[test]
    fn malformed_and_contradictory_reports_fail_closed() {
        let mut malformed_peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480t", 0, 0),
            FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 0, 0),
        ])
        .expect("script");
        let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
        let mut malformed =
            GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
        let starts = malformed.start(&mut dispatcher, 0).expect("starts");
        for start in &starts {
            malformed_peer.write(&start.query).expect("query");
        }
        let events = records(&mut malformed_peer, &mut malformed, &mut dispatcher, 1);
        assert!(events.iter().any(|event| matches!(
            event,
            GeometryProbeEvent::Malformed { kind: GeometryProbeKind::WindowPixels, .. }
        )));
        assert!(!malformed.supports_compositing());

        let mut contradictory =
            GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
        contradictory.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
        contradictory.state.capabilities.observe_window_pixels(WindowPixels::new(801, 480));
        assert_eq!(contradictory.reconcile().confidence, GeometryConfidence::Contradictory);
        assert!(!contradictory.supports_compositing());
    }

    #[test]
    fn resize_and_reconnect_clear_derived_dimensions_before_reacquiring() {
        let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
        probe.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
        probe.state.capabilities.observe_window_pixels(WindowPixels::new(800, 480));
        let _ = probe.reconcile();
        assert!(probe.supports_compositing());
        let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
        let events = probe.resize(&mut dispatcher, TerminalSize::new(80, 24), 1).expect("resize");
        assert!(events.is_empty());
        assert_eq!(probe.capabilities().cell_dimensions(), None);
        assert_eq!(probe.capabilities().window_pixels(), None);
        assert!(!probe.supports_compositing());
        assert_eq!(probe.generation().session(), 1);
        assert!(probe.has_pending_queries());
    }

    #[test]
    fn alignment_witness_is_published_and_fenced_with_geometry_generation() {
        let mut probe = GeometryProbe::new(TerminalSize::new(80, 24), limits()).expect("probe");
        probe.state.capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
        probe.state.capabilities.observe_window_pixels(WindowPixels::new(640, 384));
        let capture = CapabilityEvidenceRecord::new(
            crate::CapabilityEvidence::Supported,
            crate::CapabilityEvidenceSource::Capture,
            crate::CapabilityConfidence::Observed,
            0,
            0,
        );
        assert!(probe.observe_native_text_alignment(1, capture));

        assert!(probe.supports_native_text_alignment());
        assert_eq!(
            probe.snapshot().native_text_alignment,
            probe.capabilities().native_text_alignment()
        );
        assert_eq!(probe.snapshot().native_text_alignment_capture_id, Some(1));

        let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
        let _ = probe.resize(&mut dispatcher, TerminalSize::new(80, 24), 1).expect("resize");
        assert!(!probe.supports_native_text_alignment());
        assert!(probe.snapshot().native_text_alignment.is_none());
        assert!(probe.snapshot().native_text_alignment_capture_id.is_none());
    }

    #[test]
    fn fake_resize_record_changes_generation_and_clears_geometry() {
        let mut peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;800t", 0, 0),
            FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;16;8t", 0, 0),
            FakeTerminalAction::resize(80, 24, 0),
            FakeTerminalAction::reply_for(b"\x1b[14t", b"\x1b[4;480;640t", 0, 0),
            FakeTerminalAction::reply_for(b"\x1b[16t", b"\x1b[6;20;8t", 0, 0),
        ])
        .expect("script");
        let mut dispatcher = crate::ProbeDispatcher::new(limits()).expect("dispatcher");
        let mut probe = GeometryProbe::new(TerminalSize::new(100, 30), limits()).expect("probe");
        let starts = probe.start(&mut dispatcher, 0).expect("starts");
        for start in &starts {
            peer.write(&start.query).expect("query");
        }
        let _ = records(&mut peer, &mut probe, &mut dispatcher, 1);
        assert!(probe.supports_compositing());

        peer.write(b"resize").expect("resize action");
        let resize_records = peer.poll_events();
        assert!(matches!(
            resize_records.as_slice(),
            [record]
                if record.session_generation == 0
                    && record.event == crate::InputEvent::Resize(TerminalSize::new(80, 24))
        ));
        assert_eq!(peer.session_generation(), 1);
        probe.poll(&mut dispatcher, resize_records, 2).expect("resize record");
        assert_eq!(probe.generation().session(), 1);
        assert_eq!(probe.size(), TerminalSize::new(80, 24));
        assert_eq!(probe.capabilities().cell_dimensions(), None);
        assert_eq!(probe.capabilities().window_pixels(), None);
        assert!(!probe.supports_compositing());

        let starts = probe.start(&mut dispatcher, 3).expect("reacquire");
        assert_eq!(starts.len(), 2);
        for start in &starts {
            peer.write(&start.query).expect("reacquire query");
        }
        let _ = records(&mut peer, &mut probe, &mut dispatcher, 4);
        assert!(probe.supports_compositing());
        assert_eq!(probe.cell_dimensions(), Some(CellDimensions::new(8, 20)));
        assert_eq!(probe.window_pixels(), Some(WindowPixels::new(640, 480)));
    }
}
