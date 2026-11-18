//! Frontend-neutral tokenization for ordered style utility class lists.
//!
//! This module deliberately stops at lexical admission.  It does not know
//! about a host language, a style catalog, or a typed value compiler.  The
//! source is retained so every parsed component can report an exact UTF-8
//! byte span and a stable token can be interned once before frame work begins.

use std::{
    collections::HashMap,
    fmt,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

mod interner;
mod scan;
pub use interner::*;
pub use scan::unescape;
pub(crate) use scan::*;

/// Maximum number of utility tokens in one class list.
pub const MAX_CLASS_NAME_TOKENS: usize = 256;
/// Maximum UTF-8 bytes retained by one class list.
pub const MAX_CLASS_NAME_LENGTH: usize = 16_384;
/// Maximum UTF-8 bytes retained by one utility token.
pub const MAX_UTILITY_LENGTH: usize = 128;
/// Maximum variant prefixes in one utility token.
pub const MAX_VARIANT_PREFIXES: usize = 32;
/// Maximum nested arbitrary delimiters in one utility token.
pub const MAX_ARBITRARY_NESTING: usize = 8;
/// Maximum parsed class lists retained by the default interner.
pub const MAX_UTILITY_INTERNED_LISTS: usize = 1_024;

/// Important markers are intentionally not part of the current TS utility
/// grammar.  An unescaped `!` is therefore rejected instead of acquiring a
/// second, frontend-specific precedence rule.
pub const IMPORTANT_MARKERS_ACCEPTED: bool = false;

static NEXT_INTERNER_ID: AtomicU64 = AtomicU64::new(1);

fn next_interner_id() -> u64 {
    NEXT_INTERNER_ID.fetch_add(1, Ordering::Relaxed)
}

/// A half-open UTF-8 byte range into the original class-list source.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ByteSpan {
    start: usize,
    end: usize,
}

impl ByteSpan {
    /// Construct a span when `start <= end`.
    #[must_use]
    pub const fn new(start: usize, end: usize) -> Option<Self> {
        if start <= end { Some(Self { start, end }) } else { None }
    }

    const fn from_ordered(start: usize, end: usize) -> Self {
        // All spans are produced by the byte scanner, which maintains this
        // invariant.  Keeping construction private avoids unchecked caller
        // supplied ranges at the public boundary.
        Self { start, end }
    }

    /// Return the first byte in the span.
    #[must_use]
    pub const fn start(self) -> usize {
        self.start
    }

    /// Return the exclusive end byte in the span.
    #[must_use]
    pub const fn end(self) -> usize {
        self.end
    }

    /// Return the number of bytes in the span.
    #[must_use]
    pub const fn len(self) -> usize {
        self.end - self.start
    }

    /// Return whether the span is empty.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.start == self.end
    }

    /// Return the equivalent standard-library range.
    #[must_use]
    pub const fn as_range(self) -> std::ops::Range<usize> {
        self.start..self.end
    }
}

/// Stable classification for lexical utility failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum UtilityParseErrorKind {
    /// The complete source exceeds the class-list bound.
    SourceTooLong,
    /// The list contains more tokens than the class-list bound.
    TooManyTokens,
    /// One token exceeds the utility-token bound.
    TokenTooLong,
    /// The token contains more variant prefixes than the grammar permits.
    TooManyVariants,
    /// A variant separator has no prefix or body on one side.
    EmptyVariant,
    /// A utility body is missing after the final variant separator.
    EmptyUtility,
    /// A backslash does not escape a following character.
    DanglingEscape,
    /// A closing delimiter does not match the current opener.
    UnmatchedClosingDelimiter,
    /// An arbitrary delimiter was opened but not closed.
    UnclosedDelimiter,
    /// Arbitrary delimiter nesting exceeds the bounded grammar.
    NestingTooDeep,
    /// An arbitrary delimiter has no value.
    EmptyArbitraryValue,
    /// A control character is never valid in a utility source.
    ControlCharacter,
    /// A non-ASCII character occurs in an identifier position.
    NonAsciiIdentifier,
    /// A character is outside the identifier-safe utility grammar.
    InvalidCharacter,
    /// The current grammar does not admit an unescaped important marker.
    ImportantMarkerUnsupported,
    /// A single-token parser received a class list with multiple tokens.
    MultipleTokens,
    /// The interner has reached its bounded entry count.
    InternerFull,
}

