//! Ordered terminal routes and their conservative effective capabilities.
//!
//! A route is the complete path between the application and the terminal. A
//! capability is usable only when every hop in that path preserves it. Names,
//! process metadata, and environment declarations identify a hop but never
//! grant a capability; callers must provide explicit capability evidence.

use core::fmt;

use crate::TerminalSize;
use crate::capabilities::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, TerminalCapabilities, TerminalColorDepth,
};

/// Maximum number of hops admitted in one terminal route.
pub const MAX_TERMINAL_ROUTE_HOPS: usize = 32;

/// Canonical capability key for route-preserved graphics/media.
pub const CAPABILITY_IMAGES: &str = "images";

/// Selects the terminal region owned by a session.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TerminalScreenMode {
    /// Use and restore the terminal's alternate screen buffer.
    #[default]
    AlternateScreen,
    /// Render on a reserved region of the main screen.
    MainScreen,
    /// Render in a footer region of the main screen.
    SplitFooter,
}

/// Compatibility spelling for [`TerminalScreenMode`].
pub type ScreenMode = TerminalScreenMode;

/// Default footer height for [`TerminalScreenMode::SplitFooter`].
pub const DEFAULT_SCREEN_FOOTER_HEIGHT: u16 = 12;

/// Terminal and render-region dimensions for one screen ownership mode.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalScreenGeometry {
    /// Full terminal dimensions.
    pub terminal: TerminalSize,
    /// Dimensions exposed to the renderer.
    pub render: TerminalSize,
    /// Zero-based row offset of the renderer region.
    pub render_offset: u16,
    /// Requested footer height after normalization.
    pub footer_height: u16,
    /// Footer height capped to the terminal height.
    pub effective_footer_height: u16,
    /// Selected screen ownership mode.
    pub mode: TerminalScreenMode,
}

impl TerminalScreenGeometry {
    /// Calculate legal render dimensions for a terminal size.
    #[must_use]
    pub const fn new(mode: TerminalScreenMode, terminal: TerminalSize, footer_height: u16) -> Self {
        let footer_height =
            if footer_height == 0 { DEFAULT_SCREEN_FOOTER_HEIGHT } else { footer_height };
        let split = matches!(mode, TerminalScreenMode::SplitFooter);
        let effective_footer_height = if split {
            if footer_height < terminal.rows { footer_height } else { terminal.rows }
        } else {
            0
        };
        let render_rows = if split { effective_footer_height } else { terminal.rows };
        let render_offset = if split { terminal.rows - effective_footer_height } else { 0 };
        Self {
            terminal,
            render: TerminalSize::new(terminal.columns, render_rows),
            render_offset,
            footer_height,
            effective_footer_height,
            mode,
        }
    }

    /// Return the complete terminal dimensions.
    #[must_use]
    pub const fn terminal_size(self) -> TerminalSize {
        self.terminal
    }

    /// Return the renderer's dimensions.
    #[must_use]
    pub const fn render_size(self) -> TerminalSize {
        self.render
    }

    /// Return the terminal width.
    #[must_use]
    pub const fn terminal_width(self) -> u16 {
        self.terminal.columns
    }

    /// Return the terminal height.
    #[must_use]
    pub const fn terminal_height(self) -> u16 {
        self.terminal.rows
    }

    /// Return the renderer width.
    #[must_use]
    pub const fn render_width(self) -> u16 {
        self.render.columns
    }

    /// Return the renderer height.
    #[must_use]
    pub const fn render_height(self) -> u16 {
        self.render.rows
    }
}

impl TerminalScreenMode {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AlternateScreen => "alternate-screen",
            Self::MainScreen => "main-screen",
            Self::SplitFooter => "split-footer",
        }
    }
}

impl fmt::Display for TerminalScreenMode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// A transport or terminal layer in an ordered route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalRouteHopKind {
    /// A local pseudo-terminal boundary.
    LocalPty,
    /// An SSH transport boundary.
    Ssh,
    /// A tmux multiplexer boundary.
    Tmux,
    /// A Zellij multiplexer boundary.
    Zellij,
    /// A Mosh transport boundary.
    Mosh,
    /// A Windows ConPTY boundary.
    ConPty,
    /// The terminal emulator at the end of the route.
    Terminal,
}

impl TerminalRouteHopKind {
    /// Return the stable lower-case identity used in diagnostics.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LocalPty => "local-pty",
            Self::Ssh => "ssh",
            Self::Tmux => "tmux",
            Self::Zellij => "zellij",
            Self::Mosh => "mosh",
            Self::ConPty => "conpty",
            Self::Terminal => "terminal",
        }
    }
}

impl fmt::Display for TerminalRouteHopKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Optional identity metadata for one route hop.
///
/// These values are hints only. They are retained for diagnostics and route
/// identity, but cannot enable a capability without explicit evidence.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct TerminalRouteMetadata {
    /// Terminal identity reported by the host or environment.
    pub terminal_name: Option<String>,
    /// Process identity reported by the host.
    pub process_name: Option<String>,
    /// Environment identity reported by the host.
    pub environment: Option<String>,
}

impl TerminalRouteMetadata {
    /// Construct empty, non-authoritative metadata.
    #[must_use]
    pub const fn empty() -> Self {
        Self { terminal_name: None, process_name: None, environment: None }
    }
}

