//! `CommonMark` and GFM block parsing, token-class syntax highlighting and line diffs.
//!
//! Each is a function of its input alone: nothing reads the terminal, the clock or the
//! environment, so a host may call them from any frame.
#![deny(missing_docs)]

mod autolink;
mod checkpoints;
mod diff;
mod highlight;
mod markdown;

pub use diff::{MAX_EDITS, diff};
pub use highlight::{
    Highlight, Token, TokenClass, Window, count_lines, highlight, resolve_language,
};
pub use markdown::{Kind, Node, parse};
