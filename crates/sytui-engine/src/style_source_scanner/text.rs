use super::state::LexicalWork;
use super::{
    ByteSpan, ScanState, SourceCandidate, SourceCandidateKind, SourceDiagnostic,
    SourceDiagnosticKind, SourceScannerOptions, candidates::is_blocklisted,
    lexical::source_language, strings::skip_comment,
};
pub(super) fn extract_text_tokens(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    literals: &[SourceCandidate],
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    extract_text_tokens_inner(identity, source, options, literals, &[], state, work);
}

pub(super) fn extract_selected_text_tokens(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    exclusions: &[u8],
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    extract_text_tokens_inner(identity, source, options, &[], exclusions, state, work);
}

#[expect(
    clippy::too_many_lines,
    reason = "One bounded pass keeps plain-text token spans deterministic."
)]
fn extract_text_tokens_inner(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    literals: &[SourceCandidate],
    exclusions: &[u8],
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    let mut cursor = 0;
    let mut literal_index = 0;
    let language = source_language(identity);
    while cursor < source.len() {
        if !work.charge(4) {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(cursor, cursor),
                SourceDiagnosticKind::ScanLimitExceeded,
            ));
            return;
        }
        if exclusions.get(cursor) == Some(&1) {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        if state.stopped() {
            return;
        }
        if let Some(next) = skip_comment(source, cursor, language, work) {
            cursor = next;
            continue;
        }
        while literals.get(literal_index).is_some_and(|literal| literal.span().end() <= cursor) {
            literal_index += 1;
        }
        if let Some(literal) = literals.get(literal_index) {
            if literal.span().start() <= cursor && cursor < literal.span().end() {
                cursor = literal.span().end();
                continue;
            }
        }
        let Some(character) = source[cursor..].chars().next() else {
            break;
        };
        if character.is_whitespace() {
            cursor += character.len_utf8();
            continue;
        }
        let start = cursor;
        let mut depth = 0_u8;
        while cursor < source.len() {
            if !work.charge(4) {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(cursor, cursor),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
                return;
            }
            if exclusions.get(cursor) == Some(&1) {
                break;
            }
            if literals.get(literal_index).is_some_and(|literal| {
                literal.span().start() <= cursor && cursor < literal.span().end()
            }) {
                break;
            }
            let Some(character) = source[cursor..].chars().next() else {
                break;
            };
            if character == '\\' {
                cursor += character.len_utf8();
                if cursor < source.len() {
                    cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
                }
                continue;
            }
            if matches!(character, '[' | '(') {
                depth = depth.saturating_add(1);
            } else if matches!(character, ']' | ')') {
                depth = depth.saturating_sub(1);
            } else if depth == 0
                && (character.is_whitespace() || !is_text_token_character(character))
            {
                break;
            }
            cursor += character.len_utf8();
        }
        if cursor == start {
            cursor += character.len_utf8();
            continue;
        }
        let Some(span) = ByteSpan::new(start, cursor) else {
            break;
        };
        let token = &source[span.as_range()];
        let selected_facts = if state.selected.is_some() {
            let Some(facts) = prepare_selected_token(
                token.len(),
                options.blocklist.iter().map(String::len),
                token.bytes(),
                work,
            ) else {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(cursor, cursor),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
                return;
            };
            Some(facts)
        } else {
            None
        };
        if token.is_empty()
            || selected_facts.map_or_else(|| token.contains(['{', '}']), |facts| facts.has_brace)
        {
            continue;
        }
        if !plain_token_has_source_boundaries(source, start, cursor) {
            continue;
        }
        if let Some(facts) = selected_facts {
            if token.len() <= options.max_token_bytes && is_blocklisted(token, &options.blocklist) {
                continue;
            }
            let before = work.trim_end(&source[..start]).chars().next_back();
            let after = work.trim_start(&source[cursor..]).chars().next();
            if work.exhausted {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(cursor, cursor),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
                return;
            }
            let markup_boundary =
                matches!(before, Some('<' | '>')) || matches!(after, Some('<' | '>'));
            if token.len() > options.max_token_bytes
                || facts.looks_like
                || (markup_boundary && is_singleton_utility(token))
            {
                state.admit(identity, span, token, SourceCandidateKind::Text, options);
            }
            continue;
        }
        if token.len() > options.max_token_bytes {
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TokenTooLong,
            ));
            continue;
        }
        let markup_boundary =
            matches!(source[..start].trim_end().chars().next_back(), Some('<' | '>'))
                || matches!(source[cursor..].trim_start().chars().next(), Some('<' | '>'));
        if is_blocklisted(token, &options.blocklist)
            || !(looks_like_plain_candidate(token)
                || (markup_boundary && is_singleton_utility(token)))
        {
            continue;
        }
        if state.candidates.len() >= options.max_candidates {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                Some(span),
                SourceDiagnosticKind::TooManyCandidates,
            ));
            return;
        }
        state.candidates.push(SourceCandidate::new(
            identity,
            span,
            token,
            SourceCandidateKind::Text,
        ));
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct TokenFacts {
    has_brace: bool,
    looks_like: bool,
}

