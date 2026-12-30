//! Bounded parsing for terminal output owned by an embedded child process.
//!
//! The parser intentionally stops at a small, typed VT grammar.  It never
//! returns raw escape bytes, so a child cannot accidentally write controls into
//! the parent terminal.  Unsupported strings (including image protocols) are
//! consumed to their terminator and reported as diagnostics; a window title and
//! a clipboard write are handed over as decoded text. The accepted
//! grammar is text, safe C0 controls, cursor movement, erase, SGR, a small
//! mode allowlist, and alternate-screen transitions; all other controls are
//! ignored fail-closed.

/// Default maximum number of bytes admitted by one child-output feed.
pub const DEFAULT_CHILD_VT_MAX_INPUT_BYTES: usize = 64 * 1024;
/// Default maximum number of typed operations returned by one feed: one for every byte a feed
/// accepts, so no line of a burst of output is dropped.
pub const DEFAULT_CHILD_VT_MAX_OPERATIONS: usize = DEFAULT_CHILD_VT_MAX_INPUT_BYTES;
/// Default maximum bytes retained for one escape sequence or string control.
pub const DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES: usize = 256;
/// Default maximum UTF-8 text bytes returned by one feed: an input byte becomes at most three
/// (a replacement or line drawing character), so no text of an admitted feed is dropped.
pub const DEFAULT_CHILD_VT_MAX_TEXT_BYTES: usize = 3 * DEFAULT_CHILD_VT_MAX_INPUT_BYTES;
/// Default maximum numeric parameters in one CSI sequence.
pub const DEFAULT_CHILD_VT_MAX_PARAMS: usize = 32;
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

mod io;
mod lifecycle;
mod model;
mod notices;
mod rendering;
#[cfg(test)]
mod tests;
mod validation;

pub use model::{
    ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnostic, ChildVtDiagnosticKind,
    ChildVtEdit, ChildVtErase, ChildVtFeed, ChildVtLimits, ChildVtMode, ChildVtNotices,
    ChildVtOperation, ChildVtParser, ChildVtParserState, ChildVtReport, ChildVtStyle, ChildVtTab,
};
pub use validation::ChildVtError;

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