impl UtilityParseErrorKind {
    /// Return the deterministic diagnostic text for this class of failure.
    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::SourceTooLong => "utility source exceeds its byte limit",
            Self::TooManyTokens => "utility token count exceeds its limit",
            Self::TokenTooLong => "utility token exceeds its byte limit",
            Self::TooManyVariants => "utility variant count exceeds its limit",
            Self::EmptyVariant => "utility variant must not be empty",
            Self::EmptyUtility => "utility body must not be empty",
            Self::DanglingEscape => "utility escape must be followed by a character",
            Self::UnmatchedClosingDelimiter => "utility closing delimiter is unmatched",
            Self::UnclosedDelimiter => "utility arbitrary delimiter is unclosed",
            Self::NestingTooDeep => "utility arbitrary delimiter nesting exceeds its limit",
            Self::EmptyArbitraryValue => "utility arbitrary value must not be empty",
            Self::ControlCharacter => "utility source contains a control character",
            Self::NonAsciiIdentifier => "utility identifier must use ASCII characters",
            Self::InvalidCharacter => "utility source contains an invalid character",
            Self::ImportantMarkerUnsupported => "utility important markers are not supported",
            Self::MultipleTokens => "expected one utility token",
            Self::InternerFull => "utility interner exceeds its entry limit",
        }
    }
}

/// A deterministic lexical error with the offending source span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UtilityParseError {
    kind: UtilityParseErrorKind,
    span: ByteSpan,
}

impl UtilityParseError {
    const fn new(kind: UtilityParseErrorKind, span: ByteSpan) -> Self {
        Self { kind, span }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> UtilityParseErrorKind {
        self.kind
    }

    /// Return the exact offending source span.
    #[must_use]
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return a deterministic human-readable diagnostic.
    #[must_use]
    pub const fn message(&self) -> &'static str {
        self.kind.message()
    }
}

impl fmt::Display for UtilityParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} at bytes {}..{}", self.message(), self.span.start(), self.span.end())
    }
}

impl std::error::Error for UtilityParseError {}

/// Lexical category assigned to one variant prefix.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum UtilityPrefixKind {
    /// An ASCII variant identifier, optionally containing arbitrary argument payloads.
    Identifier,
    /// A named condition such as `@compact`.
    NamedCondition,
    /// An arbitrary square-bracket variant.
    ArbitraryBracket,
    /// An arbitrary parenthesized variant.
    ArbitraryParenthesis,
}

/// One parsed variant prefix retaining its original source and byte span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UtilityVariantPrefix {
    source: Arc<str>,
    span: ByteSpan,
    kind: UtilityPrefixKind,
}

impl UtilityVariantPrefix {
    /// Return the exact source spelling, including escapes and delimiters.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.source[self.span.as_range()]
    }

    /// Alias for [`Self::as_str`] used by source-oriented callers.
    #[must_use]
    pub fn raw(&self) -> &str {
        self.as_str()
    }

    /// Return the source span for this prefix.
    #[must_use]
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the lexical category of this prefix.
    #[must_use]
    pub const fn kind(&self) -> UtilityPrefixKind {
        self.kind
    }

    /// Return whether this is an arbitrary bracket or parenthesis prefix.
    #[must_use]
    pub const fn is_arbitrary(&self) -> bool {
        matches!(
            self.kind,
            UtilityPrefixKind::ArbitraryBracket | UtilityPrefixKind::ArbitraryParenthesis
        )
    }

    /// Return the spelling with lexical escapes removed.
    #[must_use]
    pub fn unescaped(&self) -> String {
        unescape(&self.source[self.span.as_range()])
    }
}