fn token_facts(bytes: impl Iterator<Item = u8>) -> TokenFacts {
    let mut facts = TokenFacts::default();
    for (index, byte) in bytes.enumerate() {
        match byte {
            b'{' | b'}' => facts.has_brace = true,
            b'-' | b':' | b'[' | b']' | b'(' | b')' => facts.looks_like = true,
            b'@' if index == 0 => facts.looks_like = true,
            _ => {}
        }
    }
    facts
}

fn preparation_bytes(
    token_len: usize,
    mut blocklist_lengths: impl Iterator<Item = usize>,
) -> Option<usize> {
    // Replace seven token searches with one pass; conserve the other three allowances.
    let factor = blocklist_lengths.try_fold(4_usize, usize::checked_add)?;
    token_len.checked_mul(factor)
}

fn prepare_selected_token(
    token_len: usize,
    blocklist_lengths: impl Iterator<Item = usize>,
    bytes: impl Iterator<Item = u8>,
    work: &mut LexicalWork,
) -> Option<TokenFacts> {
    let reserved = preparation_bytes(token_len, blocklist_lengths)?;
    if !work.charge(reserved) {
        return None;
    }
    Some(token_facts(bytes))
}

pub(super) fn plain_token_has_source_boundaries(source: &str, start: usize, end: usize) -> bool {
    let before = source[..start].chars().next_back();
    let after = source[end..].chars().next();
    !matches!(before, Some('\'' | '"' | '`' | '{' | '}'))
        && !matches!(after, Some('\'' | '"' | '`' | '{' | '}'))
}

pub(super) fn is_text_token_character(character: char) -> bool {
    character.is_alphanumeric()
        || matches!(
            character,
            '@' | '#'
                | '['
                | ']'
                | '('
                | ')'
                | ':'
                | '/'
                | '%'
                | '.'
                | '_'
                | '-'
                | '!'
                | '\\'
                | '+'
                | '*'
                | '?'
                | '~'
        )
}

pub(super) fn looks_like_plain_candidate(token: &str) -> bool {
    token.contains('-')
        || token.contains(':')
        || token.contains('[')
        || token.contains(']')
        || token.contains('(')
        || token.contains(')')
        || token.starts_with('@')
}

pub(super) fn is_singleton_utility(token: &str) -> bool {
    matches!(
        token,
        "block"
            | "inline"
            | "inline-block"
            | "flex"
            | "inline-flex"
            | "grid"
            | "hidden"
            | "visible"
            | "static"
            | "fixed"
            | "absolute"
            | "relative"
            | "sticky"
            | "isolate"
            | "container"
            | "truncate"
            | "underline"
            | "overline"
            | "italic"
            | "uppercase"
            | "lowercase"
            | "capitalize"
            | "normal-case"
            | "antialiased"
            | "subpixel-antialiased"
    )
}

#[cfg(test)]
mod tests {
    use super::super::state::SourceAdmission;
    use super::*;

    fn assert_old_facts(token: &str) {
        let mut visits = 0;
        let facts = token_facts(token.bytes().inspect(|_| visits += 1));
        assert_eq!(visits, token.len());
        assert_eq!(
            facts,
            TokenFacts {
                has_brace: token.contains(['{', '}']),
                looks_like: looks_like_plain_candidate(token),
            },
            "{token:?}",
        );
    }