/// Graphics capability evidence preserved by a route hop.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalGraphicsCapabilities {
    /// Generation-scoped canonical image capability evidence.
    pub images: CapabilityEvidenceRecord,
}

impl TerminalGraphicsCapabilities {
    /// Construct supported graphics evidence for a session generation.
    #[must_use]
    pub const fn supported_for(session_generation: u64) -> Self {
        Self {
            images: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::Configuration,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
        }
    }

    /// Construct unavailable graphics evidence for a session generation.
    #[must_use]
    pub const fn unavailable_for(session_generation: u64) -> Self {
        Self { images: CapabilityEvidenceRecord::unknown(session_generation) }
    }

    /// Return whether route-scoped image evidence enables graphics.
    #[must_use]
    pub const fn supports_images(&self, session_generation: u64) -> bool {
        self.images.is_current(session_generation) && self.images.enables()
    }

    /// Return whether Kitty graphics are safe for this route.
    ///
    /// Kitty and Sixel share the canonical `images` capability until a
    /// protocol-specific graphics contract exists.
    #[must_use]
    pub const fn supports_kitty(&self, session_generation: u64) -> bool {
        self.supports_images(session_generation)
    }

    /// Return whether Sixel graphics are safe for this route.
    #[must_use]
    pub const fn supports_sixel(&self, session_generation: u64) -> bool {
        self.supports_images(session_generation)
    }

    fn intersect(&self, other: &Self, session_generation: u64) -> Self {
        Self { images: self.images.intersect(other.images, session_generation) }
    }

    fn without_graphics(&self, session_generation: u64) -> Self {
        Self {
            images: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::UserDisable,
                CapabilityConfidence::Confirmed,
                session_generation,
                self.images.revision,
            ),
        }
    }
}

/// Capabilities that survive every hop in a terminal route.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalRouteCapabilities {
    /// Generation-scoped input, control, text, and color capability evidence.
    pub terminal: CapabilityLedger,
    /// Typed color-depth evidence paired with the terminal ledger generation.
    pub color_depth: TerminalColorDepth,
    color_depth_generation: u64,
    /// Generation-scoped non-cell graphics capability evidence.
    pub graphics: TerminalGraphicsCapabilities,
}

impl TerminalRouteCapabilities {
    /// Construct fully supported capabilities for a session generation.
    #[must_use]
    pub fn supported() -> Self {
        Self::supported_for(0)
    }

    /// Construct fully supported capabilities for a session generation.
    #[must_use]
    pub fn supported_for(session_generation: u64) -> Self {
        Self::from_terminal_for(session_generation, TerminalCapabilities::supported())
    }

    /// Construct capabilities with no optional behavior enabled.
    #[must_use]
    pub fn unavailable() -> Self {
        Self::unavailable_for(0)
    }

    /// Construct unavailable capabilities for a session generation.
    #[must_use]
    pub fn unavailable_for(session_generation: u64) -> Self {
        Self {
            terminal: CapabilityLedger::new(session_generation),
            color_depth: TerminalColorDepth::Monochrome,
            color_depth_generation: session_generation,
            graphics: TerminalGraphicsCapabilities::unavailable_for(session_generation),
        }
    }

    /// Resolve platform capabilities into generation-scoped route evidence.
    #[must_use]
    pub fn from_terminal_for(session_generation: u64, terminal: TerminalCapabilities) -> Self {
        Self {
            terminal: terminal_ledger(session_generation, terminal),
            color_depth: terminal.color_depth,
            color_depth_generation: session_generation,
            graphics: TerminalGraphicsCapabilities::unavailable_for(session_generation),
        }
    }

    /// Intersect route capabilities conservatively.
    #[must_use]
    pub fn intersect(&self, other: &Self, session_generation: u64) -> Self {
        let color_depth = self
            .scoped_to(session_generation)
            .terminal_capabilities()
            .intersect(other.scoped_to(session_generation).terminal_capabilities())
            .color_depth;
        Self {
            terminal: intersect_ledgers(&self.terminal, &other.terminal, session_generation),
            color_depth,
            color_depth_generation: session_generation,
            graphics: self.graphics.intersect(&other.graphics, session_generation),
        }
    }

    /// Alias for [`Self::intersect`] using noun-style terminology.
    #[must_use]
    pub fn intersection(&self, other: &Self, session_generation: u64) -> Self {
        self.intersect(other, session_generation)
    }

    /// Disable graphics while retaining the hop's cell-terminal capabilities.
    #[must_use]
    pub fn without_graphics(mut self) -> Self {
        let generation = self.terminal.session_generation();
        self.graphics = self.graphics.without_graphics(generation);
        self
    }