/// One parsed utility token in source order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UtilityToken {
    source: Arc<str>,
    span: ByteSpan,
    body_span: ByteSpan,
    prefixes: Vec<UtilityVariantPrefix>,
}

impl UtilityToken {
    /// Return the exact token source spelling.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.source[self.span.as_range()]
    }

    /// Alias for [`Self::as_str`] used by source-oriented callers.
    #[must_use]
    pub fn raw(&self) -> &str {
        self.as_str()
    }

    /// Return the complete token source span.
    #[must_use]
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the utility body source span, excluding variant prefixes.
    #[must_use]
    pub const fn body_span(&self) -> ByteSpan {
        self.body_span
    }

    /// Return the exact utility body spelling.
    #[must_use]
    pub fn body(&self) -> &str {
        &self.source[self.body_span.as_range()]
    }

    /// Return the body with lexical escapes removed.
    #[must_use]
    pub fn unescaped_body(&self) -> String {
        unescape(self.body())
    }

    /// Return variant prefixes in source order.
    #[must_use]
    pub fn prefixes(&self) -> &[UtilityVariantPrefix] {
        &self.prefixes
    }

    /// Alias for [`Self::prefixes`] used by class-oriented callers.
    #[must_use]
    pub fn variants(&self) -> &[UtilityVariantPrefix] {
        self.prefixes()
    }

    /// Return whether the token has no variant prefixes.
    #[must_use]
    pub fn has_no_variants(&self) -> bool {
        self.prefixes.is_empty()
    }

    /// Important markers are not admitted by this grammar.
    #[must_use]
    pub const fn is_important(&self) -> bool {
        false
    }

    /// Return a compact source-oriented provenance record.
    #[must_use]
    pub fn provenance(&self) -> UtilityTokenProvenance {
        UtilityTokenProvenance {
            token: self.span,
            body: self.body_span,
            prefixes: self.prefixes.iter().map(|prefix| prefix.span).collect(),
        }
    }
}

/// Exact source ranges retained for one utility token.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UtilityTokenProvenance {
    token: ByteSpan,
    body: ByteSpan,
    prefixes: Vec<ByteSpan>,
}

impl UtilityTokenProvenance {
    /// Return the complete token span.
    #[must_use]
    pub const fn token(&self) -> ByteSpan {
        self.token
    }

    /// Return the utility body span.
    #[must_use]
    pub const fn body(&self) -> ByteSpan {
        self.body
    }

    /// Return prefix spans in source order.
    #[must_use]
    pub fn prefixes(&self) -> &[ByteSpan] {
        &self.prefixes
    }
}

/// A parsed class list with source-order utility tokens.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ParsedUtilityList {
    source: Arc<str>,
    tokens: Vec<UtilityToken>,
}

impl ParsedUtilityList {
    /// Return the exact original class-list source.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.source
    }

    /// Alias for [`Self::as_str`] used by round-trip callers.
    #[must_use]
    pub fn source(&self) -> &str {
        self.as_str()
    }

    /// Return the source span for the complete input.
    #[must_use]
    pub fn span(&self) -> ByteSpan {
        ByteSpan::from_ordered(0, self.source.len())
    }

    /// Return tokens in their original source order.
    #[must_use]
    pub fn tokens(&self) -> &[UtilityToken] {
        &self.tokens
    }

    /// Iterate tokens without reparsing the source.
    pub fn iter(&self) -> impl Iterator<Item = &UtilityToken> {
        self.tokens.iter()
    }

    /// Return the number of admitted tokens.
    #[must_use]
    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    /// Return whether the class list has no tokens.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Return one token by source-order index.
    #[must_use]
    pub fn get(&self, index: usize) -> Option<&UtilityToken> {
        self.tokens.get(index)
    }
}

