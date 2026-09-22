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

    pub(super) fn intersect(&self, other: &Self, session_generation: u64) -> Self {
        Self { images: self.images.intersect(other.images, session_generation) }
    }

    pub(super) fn without_graphics(&self, session_generation: u64) -> Self {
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
    pub(super) color_depth_generation: u64,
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
}

impl Default for TerminalRouteCapabilities {
    fn default() -> Self {
        Self::unavailable()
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
    pub(super) session_generation: u64,
    pub(super) hops: Vec<TerminalRouteHop>,
    pub(super) effective_capabilities: TerminalRouteCapabilities,
    pub(super) placement_residency: Option<PlacementResidency>,
    pub(super) screen_mode: TerminalScreenMode,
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
