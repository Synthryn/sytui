use core::fmt;

use crate::TerminalSize;
use crate::capabilities::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, TerminalCapabilities, TerminalColorDepth,
};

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
    /// Kitty shares the canonical `images` capability until a
    /// protocol-specific graphics contract exists.
    #[must_use]
    pub const fn supports_kitty(&self, session_generation: u64) -> bool {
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
