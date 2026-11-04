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
    pub const fn start(self) -> usize {
        self.start
    }

    /// Return the exclusive end byte in the span.
    pub const fn end(self) -> usize {
        self.end
    }

    /// Return the number of bytes in the span.
    pub const fn len(self) -> usize {
        self.end - self.start
    }

    /// Return whether the span is empty.
    pub const fn is_empty(self) -> bool {
        self.start == self.end
    }

    /// Return the equivalent standard-library range.
    pub const fn as_range(self) -> std::ops::Range<usize> {
        self.start..self.end
    }
}

/// Stable classification for lexical utility failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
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
    pub const fn kind(&self) -> UtilityParseErrorKind {
        self.kind
    }

    /// Return the exact offending source span.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return a deterministic human-readable diagnostic.
    pub const fn message(&self) -> &'static str {
        self.kind.message()
    }
}

impl fmt::Display for UtilityParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{} at bytes {}..{}", self.message(), self.span.start(), self.span.end())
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
    pub fn as_str(&self) -> &str {
        &self.source[self.span.as_range()]
    }

    /// Alias for [`Self::as_str`] used by source-oriented callers.
    pub fn raw(&self) -> &str {
        self.as_str()
    }

    /// Return the source span for this prefix.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the lexical category of this prefix.
    pub const fn kind(&self) -> UtilityPrefixKind {
        self.kind
    }

    /// Return whether this is an arbitrary bracket or parenthesis prefix.
    pub const fn is_arbitrary(&self) -> bool {
        matches!(
            self.kind,
            UtilityPrefixKind::ArbitraryBracket | UtilityPrefixKind::ArbitraryParenthesis
        )
    }

    /// Return the spelling with lexical escapes removed.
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
    pub fn as_str(&self) -> &str {
        &self.source[self.span.as_range()]
    }

    /// Alias for [`Self::as_str`] used by source-oriented callers.
    pub fn raw(&self) -> &str {
        self.as_str()
    }

    /// Return the complete token source span.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the utility body source span, excluding variant prefixes.
    pub const fn body_span(&self) -> ByteSpan {
        self.body_span
    }

    /// Return the exact utility body spelling.
    pub fn body(&self) -> &str {
        &self.source[self.body_span.as_range()]
    }

    /// Return the body with lexical escapes removed.
    pub fn unescaped_body(&self) -> String {
        unescape(self.body())
    }

    /// Return variant prefixes in source order.
    pub fn prefixes(&self) -> &[UtilityVariantPrefix] {
        &self.prefixes
    }

    /// Alias for [`Self::prefixes`] used by class-oriented callers.
    pub fn variants(&self) -> &[UtilityVariantPrefix] {
        self.prefixes()
    }

    /// Return whether the token has no variant prefixes.
    pub fn has_no_variants(&self) -> bool {
        self.prefixes.is_empty()
    }

    /// Important markers are not admitted by this grammar.
    pub const fn is_important(&self) -> bool {
        false
    }

    /// Return a compact source-oriented provenance record.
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
    pub const fn token(&self) -> ByteSpan {
        self.token
    }

    /// Return the utility body span.
    pub const fn body(&self) -> ByteSpan {
        self.body
    }

    /// Return prefix spans in source order.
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
    pub fn as_str(&self) -> &str {
        &self.source
    }

    /// Alias for [`Self::as_str`] used by round-trip callers.
    pub fn source(&self) -> &str {
        self.as_str()
    }

    /// Return the source span for the complete input.
    pub fn span(&self) -> ByteSpan {
        ByteSpan::from_ordered(0, self.source.len())
    }

    /// Return tokens in their original source order.
    pub fn tokens(&self) -> &[UtilityToken] {
        &self.tokens
    }

    /// Iterate tokens without reparsing the source.
    pub fn iter(&self) -> impl Iterator<Item = &UtilityToken> {
        self.tokens.iter()
    }

    /// Return the number of admitted tokens.
    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    /// Return whether the class list has no tokens.
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Return one token by source-order index.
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
pub const fn important_markers_accepted() -> bool {
    IMPORTANT_MARKERS_ACCEPTED
}