/// Compatibility spelling for callers that refer to a class list directly.
pub type ParsedClassList = ParsedUtilityList;
/// Compatibility spelling for callers that refer to a tokenized utility list.
pub type UtilityTokenList = ParsedUtilityList;
/// Compatibility spelling for callers that refer to a parsed token directly.
pub type ParsedUtilityToken = UtilityToken;
/// Compatibility spelling for source-oriented callers.
pub type SourceSpan = ByteSpan;

/// Stateless parser for the bounded utility grammar.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleUtilityParser;

impl StyleUtilityParser {
    /// Construct the parser.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Tokenize one ordered class list.
    ///
    /// # Errors
    ///
    /// Returns [`UtilityParseError`] when the source violates a bounded
    /// class-list, token, escape, delimiter, or identifier rule.
    pub fn tokenize(self, source: &str) -> Result<ParsedUtilityList, UtilityParseError> {
        tokenize_utility_list(source)
    }

    /// Parse one ordered class list.
    ///
    /// # Errors
    ///
    /// Returns [`UtilityParseError`] when the source violates a bounded
    /// class-list, token, escape, delimiter, or identifier rule.
    pub fn parse(self, source: &str) -> Result<ParsedUtilityList, UtilityParseError> {
        self.tokenize(source)
    }

    /// Parse a source expected to contain exactly one utility token.
    ///
    /// # Errors
    ///
    /// Returns [`UtilityParseError`] when the source is malformed or contains
    /// more than one token.
    pub fn token(self, source: &str) -> Result<UtilityToken, UtilityParseError> {
        parse_utility_token(source)
    }
}

/// Compatibility spelling for the stateless parser.
pub type UtilityParser = StyleUtilityParser;

/// Tokenize one ordered class list with exact source provenance.
///
/// # Errors
///
/// Returns [`UtilityParseError`] when the source violates a bounded
/// class-list, token, escape, delimiter, or identifier rule.
pub fn tokenize_utility_list(source: &str) -> Result<ParsedUtilityList, UtilityParseError> {
    if source.len() > MAX_CLASS_NAME_LENGTH {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::SourceTooLong,
            ByteSpan::from_ordered(0, source.len()),
        ));
    }

    let source: Arc<str> = Arc::from(source);
    let mut tokens = Vec::new();
    let mut cursor = 0;
    while cursor < source.len() {
        while cursor < source.len() {
            let (character, width) = next_char(&source, cursor);
            if !is_class_whitespace(character) {
                break;
            }
            cursor += width;
        }
        if cursor == source.len() {
            break;
        }

        let token_start = cursor;
        let scan = scan_token(&source, token_start)?;
        cursor = scan.end;
        if tokens.len() >= MAX_CLASS_NAME_TOKENS {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::TooManyTokens,
                ByteSpan::from_ordered(token_start, cursor),
            ));
        }
        tokens.push(build_token(&source, token_start, &scan));
    }

    Ok(ParsedUtilityList { source, tokens })
}

/// Compatibility spelling for callers that use `class` terminology.
///
/// # Errors
///
/// Returns [`UtilityParseError`] when the source violates a bounded
/// class-list, token, escape, delimiter, or identifier rule.
pub fn tokenize_class_list(source: &str) -> Result<ParsedClassList, UtilityParseError> {
    tokenize_utility_list(source)
}

/// Parse one source containing exactly one utility token.
///
/// # Errors
///
/// Returns [`UtilityParseError`] when the source is malformed or contains
/// more than one token.
pub fn parse_utility_token(source: &str) -> Result<UtilityToken, UtilityParseError> {
    let parsed = tokenize_utility_list(source)?;
    let source_span = parsed.span();
    if parsed.tokens.len() > 1 {
        return Err(UtilityParseError::new(UtilityParseErrorKind::MultipleTokens, source_span));
    }
    match parsed.tokens.into_iter().next() {
        Some(token) => Ok(token),
        None => Err(UtilityParseError::new(UtilityParseErrorKind::EmptyUtility, source_span)),
    }
}

/// Whether an unescaped important marker is admitted by this grammar.
#[must_use]
pub const fn important_markers_accepted() -> bool {
    IMPORTANT_MARKERS_ACCEPTED
}
