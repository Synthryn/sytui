//! Bounded parsing for terminal output owned by an embedded child process.
//!
//! The parser intentionally stops at a small, typed VT grammar.  It never
//! returns raw escape bytes, so a child cannot accidentally write controls into
//! the parent terminal.  Unsupported strings (including image protocols) are
//! consumed to their terminator and reported as diagnostics. The accepted
//! grammar is text, safe C0 controls, cursor movement, erase, SGR, a small
//! mode allowlist, and alternate-screen transitions; all other controls are
//! ignored fail-closed.

/// Default maximum number of bytes admitted by one child-output feed.
pub const DEFAULT_CHILD_VT_MAX_INPUT_BYTES: usize = 64 * 1024;
/// Default maximum number of typed operations returned by one feed.
pub const DEFAULT_CHILD_VT_MAX_OPERATIONS: usize = 4_096;
/// Default maximum bytes retained for one escape sequence or string control.
pub const DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES: usize = 256;
/// Default maximum UTF-8 text bytes returned by one feed.
pub const DEFAULT_CHILD_VT_MAX_TEXT_BYTES: usize = 32 * 1024;
/// Default maximum numeric parameters in one CSI sequence.
pub const DEFAULT_CHILD_VT_MAX_PARAMS: usize = 16;
/// Default maximum value of one numeric parameter.
pub const DEFAULT_CHILD_VT_MAX_PARAM_VALUE: u32 = 1_000_000;

const HARD_MAX_INPUT_BYTES: usize = 4 * 1024 * 1024;
const HARD_MAX_OPERATIONS: usize = 65_536;
const HARD_MAX_ESCAPE_BYTES: usize = 4_096;
const HARD_MAX_TEXT_BYTES: usize = 1024 * 1024;
const HARD_MAX_PARAMS: usize = 64;
const HARD_MAX_PARAM_VALUE: u32 = 1_000_000_000;
const MAX_INTERMEDIATES: usize = 2;
const MAX_DIAGNOSTICS_PER_FEED: usize = 256;
const FLAG_CSI_CURRENT_STARTED: u8 = 1;
const FLAG_CSI_SAW_SEPARATOR: u8 = 1 << 1;
const FLAG_OPERATION_LIMIT_REPORTED: u8 = 1 << 2;
const FLAG_TEXT_LIMIT_REPORTED: u8 = 1 << 3;
const FLAG_DIAGNOSTIC_LIMIT_REPORTED: u8 = 1 << 4;

mod io;
mod lifecycle;
mod model;
mod rendering;
#[cfg(test)]
mod tests;
mod validation;

pub use model::{
    ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnostic, ChildVtDiagnosticKind,
    ChildVtErase, ChildVtFeed, ChildVtLimits, ChildVtMode, ChildVtOperation, ChildVtParser,
    ChildVtParserState, ChildVtStyle,
};
pub use validation::{ChildVtError, ChildVtLimit};

/// Parse one bounded child VT byte slice with default limits.
#[must_use]
pub fn parse_child_vt(bytes: &[u8]) -> ChildVtFeed {
    let mut parser = ChildVtParser::new();
    let mut result = parser.feed(bytes);
    let end = parser.end_of_stream();
    result.operations.extend(end.operations);
    let remaining = MAX_DIAGNOSTICS_PER_FEED.saturating_sub(result.diagnostics.len());
    result.diagnostics.extend(end.diagnostics.into_iter().take(remaining));
    result
}

/// Short alias for [`ChildVtParser`].
pub type ChildVt = ChildVtParser;
/// Short alias for [`ChildVtOperation`].
pub type ChildVtOp = ChildVtOperation;
/// Alias for the feed result used by integrations that call it a parse result.
pub type ChildVtParseResult = ChildVtFeed;