#[derive(Clone, Copy)]
struct TokenScan {
    end: usize,
    body_start: usize,
    separators: [ByteSpan; MAX_VARIANT_PREFIXES],
    separator_count: usize,
}

#[derive(Clone, Copy)]
struct DelimiterFrame {
    opener: u8,
    offset: usize,
    content_start: usize,
}

#[expect(
    clippy::too_many_lines,
    reason = "One scanner pass keeps delimiter, escape, and span state deterministic."
)]
fn scan_token(source: &str, start: usize) -> Result<TokenScan, UtilityParseError> {
    let bytes = source.as_bytes();
    let mut cursor = start;
    let mut stack: Vec<DelimiterFrame> = Vec::new();
    let mut separators = [ByteSpan::from_ordered(0, 0); MAX_VARIANT_PREFIXES];
    let mut separator_count = 0;
    let mut body_start = start;
    while cursor < bytes.len() {
        if cursor - start > MAX_UTILITY_LENGTH {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::TokenTooLong,
                ByteSpan::from_ordered(start, cursor),
            ));
        }
        let (character, width) = next_char(source, cursor);
        if stack.is_empty() && is_class_whitespace(character) {
            break;
        }
        if character.is_control() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::ControlCharacter,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        if character == '\\' {
            let escape_start = cursor;
            cursor += width;
            if cursor == bytes.len() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::DanglingEscape,
                    ByteSpan::from_ordered(escape_start, cursor),
                ));
            }
            let (escaped, escaped_width) = next_char(source, cursor);
            if escaped.is_control() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::ControlCharacter,
                    ByteSpan::from_ordered(cursor, cursor + escaped_width),
                ));
            }
            if stack.is_empty() && !escaped.is_ascii() && !is_class_whitespace(escaped) {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::NonAsciiIdentifier,
                    ByteSpan::from_ordered(cursor, cursor + escaped_width),
                ));
            }
            cursor += escaped_width;
            continue;
        }

        if character == b'[' as char || character == b'(' as char {
            if stack.len() >= MAX_ARBITRARY_NESTING {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::NestingTooDeep,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            if stack.is_empty() && cursor == start {
                body_start = cursor;
            }
            stack.push(DelimiterFrame {
                opener: character as u8,
                offset: cursor,
                content_start: cursor + width,
            });
            cursor += width;
            continue;
        }
        if character == b']' as char || character == b')' as char {
            let Some(frame) = stack.pop() else {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::UnmatchedClosingDelimiter,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            };
            let expected = if frame.opener == b'[' { b']' } else { b')' };
            if character as u8 != expected {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::UnmatchedClosingDelimiter,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            if source[frame.content_start..cursor].chars().all(is_class_whitespace) {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::EmptyArbitraryValue,
                    ByteSpan::from_ordered(frame.offset, cursor + width),
                ));
            }
            cursor += width;
            continue;
        }
        if stack.is_empty() && character == ':' {
            if cursor == start || body_start == cursor {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::EmptyVariant,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            if separator_count >= MAX_VARIANT_PREFIXES {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::TooManyVariants,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
            separators[separator_count] = ByteSpan::from_ordered(body_start, cursor);
            separator_count += 1;
            body_start = cursor + width;
            cursor += width;
            continue;
        }

        if stack.is_empty() && character == '!' {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::ImportantMarkerUnsupported,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        if stack.is_empty() && character.is_ascii() {
            if !is_utility_character(character) {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(cursor, cursor + width),
                ));
            }
        } else if stack.is_empty() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::NonAsciiIdentifier,
                ByteSpan::from_ordered(cursor, cursor + width),
            ));
        }
        cursor += width;
    }

    if let Some(frame) = stack.last() {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::UnclosedDelimiter,
            ByteSpan::from_ordered(frame.offset, cursor),
        ));
    }
    if cursor == start {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::EmptyUtility,
            ByteSpan::from_ordered(start, start),
        ));
    }
    let end = cursor;
    if end - start > MAX_UTILITY_LENGTH {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::TokenTooLong,
            ByteSpan::from_ordered(start, end),
        ));
    }
    if body_start == end {
        return Err(UtilityParseError::new(
            UtilityParseErrorKind::EmptyUtility,
            ByteSpan::from_ordered(body_start, end),
        ));
    }
    for separator in separators.iter().take(separator_count) {
        validate_prefix(source, *separator)?;
    }
    Ok(TokenScan { end, body_start, separators, separator_count })
}

