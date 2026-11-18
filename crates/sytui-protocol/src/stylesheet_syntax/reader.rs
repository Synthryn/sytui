use super::generated::{
    AT_RULE_CONTAINER, AT_RULE_KEYFRAMES, AT_RULE_LAYER, AT_RULE_MEDIA, AT_RULE_SUPPORTS,
    AT_RULE_THEME, AT_RULE_UTILITY, LIMIT_NODES, LIMIT_PACKET_BYTES, LIMIT_SELECTORS,
    LIMIT_TEXT_BYTES, LIMIT_TOKENS, NODE_AT_RULE, NODE_COMMENT, NODE_DECLARATION, NODE_KEYFRAME,
    NODE_STYLE_RULE, TOKEN_AT_KEYWORD, TOKEN_CLOSE_BRACE, TOKEN_CLOSE_BRACKET, TOKEN_CLOSE_PAREN,
    TOKEN_COLON, TOKEN_COMMA, TOKEN_COMMENT, TOKEN_DELIM, TOKEN_DIMENSION, TOKEN_FUNCTION,
    TOKEN_HASH, TOKEN_IDENT, TOKEN_NUMBER, TOKEN_OPEN_BRACE, TOKEN_OPEN_BRACKET, TOKEN_OPEN_PAREN,
    TOKEN_PERCENTAGE, TOKEN_SEMICOLON, TOKEN_STRING, TOKEN_URL, TOKEN_WHITESPACE,
};
use super::{
    Result, StylesheetSyntaxError, StylesheetSyntaxErrorKind, SyntaxAtRule, SyntaxBlock,
    SyntaxNode, SyntaxNodes, SyntaxSelector, SyntaxSelectors, SyntaxSpan, SyntaxToken,
    SyntaxTokenKind, SyntaxTokens,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct Reader<'a> {
    bytes: &'a [u8],
    position: usize,
    base: usize,
    pub(super) source: &'a str,
}
impl<'a> Reader<'a> {
    pub(super) const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0, base: 0, source: "" }
    }
    pub(super) fn error(self, kind: StylesheetSyntaxErrorKind) -> StylesheetSyntaxError {
        StylesheetSyntaxError { kind, offset: self.base + self.position }
    }
    pub(super) fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let end = self
            .position
            .checked_add(count)
            .ok_or_else(|| self.error(StylesheetSyntaxErrorKind::Limit))?;
        let bytes = self
            .bytes
            .get(self.position..end)
            .ok_or_else(|| self.error(StylesheetSyntaxErrorKind::Truncated))?;
        self.position = end;
        Ok(bytes)
    }
    fn byte(&mut self) -> Result<u8> {
        let bytes = self.take(1)?;
        bytes.first().copied().ok_or_else(|| self.error(StylesheetSyntaxErrorKind::Truncated))
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn u16(&mut self) -> Result<u16> {
        let bytes = self
            .take(2)?
            .try_into()
            .map_err(|_| self.error(StylesheetSyntaxErrorKind::Truncated))?;
        Ok(u16::from_le_bytes(bytes))
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn u32(&mut self) -> Result<u32> {
        let bytes = self
            .take(4)?
            .try_into()
            .map_err(|_| self.error(StylesheetSyntaxErrorKind::Truncated))?;
        Ok(u32::from_le_bytes(bytes))
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn count(&mut self, limit: usize) -> Result<usize> {
        let value = usize::try_from(self.u32()?)
            .map_err(|_| self.error(StylesheetSyntaxErrorKind::Limit))?;
        if value > limit {
            return Err(self.error(StylesheetSyntaxErrorKind::Limit));
        }
        Ok(value)
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn text(&mut self, limit: usize) -> Result<&'a str> {
        let size = self.count(limit)?;
        core::str::from_utf8(self.take(size)?)
            .map_err(|_| self.error(StylesheetSyntaxErrorKind::Utf8))
    }
    fn boolean(&mut self) -> Result<bool> {
        match self.byte()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(self.error(StylesheetSyntaxErrorKind::Value)),
        }
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn span(&mut self) -> Result<SyntaxSpan> {
        let span = SyntaxSpan { start: self.u32()?, end: self.u32()? };
        let start =
            usize::try_from(span.start).map_err(|_| self.error(StylesheetSyntaxErrorKind::Span))?;
        let end =
            usize::try_from(span.end).map_err(|_| self.error(StylesheetSyntaxErrorKind::Span))?;
        if start > end || !self.source.is_char_boundary(start) || !self.source.is_char_boundary(end)
        {
            return Err(self.error(StylesheetSyntaxErrorKind::Span));
        }
        Ok(span)
    }
    pub(super) fn finish(self) -> Result<()> {
        if self.position != self.bytes.len() {
            return Err(self.error(StylesheetSyntaxErrorKind::Trailing));
        }
        Ok(())
    }
    fn list(&mut self, limit: usize) -> Result<(Self, usize)> {
        let size = self.count(LIMIT_PACKET_BYTES)?;
        let count = self.count(limit)?;
        let base = self.base + self.position;
        let bytes = self.take(size)?;
        Ok((Self { bytes, position: 0, base, source: self.source }, count))
    }
    pub(super) fn nodes(&mut self) -> Result<SyntaxNodes<'a>> {
        let (reader, remaining) = self.list(LIMIT_NODES)?;
        Ok(SyntaxNodes { reader, remaining })
    }
    fn tokens(&mut self) -> Result<SyntaxTokens<'a>> {
        let (reader, remaining) = self.list(LIMIT_TOKENS)?;
        Ok(SyntaxTokens { reader, remaining })
    }
    fn selectors(&mut self) -> Result<SyntaxSelectors<'a>> {
        let (reader, remaining) = self.list(LIMIT_SELECTORS)?;
        Ok(SyntaxSelectors { reader, remaining })
    }
    fn block(&mut self) -> Result<SyntaxBlock<'a>> {
        Ok(SyntaxBlock { span: self.span()?, content_span: self.span()?, items: self.nodes()? })
    }
    pub(super) fn selector(&mut self) -> Result<SyntaxSelector<'a>> {
        Ok(SyntaxSelector { span: self.span()?, tokens: self.tokens()? })
    }
    pub(super) fn node(&mut self) -> Result<SyntaxNode<'a>> {
        let tag = self.byte()?;
        let span = self.span()?;
        match tag {
            NODE_COMMENT => Ok(SyntaxNode::Comment { span }),
            NODE_STYLE_RULE | NODE_KEYFRAME => {
                let selectors = self.selectors()?;
                let block = self.block()?;
                Ok(if tag == NODE_STYLE_RULE {
                    SyntaxNode::StyleRule { span, selectors, block }
                } else {
                    SyntaxNode::Keyframe { span, selectors, block }
                })
            }
            NODE_DECLARATION => Ok(SyntaxNode::Declaration {
                span,
                property: self.text(LIMIT_TEXT_BYTES)?,
                value_span: self.span()?,
                important: self.boolean()?,
                tokens: self.tokens()?,
            }),
            NODE_AT_RULE => Ok(SyntaxNode::AtRule {
                span,
                kind: self.at_rule()?,
                prelude_span: self.span()?,
                tokens: self.tokens()?,
                block: if self.boolean()? { Some(self.block()?) } else { None },
            }),
            _ => Err(self.error(StylesheetSyntaxErrorKind::Tag)),
        }
    }
    fn at_rule(&mut self) -> Result<SyntaxAtRule> {
        Ok(match self.byte()? {
            AT_RULE_MEDIA => SyntaxAtRule::Media,
            AT_RULE_CONTAINER => SyntaxAtRule::Container,
            AT_RULE_SUPPORTS => SyntaxAtRule::Supports,
            AT_RULE_LAYER => SyntaxAtRule::Layer,
            AT_RULE_THEME => SyntaxAtRule::Theme,
            AT_RULE_UTILITY => SyntaxAtRule::Utility,
            AT_RULE_KEYFRAMES => SyntaxAtRule::Keyframes,
            _ => return Err(self.error(StylesheetSyntaxErrorKind::Tag)),
        })
    }
    pub(super) fn token(&mut self) -> Result<SyntaxToken<'a>> {
        let kind = self.token_kind()?;
        let span = self.span()?;
        let text = if matches!(
            kind,
            SyntaxTokenKind::Ident
                | SyntaxTokenKind::AtKeyword
                | SyntaxTokenKind::Hash
                | SyntaxTokenKind::String
                | SyntaxTokenKind::Url
                | SyntaxTokenKind::Delim
                | SyntaxTokenKind::Function
                | SyntaxTokenKind::Number
                | SyntaxTokenKind::Percentage
                | SyntaxTokenKind::Dimension
        ) {
            Some(self.text(LIMIT_TEXT_BYTES)?)
        } else {
            None
        };
        let unit = if kind == SyntaxTokenKind::Dimension {
            Some(self.text(LIMIT_TEXT_BYTES)?)
        } else {
            None
        };
        Ok(SyntaxToken { kind, span, text, unit })
    }
    fn token_kind(&mut self) -> Result<SyntaxTokenKind> {
        Ok(match self.byte()? {
            TOKEN_WHITESPACE => SyntaxTokenKind::Whitespace,
            TOKEN_COMMENT => SyntaxTokenKind::Comment,
            TOKEN_IDENT => SyntaxTokenKind::Ident,
            TOKEN_AT_KEYWORD => SyntaxTokenKind::AtKeyword,
            TOKEN_HASH => SyntaxTokenKind::Hash,
            TOKEN_STRING => SyntaxTokenKind::String,
            TOKEN_NUMBER => SyntaxTokenKind::Number,
            TOKEN_PERCENTAGE => SyntaxTokenKind::Percentage,
            TOKEN_DIMENSION => SyntaxTokenKind::Dimension,
            TOKEN_FUNCTION => SyntaxTokenKind::Function,
            TOKEN_URL => SyntaxTokenKind::Url,
            TOKEN_COLON => SyntaxTokenKind::Colon,
            TOKEN_SEMICOLON => SyntaxTokenKind::Semicolon,
            TOKEN_COMMA => SyntaxTokenKind::Comma,
            TOKEN_OPEN_PAREN => SyntaxTokenKind::OpenParen,
            TOKEN_CLOSE_PAREN => SyntaxTokenKind::CloseParen,
            TOKEN_OPEN_BRACKET => SyntaxTokenKind::OpenBracket,
            TOKEN_CLOSE_BRACKET => SyntaxTokenKind::CloseBracket,
            TOKEN_OPEN_BRACE => SyntaxTokenKind::OpenBrace,
            TOKEN_CLOSE_BRACE => SyntaxTokenKind::CloseBrace,
            TOKEN_DELIM => SyntaxTokenKind::Delim,
            _ => return Err(self.error(StylesheetSyntaxErrorKind::Tag)),
        })
    }
}