    /// Return the active session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.terminal.session_generation()
    }

    /// Return one generation-scoped capability record.
    #[must_use]
    pub fn record(&self, capability: &str) -> CapabilityEvidenceRecord {
        if capability == CAPABILITY_IMAGES {
            self.graphics.images
        } else {
            self.terminal.get(capability)
        }
    }

    /// Return route evidence for synchronized output.
    #[must_use]
    pub fn synchronized_output_evidence(&self) -> CapabilityEvidenceRecord {
        self.record("synchronized-output")
    }

    /// Return whether synchronized output is explicitly preserved by this route.
    #[must_use]
    pub fn supports_synchronized_output(&self) -> bool {
        self.supports("synchronized-output")
    }

    /// Return whether one capability is explicitly enabled for this generation.
    #[must_use]
    pub fn supports(&self, capability: &str) -> bool {
        let generation = self.session_generation();
        let record = self.record(capability);
        record.is_current(generation) && record.enables()
    }

    /// Return derived terminal capabilities for compatibility with platform APIs.
    #[must_use]
    pub fn terminal_capabilities(&self) -> TerminalCapabilities {
        let color_depth = if self.color_depth_generation == self.terminal.session_generation() {
            self.color_depth
        } else {
            TerminalColorDepth::Monochrome
        };
        terminal_capabilities_from_ledger(&self.terminal, color_depth)
    }

    fn scoped_to(&self, session_generation: u64) -> Self {
        let mut terminal = CapabilityLedger::new(session_generation);
        for (capability, record) in self.terminal.records() {
            let record = if record.is_current(session_generation) {
                *record
            } else {
                CapabilityEvidenceRecord::unknown(session_generation)
            };
            let _ = terminal.merge(capability, record);
        }
        let images = if self.graphics.images.is_current(session_generation) {
            self.graphics.images
        } else {
            CapabilityEvidenceRecord::unknown(session_generation)
        };
        let color_depth = if self.terminal.session_generation() == session_generation
            && self.color_depth_generation == session_generation
        {
            self.color_depth
        } else {
            TerminalColorDepth::Monochrome
        };
        Self {
            terminal,
            color_depth,
            color_depth_generation: session_generation,
            graphics: TerminalGraphicsCapabilities { images },
        }
    }
}

impl Default for TerminalRouteCapabilities {
    fn default() -> Self {
        Self::unavailable()
    }
}

impl From<TerminalCapabilities> for TerminalRouteCapabilities {
    fn from(terminal: TerminalCapabilities) -> Self {
        Self::from_terminal_for(0, terminal)
    }
}

fn terminal_ledger(
    session_generation: u64,
    capabilities: TerminalCapabilities,
) -> CapabilityLedger {
    let mut ledger = CapabilityLedger::new(session_generation);
    let values = [
        ("raw-mode", capabilities.raw_mode),
        ("alternate-screen", capabilities.alternate_screen),
        ("color", capabilities.color),
        ("unicode", capabilities.unicode),
        ("keyboard", capabilities.keyboard),
        ("cursor", capabilities.cursor),
        ("synchronized-output", capabilities.synchronized_output),
        ("mouse", capabilities.mouse),
        ("bracketed-paste", capabilities.bracketed_paste),
    ];
    for (capability, supported) in values {
        let state =
            if supported { CapabilityEvidence::Supported } else { CapabilityEvidence::Unsupported };
        let _ = ledger.observe(
            capability,
            state,
            CapabilityEvidenceSource::Platform,
            CapabilityConfidence::Confirmed,
        );
    }
    ledger
}

fn intersect_ledgers(
    left: &CapabilityLedger,
    right: &CapabilityLedger,
    session_generation: u64,
) -> CapabilityLedger {
    let mut ledger = CapabilityLedger::new(session_generation);
    let mut capabilities = std::collections::BTreeSet::new();
    capabilities.extend(left.records().map(|(capability, _)| capability));
    capabilities.extend(right.records().map(|(capability, _)| capability));
    for capability in capabilities {
        let record = left.get(capability).intersect(right.get(capability), session_generation);
        let _ = ledger.merge(capability, record);
    }
    ledger
}

fn terminal_capabilities_from_ledger(
    ledger: &CapabilityLedger,
    color_depth: TerminalColorDepth,
) -> TerminalCapabilities {
    let generation = ledger.session_generation();
    let supports = |capability: &str| {
        let record = ledger.get(capability);
        record.is_current(generation) && record.enables()
    };
    let color = supports("color");
    TerminalCapabilities {
        raw_mode: supports("raw-mode"),
        alternate_screen: supports("alternate-screen"),
        color,
        color_depth: if color { color_depth } else { TerminalColorDepth::Monochrome },
        unicode: supports("unicode"),
        keyboard: supports("keyboard"),
        cursor: supports("cursor"),
        synchronized_output: supports("synchronized-output"),
        mouse: supports("mouse"),
        bracketed_paste: supports("bracketed-paste"),
    }
}

/// One explicitly modeled hop in a terminal route.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalRouteHop {
    /// Hop category.
    pub kind: TerminalRouteHopKind,
    /// Stable or host-provided hop name.
    pub name: String,
    /// Explicit mediator or adapter version, when available.
    pub version: Option<String>,
    /// Explicit mediator options. Empty means no options were declared.
    pub options: Vec<String>,
    /// Non-authoritative host/process/environment metadata.
    pub metadata: TerminalRouteMetadata,
    /// Capability evidence explicitly assigned to this hop.
    pub capabilities: TerminalRouteCapabilities,
}

