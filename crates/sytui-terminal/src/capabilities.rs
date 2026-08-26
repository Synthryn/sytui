/// The dimensions reported by an injected terminal platform.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalSize {
    /// Number of columns in the viewport.
    pub columns: u16,
    /// Number of rows in the viewport.
    pub rows: u16,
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
            cursor: false,
            synchronized_output: false,
            mouse: false,
            bracketed_paste: false,
        }
    }
}

impl Default for TerminalCapabilities {
    fn default() -> Self {
        Self::unavailable()
    }
}
