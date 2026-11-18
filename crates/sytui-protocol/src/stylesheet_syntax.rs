//! Lossless stylesheet syntax transport, independent of session mutation capabilities.
mod generated;
mod reader;
mod validation;

use core::fmt;
use reader::Reader;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StylesheetSyntaxErrorKind {
    Magic,
    Revision,
    Digest,
    Truncated,
    Limit,
    Tag,
    Utf8,
    Span,
    Value,
    Trailing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StylesheetSyntaxError {
    pub kind: StylesheetSyntaxErrorKind,
    pub offset: usize,
}

impl StylesheetSyntaxError {
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self.kind {
            StylesheetSyntaxErrorKind::Magic => "stylesheet_syntax.magic",
            StylesheetSyntaxErrorKind::Revision => "stylesheet_syntax.revision",
            StylesheetSyntaxErrorKind::Digest => "stylesheet_syntax.digest",
            StylesheetSyntaxErrorKind::Truncated => "stylesheet_syntax.truncated",
            StylesheetSyntaxErrorKind::Limit => "stylesheet_syntax.limit",
            StylesheetSyntaxErrorKind::Tag => "stylesheet_syntax.tag",
            StylesheetSyntaxErrorKind::Utf8 => "stylesheet_syntax.utf8",
            StylesheetSyntaxErrorKind::Span => "stylesheet_syntax.span",
            StylesheetSyntaxErrorKind::Value => "stylesheet_syntax.value",
            StylesheetSyntaxErrorKind::Trailing => "stylesheet_syntax.trailing",
        }
    }
}
impl fmt::Display for StylesheetSyntaxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at packet byte {}", self.code(), self.offset)
    }
}
impl core::error::Error for StylesheetSyntaxError {}

type Result<T, E = StylesheetSyntaxError> = core::result::Result<T, E>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SyntaxSpan {
    pub start: u32,
    pub end: u32,
}
impl SyntaxSpan {
    fn contains(self, other: Self) -> bool {
        self.start <= other.start && other.end <= self.end
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StylesheetSyntaxStats {
    pub nodes: usize,
    pub tokens: usize,
    pub rules: usize,
    pub selectors: usize,
    pub comments: usize,
}

#[derive(Clone, Debug)]
pub struct StylesheetSyntax<'a> {
    source: &'a str,
    nodes: SyntaxNodes<'a>,
    stats: StylesheetSyntaxStats,
}
impl<'a> StylesheetSyntax<'a> {
    #[must_use]
    pub const fn source(&self) -> &'a str {
        self.source
    }
    #[must_use]
    pub fn nodes(&self) -> SyntaxNodes<'a> {
        self.nodes.clone()
    }
    #[must_use]
    pub const fn stats(&self) -> StylesheetSyntaxStats {
        self.stats
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntaxAtRule {
    Media,
    Container,
    Supports,
    Layer,
    Theme,
    Utility,
    Keyframes,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntaxTokenKind {
    Whitespace,
    Comment,
    Ident,
    AtKeyword,
    Hash,
    String,
    Number,
    Percentage,
    Dimension,
    Function,
    Url,
    Colon,
    Semicolon,
    Comma,
    OpenParen,
    CloseParen,
    OpenBracket,
    CloseBracket,
    OpenBrace,
    CloseBrace,
    Delim,
}
impl SyntaxTokenKind {
    fn trivia(self) -> bool {
        matches!(self, Self::Whitespace | Self::Comment)
    }
}

#[derive(Clone, Debug)]
pub struct SyntaxToken<'a> {
    pub kind: SyntaxTokenKind,
    pub span: SyntaxSpan,
    /// Decoded text, function name, or exact numeric representation, depending on kind.
    pub text: Option<&'a str>,
    pub unit: Option<&'a str>,
}

#[derive(Clone, Debug)]
pub struct SyntaxBlock<'a> {
    pub span: SyntaxSpan,
    pub content_span: SyntaxSpan,
    pub items: SyntaxNodes<'a>,
}
#[derive(Clone, Debug)]
pub struct SyntaxSelector<'a> {
    pub span: SyntaxSpan,
    pub tokens: SyntaxTokens<'a>,
}
#[derive(Clone, Debug)]
pub enum SyntaxNode<'a> {
    Comment {
        span: SyntaxSpan,
    },
    StyleRule {
        span: SyntaxSpan,
        selectors: SyntaxSelectors<'a>,
        block: SyntaxBlock<'a>,
    },
    Keyframe {
        span: SyntaxSpan,
        selectors: SyntaxSelectors<'a>,
        block: SyntaxBlock<'a>,
    },
    Declaration {
        span: SyntaxSpan,
        property: &'a str,
        value_span: SyntaxSpan,
        important: bool,
        tokens: SyntaxTokens<'a>,
    },
    AtRule {
        span: SyntaxSpan,
        kind: SyntaxAtRule,
        prelude_span: SyntaxSpan,
        tokens: SyntaxTokens<'a>,
        block: Option<SyntaxBlock<'a>>,
    },
}
impl SyntaxNode<'_> {
    #[must_use]
    pub const fn span(&self) -> SyntaxSpan {
        match self {
            Self::Comment { span }
            | Self::StyleRule { span, .. }
            | Self::Keyframe { span, .. }
            | Self::Declaration { span, .. }
            | Self::AtRule { span, .. } => *span,
        }
    }
}