fn build_token(source: &Arc<str>, start: usize, scan: &TokenScan) -> UtilityToken {
    let token_span = ByteSpan::from_ordered(start, scan.end);
    let prefixes = scan
        .separators
        .iter()
        .take(scan.separator_count)
        .map(|span| UtilityVariantPrefix {
            source: Arc::clone(source),
            span: *span,
            kind: prefix_kind(&source[span.as_range()]),
        })
        .collect();
    UtilityToken {
        source: Arc::clone(source),
        span: token_span,
        body_span: ByteSpan::from_ordered(scan.body_start, scan.end),
        prefixes,
    }
}

fn validate_prefix(source: &str, span: ByteSpan) -> Result<(), UtilityParseError> {
    let value = &source[span.as_range()];
    if value.is_empty() {
        return Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span));
    }
    if value == "@" {
        return Ok(());
    }
    if value.starts_with('[') || value.starts_with('(') {
        return Ok(());
    }
    let Some((_, first)) = value.char_indices().next() else {
        return Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span));
    };
    if first == '@' {
        validate_identifier_segment(value, span, true)
    } else {
        validate_identifier_segment(value, span, false)
    }
}

fn validate_identifier_segment(
    value: &str,
    span: ByteSpan,
    named: bool,
) -> Result<(), UtilityParseError> {
    let mut cursor = 0;
    let mut depth = 0_usize;
    let mut first = true;
    let mut has_name = false;
    if named && value.starts_with('@') {
        cursor = 1;
    }
    while cursor < value.len() {
        let (character, width) = next_char(value, cursor);
        if character == '\\' {
            cursor += width;
            if cursor == value.len() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::DanglingEscape,
                    ByteSpan::from_ordered(span.start() + cursor - width, span.start() + cursor),
                ));
            }
            let (escaped, escaped_width) = next_char(value, cursor);
            if escaped.is_control()
                || (depth == 0 && !escaped.is_ascii() && !is_class_whitespace(escaped))
            {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(
                        span.start() + cursor,
                        span.start() + cursor + escaped_width,
                    ),
                ));
            }
            cursor += escaped_width;
            first = false;
            has_name = true;
            continue;
        }
        // The token scanner already checks delimiter pairing, depth and payload
        // content. Identifier restrictions apply only outside those payloads.
        if matches!(character, '[' | '(') {
            depth += 1;
            cursor += width;
            first = false;
            has_name = true;
            continue;
        }
        if matches!(character, ']' | ')') {
            depth = depth.checked_sub(1).ok_or_else(|| {
                UtilityParseError::new(UtilityParseErrorKind::UnmatchedClosingDelimiter, span)
            })?;
            cursor += width;
            continue;
        }
        if depth != 0 {
            cursor += width;
            continue;
        }
        if !character.is_ascii() {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::NonAsciiIdentifier,
                ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
            ));
        }
        if named && first {
            if !character.is_ascii_alphanumeric() {
                return Err(UtilityParseError::new(
                    UtilityParseErrorKind::InvalidCharacter,
                    ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
                ));
            }
        } else if !is_utility_character(character) || matches!(character, ':' | '%') {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::InvalidCharacter,
                ByteSpan::from_ordered(span.start() + cursor, span.start() + cursor + width),
            ));
        }
        cursor += width;
        first = false;
        has_name = true;
    }
    if depth != 0 {
        return Err(UtilityParseError::new(UtilityParseErrorKind::UnclosedDelimiter, span));
    }
    if has_name {
        Ok(())
    } else {
        Err(UtilityParseError::new(UtilityParseErrorKind::EmptyVariant, span))
    }
}

fn prefix_kind(value: &str) -> UtilityPrefixKind {
    if value.starts_with('[') {
        UtilityPrefixKind::ArbitraryBracket
    } else if value.starts_with('(') {
        UtilityPrefixKind::ArbitraryParenthesis
    } else if value.starts_with('@') {
        UtilityPrefixKind::NamedCondition
    } else {
        UtilityPrefixKind::Identifier
    }
}