impl TerminalRouteHop {
    /// Construct a hop from explicit identity and capability evidence.
    ///
    /// Mosh is a transport boundary that does not preserve terminal graphics;
    /// its graphics are disabled even when a caller supplied outer-terminal
    /// capabilities. This prevents Kitty support from leaking through Mosh.
    #[must_use]
    pub fn new(
        kind: TerminalRouteHopKind,
        name: impl Into<String>,
        version: Option<String>,
        options: Vec<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        let capabilities = capabilities.into();
        let capabilities = if kind == TerminalRouteHopKind::Mosh {
            capabilities.without_graphics()
        } else {
            capabilities
        };
        Self {
            kind,
            name: name.into(),
            version,
            options,
            metadata: TerminalRouteMetadata::empty(),
            capabilities,
        }
    }

    /// Construct an identity-only hint. Hints resolve to unavailable evidence.
    #[must_use]
    pub fn hinted(kind: TerminalRouteHopKind, name: impl Into<String>) -> Self {
        Self::new(kind, name, None, Vec::new(), TerminalRouteCapabilities::unavailable())
    }

    /// Attach non-authoritative host metadata without changing capabilities.
    #[must_use]
    pub fn with_metadata(mut self, metadata: TerminalRouteMetadata) -> Self {
        self.metadata = metadata;
        self
    }

    /// Construct a local PTY hop with explicit capabilities.
    #[must_use]
    pub fn local_pty(capabilities: impl Into<TerminalRouteCapabilities>) -> Self {
        Self::new(TerminalRouteHopKind::LocalPty, "local-pty", None, Vec::new(), capabilities)
    }

    /// Construct an SSH hop with explicit capabilities.
    #[must_use]
    pub fn ssh(
        version: Option<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(TerminalRouteHopKind::Ssh, "ssh", version, Vec::new(), capabilities)
    }

    /// Construct a tmux mediator with explicit version and options.
    #[must_use]
    pub fn tmux(
        version: impl Into<String>,
        options: Vec<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(TerminalRouteHopKind::Tmux, "tmux", Some(version.into()), options, capabilities)
    }

    /// Construct a Zellij mediator with explicit version and options.
    #[must_use]
    pub fn zellij(
        version: impl Into<String>,
        options: Vec<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(
            TerminalRouteHopKind::Zellij,
            "zellij",
            Some(version.into()),
            options,
            capabilities,
        )
    }

    /// Construct a Mosh hop. Mosh does not preserve terminal graphics.
    #[must_use]
    pub fn mosh(
        version: Option<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(TerminalRouteHopKind::Mosh, "mosh", version, Vec::new(), capabilities)
    }

    /// Construct a ConPTY hop with explicit adapter/build evidence.
    #[must_use]
    pub fn conpty(
        version: Option<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(TerminalRouteHopKind::ConPty, "conpty", version, Vec::new(), capabilities)
    }

    /// Construct the terminal emulator hop with explicit capabilities.
    #[must_use]
    pub fn terminal(
        name: impl Into<String>,
        capabilities: impl Into<TerminalRouteCapabilities>,
    ) -> Self {
        Self::new(TerminalRouteHopKind::Terminal, name, None, Vec::new(), capabilities)
    }

    /// Return whether this hop is a versioned mediator.
    #[must_use]
    pub const fn is_mediator(&self) -> bool {
        matches!(self.kind, TerminalRouteHopKind::Tmux | TerminalRouteHopKind::Zellij)
    }
}

/// Why a route replacement was rejected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalRouteError {
    /// A route must contain at least one hop.
    Empty,
    /// The route exceeded [`MAX_TERMINAL_ROUTE_HOPS`].
    TooManyHops,
    /// A replacement attempted to reuse an old generation for a changed route
    /// or move the session generation backwards.
    StaleGeneration,
}

impl fmt::Display for TerminalRouteError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Empty => "terminal route must contain at least one hop",
            Self::TooManyHops => "terminal route exceeds the hop limit",
            Self::StaleGeneration => "terminal route session generation moved backwards",
        })
    }
}

impl std::error::Error for TerminalRouteError {}

/// A placement witness tied to one route/session generation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlacementResidency {
    /// Session generation that produced the placement.
    pub session_generation: u64,
}

impl PlacementResidency {
    /// Create a valid placement witness for a generation.
    #[must_use]
    pub const fn new(session_generation: u64) -> Self {
        Self { session_generation }
    }

    /// Return whether the witness is valid for the supplied generation.
    #[must_use]
    pub const fn is_current(self, session_generation: u64) -> bool {
        self.session_generation == session_generation
    }
}

/// An ordered terminal route and the capabilities safe across every hop.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalRouteStack {
    session_generation: u64,
    hops: Vec<TerminalRouteHop>,
    effective_capabilities: TerminalRouteCapabilities,
    placement_residency: Option<PlacementResidency>,
    screen_mode: TerminalScreenMode,
}