macro_rules! syntax_list {
    ($name:ident, $item:ident, $read:ident) => {
        #[derive(Clone, Debug)]
        pub struct $name<'a> {
            reader: Reader<'a>,
            remaining: usize,
        }
        impl<'a> Iterator for $name<'a> {
            type Item = Result<$item<'a>>;
            fn next(&mut self) -> Option<Self::Item> {
                if self.remaining == 0 {
                    return None;
                }
                self.remaining -= 1;
                let value = self.reader.$read();
                if value.is_err() {
                    self.remaining = 0;
                }
                Some(value)
            }
            fn size_hint(&self) -> (usize, Option<usize>) {
                (self.remaining, Some(self.remaining))
            }
        }
        impl ExactSizeIterator for $name<'_> {}
        impl core::iter::FusedIterator for $name<'_> {}
    };
}
syntax_list!(SyntaxNodes, SyntaxNode, node);
syntax_list!(SyntaxSelectors, SyntaxSelector, selector);
syntax_list!(SyntaxTokens, SyntaxToken, token);

/// Validate the complete packet before exposing any borrowed syntax view.
///
/// # Errors
/// Refuses malformed, incompatible or over-limit envelopes without retaining source text.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub fn decode_stylesheet_syntax(packet: &[u8]) -> Result<StylesheetSyntax<'_>> {
    use StylesheetSyntaxErrorKind as Kind;
    use generated::{DIGEST, LIMIT_PACKET_BYTES, LIMIT_SOURCE_BYTES, MAGIC, MAJOR, MINOR};
    let mut reader = Reader::new(packet);
    if packet.len() > LIMIT_PACKET_BYTES {
        return Err(reader.error(Kind::Limit));
    }
    if reader.take(4)? != MAGIC {
        return Err(reader.error(Kind::Magic));
    }
    if reader.u16()? != MAJOR || reader.u16()? != MINOR {
        return Err(reader.error(Kind::Revision));
    }
    if reader.take(32)? != DIGEST {
        return Err(reader.error(Kind::Digest));
    }
    let source = reader.text(LIMIT_SOURCE_BYTES)?;
    reader.source = source;
    let nodes = reader.nodes()?;
    reader.finish()?;
    let mut stats = StylesheetSyntaxStats::default();
    let end = u32::try_from(source.len()).map_err(|_| reader.error(Kind::Limit))?;
    validation::nodes(nodes.clone(), SyntaxSpan { start: 0, end }, 0, &mut stats)?;
    Ok(StylesheetSyntax { source, nodes, stats })
}
