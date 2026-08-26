/// The dimensions reported by an injected terminal platform.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalSize {
    /// Number of columns in the viewport.
    pub columns: u16,
    /// Number of rows in the viewport.
    pub rows: u16,
}

/// Color depth established by an explicit terminal probe.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TerminalColorDepth {
    /// Color is unavailable or was not proven.
    #[default]
    Monochrome,
    /// Sixteen ANSI colors are available.
    Ansi16,
    /// The xterm 256-color palette is available.
    Ansi256,
    /// Direct RGB color is available.
    TrueColor,
}

/// Evidence state used by capability probes. Unknown never upgrades to support.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CapabilityEvidence {
    /// The probe explicitly confirmed support.
    Supported,
    /// The probe explicitly rejected support.
    Unsupported,
    /// No trustworthy probe result was available.
    #[default]
    Unknown,
}

impl CapabilityEvidence {
    const fn supported(self) -> bool {
        matches!(self, Self::Supported)
    }
}

/// Typed, injected terminal probe results.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalCapabilityProbe {
    /// Color depth reported by the probe, if any.
    pub color_depth: Option<TerminalColorDepth>,
    /// Unicode output evidence.
    pub unicode: CapabilityEvidence,
    /// Keyboard input evidence.
    pub keyboard: CapabilityEvidence,
    /// Cursor control evidence.
    pub cursor: CapabilityEvidence,
    /// Mouse input evidence.
    pub mouse: CapabilityEvidence,
    /// Bracketed-paste evidence.
    pub bracketed_paste: CapabilityEvidence,
    /// Synchronized-output evidence.
    pub synchronized_output: CapabilityEvidence,
    /// Alternate-screen evidence.
    pub alternate_screen: CapabilityEvidence,
    /// Raw-mode evidence.
    pub raw_mode: CapabilityEvidence,
}

impl TerminalCapabilityProbe {
    /// Return an all-unknown probe that resolves conservatively.
    #[must_use]
    pub const fn unknown() -> Self {
        Self {
            color_depth: None,
            unicode: CapabilityEvidence::Unknown,
            keyboard: CapabilityEvidence::Unknown,
            cursor: CapabilityEvidence::Unknown,
            mouse: CapabilityEvidence::Unknown,
            bracketed_paste: CapabilityEvidence::Unknown,
            synchronized_output: CapabilityEvidence::Unknown,
            alternate_screen: CapabilityEvidence::Unknown,
            raw_mode: CapabilityEvidence::Unknown,
        }
    }
}

impl TerminalSize {
    /// Creates a terminal size. Validation of zero dimensions belongs to the
    /// platform adapter because some probes use zero as an unavailable value.
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self { columns, rows }
    }

    /// Returns whether both dimensions can address a terminal cell.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.columns > 0 && self.rows > 0
    }
}

/// Capabilities observed by a platform adapter.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The platform reports independent terminal capabilities, so an enum would lose information."
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalCapabilities {
    /// Whether the platform can enter raw input mode.
    pub raw_mode: bool,
    /// Whether the platform supports an alternate screen buffer.
    pub alternate_screen: bool,
    /// Whether color sequences are supported.
    pub color: bool,
    /// Color depth proven by the terminal probe.
    pub color_depth: TerminalColorDepth,
    /// Whether Unicode text output was proven.
    pub unicode: bool,
    /// Whether keyboard input was proven.
    pub keyboard: bool,
    /// Whether the cursor can be controlled.
    pub cursor: bool,
    /// Whether synchronized output is supported.
    pub synchronized_output: bool,
    /// Whether mouse reports are supported.
    pub mouse: bool,
    /// Whether bracketed paste reports are supported.
    pub bracketed_paste: bool,
}

impl TerminalCapabilities {
    /// Returns a fully supported capability fixture for deterministic tests.
    #[must_use]
    pub const fn supported() -> Self {
        Self {
            raw_mode: true,
            alternate_screen: true,
            color: true,
            color_depth: TerminalColorDepth::TrueColor,
            unicode: true,
            keyboard: true,
            cursor: true,
            synchronized_output: true,
            mouse: true,
            bracketed_paste: true,
        }
    }

    /// Returns a capability set with every optional feature unavailable.
    #[must_use]
    pub const fn unavailable() -> Self {
        Self {
            raw_mode: false,
            alternate_screen: false,
            color: false,
            color_depth: TerminalColorDepth::Monochrome,
            unicode: false,
            keyboard: false,
            cursor: false,
            synchronized_output: false,
            mouse: false,
            bracketed_paste: false,
        }
    }

    /// Resolve explicitly probed capabilities without guessing unknown features.
    #[must_use]
    pub const fn from_probe(probe: TerminalCapabilityProbe) -> Self {
        let color_depth = match probe.color_depth {
            Some(depth) => depth,
            None => TerminalColorDepth::Monochrome,
        };
        Self {
            raw_mode: probe.raw_mode.supported(),
            alternate_screen: probe.alternate_screen.supported(),
            color: !matches!(color_depth, TerminalColorDepth::Monochrome),
            color_depth,
            unicode: probe.unicode.supported(),
            keyboard: probe.keyboard.supported(),
            cursor: probe.cursor.supported(),
            synchronized_output: probe.synchronized_output.supported(),
            mouse: probe.mouse.supported(),
            bracketed_paste: probe.bracketed_paste.supported(),
        }
    }
}

impl Default for TerminalCapabilities {
    fn default() -> Self {
        Self::unavailable()
    }
}