impl TerminalRouteStack {
    /// Construct a route stack after validating its bounded topology.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalRouteError::Empty`] for an empty topology and
    /// [`TerminalRouteError::TooManyHops`] when the route exceeds the bound.
    pub fn new(
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<Self, TerminalRouteError> {
        validate_hops(&hops)?;
        let effective_capabilities = intersect_hops(&hops, session_generation);
        Ok(Self {
            session_generation,
            hops,
            effective_capabilities,
            placement_residency: None,
            screen_mode: TerminalScreenMode::default(),
        })
    }

    /// Return the active session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the route generation used by route-scoped evidence.
    #[must_use]
    pub const fn route_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the screen ownership mode selected for this route.
    #[must_use]
    pub const fn screen_mode(&self) -> TerminalScreenMode {
        self.screen_mode
    }

    /// Select a screen ownership mode without changing route evidence.
    #[must_use]
    pub const fn with_screen_mode(mut self, mode: TerminalScreenMode) -> Self {
        self.screen_mode = mode;
        self
    }

    /// Change screen ownership mode while retaining route evidence.
    pub const fn set_screen_mode(&mut self, mode: TerminalScreenMode) {
        self.screen_mode = mode;
    }

    /// Return the ordered route hops from the application toward the terminal.
    #[must_use]
    pub fn hops(&self) -> &[TerminalRouteHop] {
        &self.hops
    }

    /// Return the conservative capability intersection for this route.
    #[must_use]
    pub fn effective_capabilities(&self) -> TerminalRouteCapabilities {
        self.effective_capabilities.clone()
    }

    /// Return the current placement witness, if one has been admitted.
    #[must_use]
    pub const fn placement_residency(&self) -> Option<PlacementResidency> {
        self.placement_residency
    }

    /// Admit a placement for the current route generation.
    #[must_use]
    pub const fn admit_placement(&mut self) -> PlacementResidency {
        let residency = PlacementResidency::new(self.session_generation);
        self.placement_residency = Some(residency);
        residency
    }

    /// Replace the route and invalidate all route-scoped placement residency.
    ///
    /// Immutable application resources are not held by this stack and therefore
    /// are unaffected; only route-scoped placement state is discarded.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalRouteError::StaleGeneration`] when the replacement
    /// generation is older than the active generation, or the relevant topology
    /// validation error.
    pub fn replace_route(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        validate_hops(&hops)?;
        let changed_topology = hops != self.hops;
        if session_generation < self.session_generation
            || (session_generation == self.session_generation && changed_topology)
        {
            return Err(TerminalRouteError::StaleGeneration);
        }
        let changed = session_generation != self.session_generation || changed_topology;
        if changed {
            self.session_generation = session_generation;
            self.effective_capabilities = intersect_hops(&hops, session_generation);
            self.hops = hops;
            self.placement_residency = None;
        }
        Ok(changed)
    }

    /// Begin a new route generation, invalidating route-scoped placements.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::replace_route`].
    pub fn begin_route(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        self.replace_route(session_generation, hops)
    }

    /// Begin a new session generation, invalidating route-scoped placements.
    ///
    /// # Errors
    ///
    /// Returns the same validation errors as [`Self::replace_route`].
    pub fn begin_session(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        self.replace_route(session_generation, hops)
    }

    /// Invalidate placement residency without changing immutable route data.
    pub fn invalidate_placements(&mut self) {
        self.placement_residency = None;
    }

    /// Return the effective cell-terminal capabilities without graphics.
    #[must_use]
    pub fn effective_terminal_capabilities(&self) -> TerminalCapabilities {
        self.effective_capabilities.terminal_capabilities()
    }

    /// Return the effective graphics capabilities for this route.
    #[must_use]
    pub fn effective_graphics_capabilities(&self) -> TerminalGraphicsCapabilities {
        self.effective_capabilities.graphics.clone()
    }

    /// Return the effective safe intersection for this route.
    #[must_use]
    pub fn safe_intersection(&self) -> TerminalRouteCapabilities {
        self.effective_capabilities.clone()
    }
}

/// Route state that retains immutable application resources across route changes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TerminalRouteSession<R> {
    resources: R,
    route: TerminalRouteStack,
}

impl<R> TerminalRouteSession<R> {
    /// Construct a route session with immutable application resources.
    #[must_use]
    pub const fn new(resources: R, route: TerminalRouteStack) -> Self {
        Self { resources, route }
    }

    /// Return immutable application resources.
    #[must_use]
    pub const fn resources(&self) -> &R {
        &self.resources
    }

    /// Return the route stack.
    #[must_use]
    pub const fn route(&self) -> &TerminalRouteStack {
        &self.route
    }

    /// Return mutable route state while retaining application resources.
    pub const fn route_mut(&mut self) -> &mut TerminalRouteStack {
        &mut self.route
    }

    /// Replace the route without dropping immutable application resources.
    ///
    /// # Errors
    ///
    /// Returns the route replacement validation error from the contained stack.
    pub fn replace_route(
        &mut self,
        session_generation: u64,
        hops: Vec<TerminalRouteHop>,
    ) -> Result<bool, TerminalRouteError> {
        self.route.replace_route(session_generation, hops)
    }
}

fn validate_hops(hops: &[TerminalRouteHop]) -> Result<(), TerminalRouteError> {
    if hops.is_empty() {
        return Err(TerminalRouteError::Empty);
    }
    if hops.len() > MAX_TERMINAL_ROUTE_HOPS {
        return Err(TerminalRouteError::TooManyHops);
    }
    Ok(())
}

fn intersect_hops(hops: &[TerminalRouteHop], session_generation: u64) -> TerminalRouteCapabilities {
    let Some(first) = hops.first() else {
        return TerminalRouteCapabilities::unavailable_for(session_generation);
    };
    hops.iter().skip(1).fold(first.capabilities.scoped_to(session_generation), |effective, hop| {
        effective.intersect(&hop.capabilities, session_generation)
    })
}

