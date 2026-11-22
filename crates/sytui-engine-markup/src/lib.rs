//! `CommonMark` and GFM block parsing and token-class syntax highlighting.
//!
//! Both are pure functions of their input: the parser returns a block tree with source offsets,
//! the highlighter returns token classes for a window of lines. Neither reads the terminal, the
//! clock or the environment, so a host may call them from any frame.
#![deny(missing_docs)]

mod autolink;
mod checkpoints;
mod highlight;
mod markdown;

pub use highlight::{
    Highlight, Token, TokenClass, Window, count_lines, highlight, resolve_language,
};
pub use markdown::{Kind, Node, parse};