fn is_utility_character(character: char) -> bool {
    character.is_ascii_alphanumeric()
        || matches!(character, '@' | '*' | '.' | '_' | '/' | '+' | '-' | ':' | '%')
}

fn is_class_whitespace(character: char) -> bool {
    character.is_whitespace() || character == '\u{feff}'
}

fn next_char(source: &str, offset: usize) -> (char, usize) {
    let character = source[offset..].chars().next().unwrap_or('\0');
    (character, character.len_utf8())
}

pub(crate) fn unescape(value: &str) -> String {
    let mut output = String::with_capacity(value.len());
    let mut cursor = 0;
    while cursor < value.len() {
        let (character, width) = next_char(value, cursor);
        if character == '\\' {
            cursor += width;
            if cursor < value.len() {
                let (escaped, escaped_width) = next_char(value, cursor);
                output.push(escaped);
                cursor += escaped_width;
            }
        } else {
            output.push(character);
            cursor += width;
        }
    }
    output
}

/// A stable handle returned by [`StyleUtilityInterner::intern`].
///
/// The owner and generation fields make a handle meaningful only for the
/// interner instance and generation that issued it.  This prevents a stale
/// numeric index from resolving after `clear` or in another interner.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct UtilityInternId {
    owner: u64,
    generation: u32,
    index: u32,
}

impl UtilityInternId {
    /// Return the stable insertion index.
    pub const fn get(self) -> u32 {
        self.index
    }
}

/// An interned parsed utility list and its stable handle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InternedUtilityList {
    id: UtilityInternId,
    parsed: Arc<ParsedUtilityList>,
}

impl InternedUtilityList {
    /// Return the stable interner handle.
    pub const fn id(&self) -> UtilityInternId {
        self.id
    }

    /// Return the parsed list without another lexical pass.
    pub fn parsed(&self) -> &ParsedUtilityList {
        &self.parsed
    }

    /// Return the original source spelling.
    pub fn source(&self) -> &str {
        self.parsed.as_str()
    }

    /// Return source-order tokens.
    pub fn tokens(&self) -> &[UtilityToken] {
        self.parsed.tokens()
    }
}

/// Bounded cache of parsed utility lists.
#[derive(Debug)]
pub struct StyleUtilityInterner {
    by_source: HashMap<String, UtilityInternId>,
    values: Vec<Arc<ParsedUtilityList>>,
    parse_count: usize,
    max_entries: usize,
    owner: u64,
    generation: u32,
}

impl Clone for StyleUtilityInterner {
    fn clone(&self) -> Self {
        let owner = next_interner_id();
        let by_source = self
            .by_source
            .iter()
            .map(|(source, id)| {
                (
                    source.clone(),
                    UtilityInternId { owner, generation: self.generation, index: id.index },
                )
            })
            .collect();
        Self {
            by_source,
            values: self.values.clone(),
            parse_count: self.parse_count,
            max_entries: self.max_entries,
            owner,
            generation: self.generation,
        }
    }
}

impl Default for StyleUtilityInterner {
    fn default() -> Self {
        Self::new()
    }
}

impl StyleUtilityInterner {
    /// Construct an interner with the default entry bound.
    pub fn new() -> Self {
        Self::with_max_entries(MAX_UTILITY_INTERNED_LISTS)
    }

    /// Construct an interner with an explicit positive entry bound.
    pub fn with_max_entries(max_entries: usize) -> Self {
        Self {
            by_source: HashMap::new(),
            values: Vec::new(),
            parse_count: 0,
            max_entries: max_entries.clamp(1, MAX_UTILITY_INTERNED_LISTS),
            owner: next_interner_id(),
            generation: 0,
        }
    }

