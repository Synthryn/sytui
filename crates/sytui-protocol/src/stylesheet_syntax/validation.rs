use super::generated::{
    LIMIT_COMMENTS, LIMIT_NESTING, LIMIT_NODES, LIMIT_RULES, LIMIT_SELECTORS, LIMIT_TOKENS,
};
use super::{
    Reader, Result, StylesheetSyntaxErrorKind, StylesheetSyntaxStats, SyntaxBlock, SyntaxNode,
    SyntaxNodes, SyntaxSelectors, SyntaxSpan, SyntaxTokenKind, SyntaxTokens,
};
use StylesheetSyntaxErrorKind as Kind;

pub(super) fn nodes(
    mut list: SyntaxNodes<'_>,
    parent: SyntaxSpan,
    depth: usize,
    stats: &mut StylesheetSyntaxStats,
) -> Result<()> {
    let mut end = parent.start;
    while let Some(node) = list.next() {
        let node = node?;
        let span = node.span();
        if span.start == span.end || span.start < end || !parent.contains(span) {
            return Err(list.reader.error(Kind::Span));
        }
        end = span.end;
        bump(&mut stats.nodes, LIMIT_NODES, list.reader)?;
        match node {
            SyntaxNode::Comment { .. } => bump(&mut stats.comments, LIMIT_COMMENTS, list.reader)?,
            SyntaxNode::Declaration { property, value_span, tokens: values, .. } => {
                if property.is_empty() || !span.contains(value_span) {
                    return Err(list.reader.error(Kind::Value));
                }
                tokens(values, value_span, value_span, depth, stats, true)?;
            }
            SyntaxNode::StyleRule { selectors, block: body, .. }
            | SyntaxNode::Keyframe { selectors, block: body, .. } => {
                bump(&mut stats.rules, LIMIT_RULES, list.reader)?;
                arms(selectors, span, depth, stats)?;
                block(body, span, depth, stats)?;
            }
            SyntaxNode::AtRule { prelude_span, tokens: values, block: body, .. } => {
                bump(&mut stats.rules, LIMIT_RULES, list.reader)?;
                if !span.contains(prelude_span) {
                    return Err(list.reader.error(Kind::Span));
                }
                tokens(values, prelude_span, span, depth, stats, false)?;
                if let Some(body) = body {
                    block(body, span, depth, stats)?;
                }
            }
        }
    }
    list.reader.finish()
}

fn bump(value: &mut usize, limit: usize, reader: Reader<'_>) -> Result<()> {
    if *value >= limit {
        return Err(reader.error(Kind::Limit));
    }
    *value += 1;
    Ok(())
}

fn block(
    body: SyntaxBlock<'_>,
    parent: SyntaxSpan,
    depth: usize,
    stats: &mut StylesheetSyntaxStats,
) -> Result<()> {
    let reader = body.items.reader;
    if depth >= LIMIT_NESTING {
        return Err(reader.error(Kind::Limit));
    }
    if body.span.start == body.span.end
        || !parent.contains(body.span)
        || !body.span.contains(body.content_span)
    {
        return Err(reader.error(Kind::Span));
    }
    bump(&mut stats.nodes, LIMIT_NODES, reader)?;
    nodes(body.items, body.content_span, depth + 1, stats)
}

fn arms(
    mut list: SyntaxSelectors<'_>,
    parent: SyntaxSpan,
    depth: usize,
    stats: &mut StylesheetSyntaxStats,
) -> Result<()> {
    if list.remaining == 0 {
        return Err(list.reader.error(Kind::Value));
    }
    let mut end = parent.start;
    while let Some(selector) = list.next() {
        let selector = selector?;
        if selector.span.start < end || !parent.contains(selector.span) {
            return Err(list.reader.error(Kind::Span));
        }
        end = selector.span.end;
        bump(&mut stats.selectors, LIMIT_SELECTORS, list.reader)?;
        tokens(selector.tokens, selector.span, parent, depth, stats, true)?;
    }
    list.reader.finish()
}

fn tokens(
    mut list: SyntaxTokens<'_>,
    trimmed: SyntaxSpan,
    parent: SyntaxSpan,
    depth: usize,
    stats: &mut StylesheetSyntaxStats,
    required: bool,
) -> Result<()> {
    let mut end = parent.start;
    let mut significant = None::<SyntaxSpan>;
    let mut stack = [0_u8; LIMIT_NESTING];
    let mut nesting = 0;
    while let Some(token) = list.next() {
        let token = token?;
        if token.span.start == token.span.end
            || token.span.start < end
            || !parent.contains(token.span)
        {
            return Err(list.reader.error(Kind::Span));
        }
        end = token.span.end;
        bump(&mut stats.tokens, LIMIT_TOKENS, list.reader)?;
        if !token.kind.trivia() {
            if !trimmed.contains(token.span) {
                return Err(list.reader.error(Kind::Span));
            }
            significant = Some(SyntaxSpan {
                start: significant.map_or(token.span.start, |span| span.start),
                end: token.span.end,
            });
        }
        delimiter(token.kind, &mut stack, &mut nesting, depth, list.reader)?;
    }
    if nesting != 0 {
        return Err(list.reader.error(Kind::Value));
    }
    match significant {
        Some(span) if span != trimmed => return Err(list.reader.error(Kind::Span)),
        None if required || trimmed.start != trimmed.end => {
            return Err(list.reader.error(Kind::Value));
        }
        _ => {}
    }
    list.reader.finish()
}

fn delimiter(
    kind: SyntaxTokenKind,
    stack: &mut [u8; LIMIT_NESTING],
    nesting: &mut usize,
    depth: usize,
    reader: Reader<'_>,
) -> Result<()> {
    use SyntaxTokenKind as Token;
    let open = match kind {
        Token::Function | Token::OpenParen => 1,
        Token::OpenBracket => 2,
        Token::OpenBrace => 3,
        _ => 0,
    };
    if open != 0 {
        if depth + *nesting >= LIMIT_NESTING {
            return Err(reader.error(Kind::Limit));
        }
        let entry = stack.get_mut(*nesting).ok_or_else(|| reader.error(Kind::Limit))?;
        *entry = open;
        *nesting += 1;
    }
    let close = match kind {
        Token::CloseParen => 1,
        Token::CloseBracket => 2,
        Token::CloseBrace => 3,
        _ => 0,
    };
    if close != 0 {
        *nesting = nesting.checked_sub(1).ok_or_else(|| reader.error(Kind::Value))?;
        if stack.get(*nesting) != Some(&close) {
            return Err(reader.error(Kind::Value));
        }
    }
    Ok(())
}