#[cfg(test)]
mod tests {
    use super::{
        CAPABILITY_IMAGES, MAX_TERMINAL_ROUTE_HOPS, TerminalRouteCapabilities, TerminalRouteError,
        TerminalRouteHop, TerminalRouteHopKind, TerminalRouteMetadata, TerminalRouteSession,
        TerminalRouteStack, TerminalScreenMode,
    };
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, CapabilityTier, CompositionCapabilities, DowngradeReason,
        DowngradeReasonCode, GraphicsCapabilityProfile, InputCapabilities, InputEvent, InputParser,
        Key, LifecycleState, TerminalCapabilities, TerminalColorDepth, TerminalSession,
        TerminalTextGeometryCapabilities, TierEvidence, TierPolicy, TransferCapabilities,
        TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
        TransferRoute, TransferRouteEvidence,
    };

    fn route_capabilities() -> TerminalRouteCapabilities {
        TerminalRouteCapabilities::supported_for(1)
    }

    fn route_capabilities_for(session_generation: u64) -> TerminalRouteCapabilities {
        TerminalRouteCapabilities::supported_for(session_generation)
    }

    fn stack(hops: Vec<TerminalRouteHop>) -> TerminalRouteStack {
        TerminalRouteStack::new(1, hops).expect("valid route")
    }

    #[test]
    fn route_hops_table_preserves_explicit_route_kinds() {
        let cases = [
            (TerminalRouteHop::local_pty(route_capabilities()), TerminalRouteHopKind::LocalPty),
            (
                TerminalRouteHop::ssh(Some("9.8".into()), route_capabilities()),
                TerminalRouteHopKind::Ssh,
            ),
            (
                TerminalRouteHop::tmux("3.4", vec!["mouse".into()], route_capabilities()),
                TerminalRouteHopKind::Tmux,
            ),
            (
                TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities()),
                TerminalRouteHopKind::Zellij,
            ),
            (
                TerminalRouteHop::mosh(Some("1.4".into()), route_capabilities()),
                TerminalRouteHopKind::Mosh,
            ),
            (
                TerminalRouteHop::conpty(Some("10.0.22621".into()), route_capabilities()),
                TerminalRouteHopKind::ConPty,
            ),
            (
                TerminalRouteHop::terminal("kitty", route_capabilities()),
                TerminalRouteHopKind::Terminal,
            ),
        ];

        for (hop, kind) in cases {
            assert_eq!(hop.kind, kind);
        }
    }

    #[test]
    fn route_screen_mode_is_explicit_and_defaults_to_alternate_screen() {
        let mut route = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
        assert_eq!(route.screen_mode(), TerminalScreenMode::AlternateScreen);
        route.set_screen_mode(TerminalScreenMode::MainScreen);
        assert_eq!(route.screen_mode(), TerminalScreenMode::MainScreen);
        let split = route.clone().with_screen_mode(TerminalScreenMode::SplitFooter);
        assert_eq!(split.screen_mode(), TerminalScreenMode::SplitFooter);
        assert_eq!(route.screen_mode(), TerminalScreenMode::MainScreen);
    }

    #[test]
    fn mediator_versions_and_options_are_not_inferred() {
        let tmux = TerminalRouteHop::tmux("3.4", vec!["mouse".into()], route_capabilities());
        let zellij =
            TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities());

        assert_eq!(tmux.version.as_deref(), Some("3.4"));
        assert_eq!(tmux.options, ["mouse"]);
        assert_eq!(zellij.version.as_deref(), Some("0.40"));
        assert_eq!(zellij.options, ["pane_frames"]);
        assert!(tmux.is_mediator());
        assert!(zellij.is_mediator());

        let hinted = TerminalRouteHop::hinted(TerminalRouteHopKind::Tmux, "tmux").with_metadata(
            TerminalRouteMetadata {
                terminal_name: Some("kitty".into()),
                process_name: Some("tmux".into()),
                environment: Some("TERM=xterm-kitty".into()),
            },
        );
        assert_eq!(hinted.metadata.process_name.as_deref(), Some("tmux"));
        assert_eq!(hinted.capabilities, TerminalRouteCapabilities::unavailable());
    }

    #[test]
    fn safe_intersection_is_table_driven_for_route_boundaries() {
        let mut reduced = route_capabilities();
        let _ = reduced.terminal.observe(
            "mouse",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
        reduced.graphics.images = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
            1,
            0,
        );
        let cases = [
            (
                vec![
                    TerminalRouteHop::local_pty(reduced.clone()),
                    TerminalRouteHop::terminal("x", route_capabilities()),
                ],
                false,
                false,
            ),
            (
                vec![
                    TerminalRouteHop::ssh(None, route_capabilities()),
                    TerminalRouteHop::tmux("3.4", vec![], reduced.clone()),
                ],
                false,
                false,
            ),
            (
                vec![
                    TerminalRouteHop::local_pty(route_capabilities()),
                    TerminalRouteHop::zellij("0.40", vec![], reduced.clone()),
                ],
                false,
                false,
            ),
            (
                vec![
                    TerminalRouteHop::local_pty(route_capabilities()),
                    TerminalRouteHop::conpty(None, reduced.clone()),
                ],
                false,
                false,
            ),
            (
                vec![
                    TerminalRouteHop::local_pty(route_capabilities()),
                    TerminalRouteHop::terminal("x", reduced),
                ],
                false,
                false,
            ),
        ];

        for (hops, mouse, kitty) in cases {
            let capabilities = stack(hops).effective_capabilities();
            assert_eq!(capabilities.supports("mouse"), mouse);
            assert_eq!(capabilities.graphics.supports_kitty(1), kitty);
            assert!(capabilities.supports("color"));
        }
    }

    #[test]
    fn mosh_cannot_inherit_outer_kitty_graphics() {
        let route = stack(vec![
            TerminalRouteHop::terminal("kitty", route_capabilities()),
            TerminalRouteHop::mosh(None, route_capabilities()),
            TerminalRouteHop::local_pty(route_capabilities()),
        ]);

        assert!(!route.effective_capabilities().supports("images"));
        assert!(!route.hops()[1].capabilities.supports("images"));
    }

    #[test]
    fn mosh_forces_cell_output_while_retaining_controls_input_and_cleanup() {
        let generation = 7;
        let route = TerminalRouteStack::new(
            generation,
            vec![
                TerminalRouteHop::terminal("kitty", route_capabilities_for(generation)),
                TerminalRouteHop::mosh(None, route_capabilities_for(generation)),
                TerminalRouteHop::local_pty(route_capabilities_for(generation)),
            ],
        )
        .expect("valid Mosh route");
        let capabilities = route.safe_intersection();
        let terminal = capabilities.terminal_capabilities();
        let expected_terminal = TerminalCapabilities::supported();
        assert_eq!(terminal, expected_terminal);
        assert!(!capabilities.supports(CAPABILITY_IMAGES));
        assert!(!capabilities.graphics.supports_kitty(generation));
        assert!(!capabilities.graphics.supports_sixel(generation));

        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            generation,
            1,
        );
        let transfer = TransferCapabilities::from_observations(
            TransferRouteEvidence::new(TransferRoute::Local, evidence),
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                evidence,
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        let tier_evidence = TierEvidence::new(
            InputCapabilities::classic_for_session(generation),
            TerminalTextGeometryCapabilities::new(generation),
            GraphicsCapabilityProfile::supported(generation),
            transfer,
            CompositionCapabilities::supported(generation),
            capabilities,
        );
        assert_eq!(
            CapabilityTier::Media.failure_reason(&tier_evidence).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteImages)
        );
        assert_eq!(
            TierPolicy::resolve(CapabilityTier::Media, &tier_evidence).tier,
            Some(CapabilityTier::Cell)
        );

        let mut parser = InputParser::new();
        let records = parser.feed(b"\x1b[Imosh cell", 1).events;
        assert!(records.iter().any(|record| record.event == InputEvent::Focus(true)));
        assert!(records.iter().any(|record| record.event == InputEvent::Text("mosh cell".into())));
        let resize = parser.resize(120, 40, 2);
        assert!(resize.iter().any(|record| {
            record.event == InputEvent::Resize(crate::TerminalSize::new(120, 40))
        }));

        let mut io = crate::testing::FakeTerminalIo::default();
        io.push_input(b"\x1b[A");
        let mut session =
            TerminalSession::open_headless(io, crate::testing::FakeTerminalPlatform::default())
                .expect("headless cell route");
        assert_eq!(session.read_key(), Ok(Key::Up));
        session.write_frame(b"\x1b[2J\x1b[Hmosh-cell").expect("cell content and controls");
        session.set_synchronized_output(true).expect("synchronized output control");
        session.set_cursor_visible(false).expect("cursor control");
        session.restore().expect("cell cleanup");
        assert_eq!(session.state(), LifecycleState::Restored);

        let output = session.io().output();
        assert!(output.windows(b"mosh-cell".len()).any(|window| window == b"mosh-cell"));
        for marker in [b"\x1b_G".as_slice(), b"\x1bPq".as_slice(), b"\x1b]1337;File=".as_slice()] {
            assert!(!output.windows(marker.len()).any(|window| window == marker));
        }
    }

    #[test]
    fn nested_route_keeps_only_the_common_capabilities() {
        let mut inner = route_capabilities();
        let _ = inner.terminal.observe(
            "synchronized-output",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
        inner.graphics.images = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
            1,
            0,
        );
        let route = stack(vec![
            TerminalRouteHop::local_pty(route_capabilities()),
            TerminalRouteHop::ssh(Some("9.8".into()), route_capabilities()),
            TerminalRouteHop::tmux("3.4", vec!["mouse".into()], inner),
            TerminalRouteHop::zellij("0.40", vec!["pane_frames".into()], route_capabilities()),
        ]);

        let capabilities = route.effective_capabilities();
        assert!(!capabilities.supports("synchronized-output"));
        assert!(!capabilities.supports("images"));
        assert!(capabilities.supports("keyboard"));
    }

    #[test]
    fn route_change_invalidates_placement_residency_but_retains_resources() {
        let initial = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
        let mut session = TerminalRouteSession::new(String::from("immutable-app"), initial);
        let placement = session.route_mut().admit_placement();
        assert!(placement.is_current(1));

        let changed = session
            .replace_route(2, vec![TerminalRouteHop::ssh(None, route_capabilities_for(2))])
            .expect("new generation");
        assert!(changed);
        assert_eq!(session.resources(), "immutable-app");
        assert!(session.route().placement_residency().is_none());
        assert!(!placement.is_current(session.route().session_generation()));
    }

    #[test]
    fn route_validation_rejects_empty_and_oversized_topologies() {
        assert_eq!(TerminalRouteStack::new(1, Vec::new()), Err(TerminalRouteError::Empty));
        let hops = (0..=MAX_TERMINAL_ROUTE_HOPS)
            .map(|_| TerminalRouteHop::local_pty(route_capabilities()))
            .collect();
        assert_eq!(TerminalRouteStack::new(1, hops), Err(TerminalRouteError::TooManyHops));
    }

    #[test]
    fn changed_topology_requires_a_new_session_generation() {
        let mut route = stack(vec![TerminalRouteHop::local_pty(route_capabilities())]);
        let replacement =
            route.replace_route(1, vec![TerminalRouteHop::ssh(None, route_capabilities())]);
        assert_eq!(replacement, Err(TerminalRouteError::StaleGeneration));
    }

    #[test]
    fn stale_and_unqualified_hop_claims_cannot_enable_a_new_route() {
        let stale = route_capabilities_for(1);
        let current = route_capabilities_for(2);
        let route = TerminalRouteStack::new(
            2,
            vec![TerminalRouteHop::local_pty(stale), TerminalRouteHop::ssh(None, current)],
        )
        .expect("valid route");
        assert!(!route.effective_capabilities().supports("keyboard"));
        assert_eq!(route.effective_capabilities().record("keyboard").session_generation, 2);
        assert!(!route.effective_capabilities().record("keyboard").enables());

        let mut unqualified = TerminalRouteCapabilities::unavailable_for(2);
        let _ = unqualified.terminal.observe(
            "keyboard",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::TerminalName,
            CapabilityConfidence::Confirmed,
        );
        let route = TerminalRouteStack::new(
            2,
            vec![
                TerminalRouteHop::local_pty(unqualified),
                TerminalRouteHop::ssh(None, route_capabilities_for(2)),
            ],
        )
        .expect("valid route");
        assert!(!route.effective_capabilities().supports("keyboard"));
    }

    #[test]
    fn route_intersection_preserves_terminal_color_depth_floor() {
        let mut ansi = TerminalCapabilities::supported();
        ansi.color_depth = TerminalColorDepth::Ansi16;
        let route = TerminalRouteCapabilities::from_terminal_for(1, ansi);
        let capabilities = stack(vec![
            TerminalRouteHop::local_pty(route_capabilities()),
            TerminalRouteHop::terminal("x", route),
        ])
        .effective_capabilities();
        assert_eq!(capabilities.terminal_capabilities().color_depth, TerminalColorDepth::Ansi16);
    }

    #[test]
    fn single_hop_route_round_trips_typed_color_depth() {
        for color_depth in [TerminalColorDepth::TrueColor, TerminalColorDepth::Ansi256] {
            let mut terminal = TerminalCapabilities::supported();
            terminal.color_depth = color_depth;
            let route = stack(vec![TerminalRouteHop::terminal(
                "x",
                TerminalRouteCapabilities::from_terminal_for(1, terminal),
            )]);

            assert_eq!(route.effective_terminal_capabilities().color_depth, color_depth);
        }
    }

    #[test]
    fn route_intersection_uses_the_lowest_typed_color_depth() {
        let mut true_color = TerminalCapabilities::supported();
        true_color.color_depth = TerminalColorDepth::TrueColor;
        let mut ansi256 = TerminalCapabilities::supported();
        ansi256.color_depth = TerminalColorDepth::Ansi256;
        let route = stack(vec![
            TerminalRouteHop::local_pty(TerminalRouteCapabilities::from_terminal_for(
                1, true_color,
            )),
            TerminalRouteHop::terminal(
                "x",
                TerminalRouteCapabilities::from_terminal_for(1, ansi256),
            ),
        ]);

        assert_eq!(
            route.effective_terminal_capabilities().color_depth,
            TerminalColorDepth::Ansi256
        );
    }

    #[test]
    fn typed_color_depth_fails_closed_when_terminal_ledger_advances_generation() {
        let mut capabilities =
            TerminalRouteCapabilities::from_terminal_for(1, TerminalCapabilities::supported());
        capabilities.terminal.begin_session(2);
        let _ = capabilities.terminal.observe(
            "color",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Platform,
            CapabilityConfidence::Confirmed,
        );

        let route = stack(vec![TerminalRouteHop::terminal("x", capabilities)]);
        assert_eq!(
            route.effective_terminal_capabilities().color_depth,
            TerminalColorDepth::Monochrome
        );
    }

    #[test]
    fn mosh_preserves_explicit_typed_color_depth() {
        let mut terminal = TerminalCapabilities::supported();
        terminal.color_depth = TerminalColorDepth::Ansi256;
        let route = stack(vec![TerminalRouteHop::mosh(
            None,
            TerminalRouteCapabilities::from_terminal_for(1, terminal),
        )]);

        assert_eq!(
            route.effective_terminal_capabilities().color_depth,
            TerminalColorDepth::Ansi256
        );
    }
}