    /// Parse and retain a source once, returning the existing entry on a hit.
    ///
    /// # Errors
    ///
    /// Returns [`UtilityParseError`] when the source is malformed, exceeds a
    /// grammar bound, or the interner has reached its entry limit.
    pub fn intern(&mut self, source: &str) -> Result<InternedUtilityList, UtilityParseError> {
        if source.len() > MAX_CLASS_NAME_LENGTH {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::SourceTooLong,
                ByteSpan::from_ordered(0, source.len()),
            ));
        }
        if let Some(id) = self.by_source.get(source).copied() {
            if id.owner == self.owner && id.generation == self.generation {
                if let Some(parsed) = self.values.get(id.index as usize) {
                    return Ok(InternedUtilityList { id, parsed: Arc::clone(parsed) });
                }
            }
        }
        if self.values.len() >= self.max_entries {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::InternerFull,
                ByteSpan::from_ordered(0, source.len().min(MAX_CLASS_NAME_LENGTH)),
            ));
        }
        let parsed = Arc::new(tokenize_utility_list(source)?);
        let index = u32::try_from(self.values.len()).map_err(|_| {
            UtilityParseError::new(
                UtilityParseErrorKind::InternerFull,
                ByteSpan::from_ordered(0, source.len().min(MAX_CLASS_NAME_LENGTH)),
            )
        })?;
        let id = UtilityInternId { owner: self.owner, generation: self.generation, index };
        self.by_source.insert(source.to_owned(), id);
        self.values.push(Arc::clone(&parsed));
        self.parse_count += 1;
        Ok(InternedUtilityList { id, parsed })
    }

    /// Re-issue a handle that belonged to the interner this one was cloned
    /// from, so side tables keyed by handle survive the clone.
    ///
    /// Only meaningful for handles of the clone's source at clone time; the
    /// index space is identical, only the owner differs.
    pub(crate) const fn adopt_cloned(&self, id: UtilityInternId) -> UtilityInternId {
        UtilityInternId { owner: self.owner, generation: self.generation, index: id.index }
    }

    /// Return an interned entry by source without parsing or inserting it.
    pub fn get_by_source(&self, source: &str) -> Option<InternedUtilityList> {
        let id = self.by_source.get(source).copied()?;
        if id.owner != self.owner || id.generation != self.generation {
            return None;
        }
        let parsed = self.values.get(id.index as usize)?;
        Some(InternedUtilityList { id, parsed: Arc::clone(parsed) })
    }

    /// Return an interned entry by stable handle.
    pub fn get(&self, id: UtilityInternId) -> Option<&ParsedUtilityList> {
        if id.owner != self.owner || id.generation != self.generation {
            return None;
        }
        self.values.get(id.index as usize).map(Arc::as_ref)
    }

    /// Return the number of interned lists.
    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// Return whether no lists are interned.
    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    /// Return how many cache misses required a lexical parse.
    pub fn parse_count(&self) -> usize {
        self.parse_count
    }

    /// Remove all retained lists and reset insertion/parse counters.
    pub fn clear(&mut self) {
        self.by_source.clear();
        self.values.clear();
        self.parse_count = 0;
        if self.generation == u32::MAX {
            self.owner = next_interner_id();
            self.generation = 0;
        } else {
            self.generation += 1;
        }
    }
}

/// Compatibility spelling for the bounded interner.
pub type UtilityInterner = StyleUtilityInterner;

impl UtilityTokenProvenance {
    pub(crate) fn rich_storage_bytes(
        &self,
        measure: crate::rich_style_budget::RichStyleMeasure,
    ) -> Option<usize> {
        crate::rich_style_budget::vector_bytes(&self.prefixes, measure)
    }
}

pub(crate) fn single_token_storage_bound(source_bytes: usize) -> Option<usize> {
    let alignment = core::mem::align_of::<usize>();
    let arc =
        source_bytes.checked_add(2 * core::mem::size_of::<usize>())?.checked_add(alignment - 1)?
            & !(alignment - 1);
    // The list, token and prefix views may share a source allocation; keep
    // conservative ownership charges for every view during this phase.
    arc.checked_mul(MAX_VARIANT_PREFIXES.checked_add(2)?)?
        .checked_add(4 * core::mem::size_of::<UtilityToken>())?
        .checked_add(
            MAX_VARIANT_PREFIXES.checked_mul(core::mem::size_of::<UtilityVariantPrefix>())?,
        )?
        .checked_add(
            MAX_ARBITRARY_NESTING
                .checked_mul(2)?
                .checked_mul(core::mem::size_of::<DelimiterFrame>())?,
        )
}