    #[test]
    fn fused_facts_match_raw_predicates_for_ascii_unicode_and_escapes() {
        for token in [
            "",
            "ordinary",
            "123",
            "@",
            "a@b",
            "é@字",
            "@é字",
            "\\{",
            "\\}",
            "\\-",
            "\\\\:",
            "\\字",
            "[-:(é)]",
            "{}-:[]()",
            "é\u{2003}字",
        ] {
            assert_old_facts(token);
        }
        for byte in 0_u8..=127 {
            let character = char::from(byte);
            for prefix in ["", "@", "é", "\\", "\\\\"] {
                for suffix in ["", "字", "@", "-:[](){}"] {
                    assert_old_facts(&format!("{prefix}{character}{suffix}"));
                }
            }
        }
        for left in "{}-:[]()@é\\".chars() {
            for right in "{}-:[]()@字\\".chars() {
                assert_old_facts(&format!("{left}{right}"));
            }
        }
    }

    #[test]
    fn fused_facts_visit_each_source_byte_once_instead_of_seven_searches() {
        let token = "ordinary_identifier123";
        let mut fused_visits = 0;
        let facts = token_facts(token.bytes().inspect(|_| fused_visits += 1));
        let mut old_visits = 0;
        let mut contains = |markers: &[u8]| {
            token.bytes().inspect(|_| old_visits += 1).any(|byte| markers.contains(&byte))
        };
        let has_brace = contains(b"{}");
        let looks_like = contains(b"-")
            || contains(b":")
            || contains(b"[")
            || contains(b"]")
            || contains(b"(")
            || contains(b")")
            || token.starts_with('@');
        assert_eq!(facts, TokenFacts { has_brace, looks_like });
        assert_eq!(fused_visits, token.len());
        assert_eq!(old_visits, 7 * token.len());
    }

    #[test]
    fn selected_preparation_reserves_exact_conserved_allowance_before_visiting_bytes() {
        let token = "p-1";
        for lengths in [vec![], vec![2, 3]] {
            let required = token.len() * (4 + lengths.iter().sum::<usize>());
            assert_eq!(preparation_bytes(token.len(), lengths.iter().copied()), Some(required));
            for missing in [0, 1] {
                let mut work = LexicalWork::default();
                work.selected = true;
                assert!(work.charge(67_108_864 - required + missing));
                let mut visits = 0;
                let facts = prepare_selected_token(
                    token.len(),
                    lengths.iter().copied(),
                    token.bytes().inspect(|_| visits += 1),
                    &mut work,
                );
                assert_eq!(facts.is_some(), missing == 0);
                assert_eq!(work.exhausted, missing != 0);
                assert_eq!(visits, if missing == 0 { token.len() } else { 0 });
            }
        }
    }

    #[test]
    fn selected_preparation_checked_sum_and_product_fail_before_facts() {
        assert_eq!(preparation_bytes(1, [usize::MAX].into_iter()), None);
        assert_eq!(preparation_bytes(1, [usize::MAX - 4, 1].into_iter()), None);
        assert_eq!(preparation_bytes(usize::MAX, [].into_iter()), None);
        let mut work = LexicalWork::default();
        work.selected = true;
        let mut visits = 0;
        assert_eq!(
            prepare_selected_token(
                1,
                [usize::MAX].into_iter(),
                b"p".iter().copied().inspect(|_| visits += 1),
                &mut work,
            ),
            None
        );
        assert_eq!(visits, 0);
    }

    #[test]
    fn selected_and_generic_text_preserve_candidates_spans_and_boundaries() {
        let source = "p-1 é-p-2 a@b @root \\{p-3 x\\-y [p-4,(p-5)] <flex> 'p-6' {p-7} \\字-p-8";
        let options = SourceScannerOptions::default();
        for blocklist in [vec![], vec!["p-1".to_owned(), "x*".to_owned()]] {
            let options = SourceScannerOptions { blocklist, ..options.clone() };
            let mut selected = ScanState::new(1024);
            selected.select(Box::new(|_| Ok(SourceAdmission::Admit)), Vec::new());
            let mut selected_work = LexicalWork::default();
            selected_work.selected = true;
            extract_selected_text_tokens(
                "source.txt",
                source,
                &options,
                &[],
                &mut selected,
                &mut selected_work,
            );
            let mut generic = ScanState::new(1024);
            extract_text_tokens(
                "source.txt",
                source,
                &options,
                &[],
                &mut generic,
                &mut LexicalWork::default(),
            );
            assert!(!selected_work.exhausted);
            assert_eq!(selected.candidates, generic.candidates);
            assert!(!selected.candidates.is_empty());
        }
    }
}
