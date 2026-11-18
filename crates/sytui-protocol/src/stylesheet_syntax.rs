//! Lossless stylesheet syntax transport, independent of session mutation capabilities.
mod generated;
mod reader;
mod validation;

use core::fmt;
use reader::Reader;

/// Why a stylesheet syntax packet was rejected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StylesheetSyntaxErrorKind {
    /// The magic bytes are wrong.
    Magic,
    /// The revision is unsupported.
    Revision,
    /// The digest does not match.
    Digest,
    /// The packet ends early.
    Truncated,
    /// A limit was exceeded.
    Limit,
    /// A tag is unknown.
    Tag,
    /// Text is not UTF-8.
    Utf8,
    /// A span is out of bounds.
    Span,
    /// A value is invalid.
    Value,
    /// Bytes follow the packet.
    Trailing,
}

/// A rejected stylesheet syntax packet.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub struct StylesheetSyntaxError {
    /// The kind.
    pub kind: StylesheetSyntaxErrorKind,
    /// Byte offset of the failure.
    pub offset: usize,
}

impl StylesheetSyntaxError {
    /// A stable machine-readable code.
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

/// A byte range of the source.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SyntaxSpan {
    /// First byte.
    pub start: u32,
    /// One past the last byte.
    pub end: u32,
}
impl SyntaxSpan {
    fn contains(self, other: Self) -> bool {
        self.start <= other.start && other.end <= self.end
    }
}

/// Counts of the syntax elements in a packet.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StylesheetSyntaxStats {
    /// Nodes.
    pub nodes: usize,
    /// Tokens.
    pub tokens: usize,
    /// Rules.
    pub rules: usize,
    /// Selectors.
    pub selectors: usize,
    /// Comments.
    pub comments: usize,
}

/// A validated stylesheet syntax packet, borrowed from its bytes.
#[derive(Clone, Debug)]
pub struct StylesheetSyntax<'a> {
    source: &'a str,
    nodes: SyntaxNodes<'a>,
    stats: StylesheetSyntaxStats,
}
impl<'a> StylesheetSyntax<'a> {
    /// The source text.
    #[must_use]
    pub const fn source(&self) -> &'a str {
        self.source
    }
    /// The top-level nodes.
    #[must_use]
    pub fn nodes(&self) -> SyntaxNodes<'a> {
        self.nodes.clone()
    }
    /// Element counts.
    #[must_use]
    pub const fn stats(&self) -> StylesheetSyntaxStats {
        self.stats
    }
}

/// An at-rule the syntax tree recognizes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntaxAtRule {
    /// `@media`.
    Media,
    /// `@container`.
    Container,
    /// `@supports`.
    Supports,
    /// `@layer`.
    Layer,
    /// `@theme`.
    Theme,
    /// `@utility`.
    Utility,
    /// `@keyframes`.
    Keyframes,
}

/// The kind of one syntax token.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SyntaxTokenKind {
    /// Whitespace.
    Whitespace,
    /// A comment.
    Comment,
    /// An identifier.
    Ident,
    /// An at-keyword.
    AtKeyword,
    /// A hash.
    Hash,
    /// A string.
    String,
    /// A number.
    Number,
    /// A percentage.
    Percentage,
    /// A number with a unit.
    Dimension,
    /// A function name followed by `(`.
    Function,
    /// A `url(...)`.
    Url,
    /// `:`.
    Colon,
    /// `;`.
    Semicolon,
    /// `,`.
    Comma,
    /// `(`.
    OpenParen,
    /// `)`.
    CloseParen,
    /// `[`.
    OpenBracket,
    /// `]`.
    CloseBracket,
    /// `{`.
    OpenBrace,
    /// `}`.
    CloseBrace,
    /// Any other single character.
    Delim,
}
impl SyntaxTokenKind {
    fn trivia(self) -> bool {
        matches!(self, Self::Whitespace | Self::Comment)
    }
}

/// One syntax token.
#[derive(Clone, Debug)]
pub struct SyntaxToken<'a> {
    /// The kind.
    pub kind: SyntaxTokenKind,
    /// Where it sits in the source.
    pub span: SyntaxSpan,
    /// Decoded text, function name, or exact numeric representation, depending on kind.
    pub text: Option<&'a str>,
    /// The unit of a dimension.
    pub unit: Option<&'a str>,
}

/// A `{ ... }` block.
#[derive(Clone, Debug)]
pub struct SyntaxBlock<'a> {
    /// Where it sits in the source.
    pub span: SyntaxSpan,
    /// The content without braces.
    pub content_span: SyntaxSpan,
    /// The nodes inside.
    pub items: SyntaxNodes<'a>,
}
/// A rule's selector.
#[derive(Clone, Debug)]
pub struct SyntaxSelector<'a> {
    /// Where it sits in the source.
    pub span: SyntaxSpan,
    /// The value tokens.
    pub tokens: SyntaxTokens<'a>,
}
/// One node of the syntax tree.
#[derive(Clone, Debug)]
pub enum SyntaxNode<'a> {
    /// A comment.
    Comment {
        /// Where it sits in the source.
        span: SyntaxSpan,
    },
    /// A style rule.
    StyleRule {
        /// Where it sits in the source.
        span: SyntaxSpan,
        /// The selectors.
        selectors: SyntaxSelectors<'a>,
        /// The body.
        block: SyntaxBlock<'a>,
    },
    /// A keyframe.
    Keyframe {
        /// Where it sits in the source.
        span: SyntaxSpan,
        /// The selectors.
        selectors: SyntaxSelectors<'a>,
        /// The body.
        block: SyntaxBlock<'a>,
    },
    /// A declaration.
    Declaration {
        /// Where it sits in the source.
        span: SyntaxSpan,
        /// The property name.
        property: &'a str,
        /// Where the value sits.
        value_span: SyntaxSpan,
        /// Whether it is `!important`.
        important: bool,
        /// The value tokens.
        tokens: SyntaxTokens<'a>,
    },
    /// An at-rule.
    AtRule {
        /// Where it sits in the source.
        span: SyntaxSpan,
        /// The kind.
        kind: SyntaxAtRule,
        /// Where the prelude sits.
        prelude_span: SyntaxSpan,
        /// The value tokens.
        tokens: SyntaxTokens<'a>,
        /// The body.
        block: Option<SyntaxBlock<'a>>,
    },
}
impl SyntaxNode<'_> {
    /// The node's span.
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
        /// Lazy decoder over a run of syntax items.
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
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
