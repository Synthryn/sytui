use super::selected_js_context::LexicalContext;
use super::state::LexicalWork;
use std::collections::BTreeSet;

use super::{
    ByteSpan, ScanState, SourceCandidate, SourceCandidateKind, SourceDiagnostic,
    SourceDiagnosticKind, SourceScannerOptions,
    glob::{expand_braces_bounded, glob_matches},
    lexical::{extract_dynamic_attribute_slots, extract_literals, has_jsx},
    text::extract_text_tokens,
};

pub(super) fn scan_file_source(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let mut work = std::mem::take(&mut state.work);
    if state.selected.is_some() {
        scan_selected_file(identity, source, options, state, &mut work);
    } else {
        scan_generic_file(identity, source, options, state, &mut work);
    }
    if work.exhausted {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(0, source.len()),
            SourceDiagnosticKind::ScanLimitExceeded,
        ));
    }
    state.work = work;
}

fn scan_generic_file(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    let mut literals = Vec::new();
    if state.candidates.len() >= options.max_candidates {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            None,
            SourceDiagnosticKind::TooManyCandidates,
        ));
        return;
    }
    let remaining = options.max_candidates.saturating_sub(state.candidates.len());
    extract_literals(identity, source, remaining, options, &mut literals, state, work);
    let mut literal_index = 0;
    extract_dynamic_attribute_slots(
        identity,
        source,
        |cursor| {
            while literals.get(literal_index).is_some_and(|literal| literal.span().end() <= cursor)
            {
                literal_index += 1;
            }
            literals.get(literal_index).is_some_and(|literal| {
                literal.span().start() <= cursor && cursor < literal.span().end()
            })
        },
        options,
        state,
        &mut LexicalContext::default().with_jsx(has_jsx(identity)),
        work,
    );
    for candidate in &literals {
        for candidate in filter_blocklisted_candidate(candidate, &options.blocklist) {
            if state.candidates.len() >= options.max_candidates {
                return;
            }
            if candidate.source().is_empty() {
                continue;
            }
            if let Some(relative_span) =
                long_token_span(candidate.source(), options.max_token_bytes)
            {
                let span = ByteSpan::new(
                    candidate.span().start().saturating_add(relative_span.0),
                    candidate.span().start().saturating_add(relative_span.1),
                )
                .or(Some(candidate.span()));
                state.diagnostic(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    span,
                    SourceDiagnosticKind::TokenTooLong,
                ));
                continue;
            }
            state.candidates.push(candidate);
        }
    }
    if !state.stopped() && is_plain_text_path(identity) {
        extract_text_tokens(identity, source, options, &literals, state, work);
    }
}

pub(super) fn filter_blocklisted_candidate(
    candidate: &SourceCandidate,
    blocklist: &[String],
) -> Vec<SourceCandidate> {
    if blocklist.is_empty() {
        return vec![candidate.clone()];
    }
    let tokens = split_token_spans(candidate.source());
    if tokens.len() <= 1 {
        return is_blocklisted(candidate.source(), blocklist)
            .then(Vec::new)
            .unwrap_or_else(|| vec![candidate.clone()]);
    }
    let mut filtered = Vec::new();
    for span in tokens {
        let token = &candidate.source()[span.as_range()];
        if is_blocklisted(token, blocklist) {
            continue;
        }
        let start = candidate.span().start().saturating_add(span.start());
        let Some(absolute) = ByteSpan::new(start, start.saturating_add(span.len())) else {
            continue;
        };
        filtered.push(SourceCandidate::new(candidate.file(), absolute, token, candidate.kind()));
    }
    filtered
}

pub(super) fn append_safelist(options: &SourceScannerOptions, state: &mut ScanState) {
    const SAFELIST_FILE: &str = "<safelist>";
    if state.stopped() {
        return;
    }
    let mut seen = BTreeSet::new();
    for pattern in &options.safelist {
        let expanded = expand_braces_bounded(pattern, 0).unwrap_or_default();
        for source in expanded {
            if state.selected.is_some()
                && !state.work.charge(
                    source.len() * (4 + options.blocklist.iter().map(String::len).sum::<usize>()),
                )
            {
                state.scan_limit();
                return;
            }
            for span in split_token_spans(&source) {
                let token = &source[span.as_range()];
                if state.selected.is_some() {
                    if token.is_empty()
                        || is_blocklisted(token, &options.blocklist)
                        || seen.contains(token)
                    {
                        continue;
                    }
                    let before = state.candidates.len();
                    state.admit(SAFELIST_FILE, span, token, SourceCandidateKind::Safelist, options);
                    if state.candidates.len() > before {
                        seen.insert(token.to_owned());
                    }
                    if state.stopped() {
                        return;
                    }
                    continue;
                }
                if token.is_empty()
                    || is_blocklisted(token, &options.blocklist)
                    || !seen.insert(token.to_owned())
                {
                    continue;
                }
                if token.len() > options.max_token_bytes {
                    state.diagnostic(SourceDiagnostic::new(
                        Some(SAFELIST_FILE.to_owned()),
                        Some(span),
                        SourceDiagnosticKind::TokenTooLong,
                    ));
                    continue;
                }
                if state.candidates.len() >= options.max_candidates {
                    state.stop_with(SourceDiagnostic::new(
                        Some(SAFELIST_FILE.to_owned()),
                        Some(span),
                        SourceDiagnosticKind::TooManyCandidates,
                    ));
                    return;
                }
                state.candidates.push(SourceCandidate::new(
                    SAFELIST_FILE,
                    span,
                    token,
                    SourceCandidateKind::Safelist,
                ));
            }
        }
    }
}

pub(super) fn is_blocklisted(token: &str, blocklist: &[String]) -> bool {
    blocklist.iter().any(|pattern| glob_matches(pattern, token))
}

pub(super) fn split_token_spans(source: &str) -> Vec<ByteSpan> {
    token_spans(source).collect()
}

pub(super) fn long_token_span(source: &str, max_token_bytes: usize) -> Option<(usize, usize)> {
    let bytes = source.as_bytes();
    let mut start = 0;
    let mut cursor = 0;
    let mut depth = 0_u8;
    while cursor < bytes.len() {
        let Some(character) = source[cursor..].chars().next() else {
            break;
        };
        if character == '\\' {
            cursor += character.len_utf8();
            if cursor < bytes.len() {
                cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
            }
            continue;
        }
        if matches!(character, '[' | '(') {
            depth = depth.saturating_add(1);
        } else if matches!(character, ']' | ')') {
            depth = depth.saturating_sub(1);
        } else if character.is_whitespace() && depth == 0 {
            if cursor.saturating_sub(start) > max_token_bytes {
                return Some((start, cursor));
            }
            cursor += character.len_utf8();
            start = cursor;
            continue;
        }
        cursor += character.len_utf8();
    }
    (cursor.saturating_sub(start) > max_token_bytes).then_some((start, cursor))
}

pub(super) fn is_plain_text_path(identity: &str) -> bool {
    matches!(
        identity.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase()),
        Some(extension)
            if matches!(
                extension.as_str(),
                "astro"
                    | "html"
                    | "htm"
                    | "js"
                    | "jsx"
                    | "md"
                    | "mdx"
                    | "mjs"
                    | "cjs"
                    | "svelte"
                    | "text"
                    | "ts"
                    | "tsx"
                    | "txt"
                    | "vue"
            )
    )
}

fn scan_selected_file(
    identity: &str,
    source: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    work: &mut LexicalWork,
) {
    let mut exclusions = vec![0_u8; source.len()];
    if !work.charge(source.len()) {
        state.stop_with(SourceDiagnostic::new(
            Some(identity.to_owned()),
            ByteSpan::new(0, source.len()),
            SourceDiagnosticKind::ScanLimitExceeded,
        ));
        return;
    }
    super::lexical::walk_literals(
        identity,
        source,
        options,
        state,
        |span, content, state, work| {
            let block_work = options.blocklist.iter().map(String::len).sum::<usize>();
            if !content.len().checked_mul(3 + block_work).is_some_and(|bytes| work.charge(bytes)) {
                state.stop_with(SourceDiagnostic::new(
                    Some(identity.to_owned()),
                    ByteSpan::new(0, source.len()),
                    SourceDiagnosticKind::ScanLimitExceeded,
                ));
                return;
            }
            if options.blocklist.is_empty() {
                state.admit(identity, span, content, SourceCandidateKind::String, options);
            } else {
                for relative in token_spans(content) {
                    let token = &content[relative.as_range()];
                    if is_blocklisted(token, &options.blocklist) {
                        continue;
                    }
                    if let Some(absolute) = ByteSpan::new(
                        span.start() + relative.start(),
                        span.start() + relative.end(),
                    ) {
                        state.admit(
                            identity,
                            absolute,
                            token,
                            SourceCandidateKind::String,
                            options,
                        );
                    }
                    if state.stopped() {
                        break;
                    }
                }
            }
        },
        &mut LexicalContext::new(&mut exclusions).with_jsx(has_jsx(identity)),
        work,
    );
    if work.exhausted || state.stopped() {
        if work.exhausted {
            state.stop_with(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(0, source.len()),
                SourceDiagnosticKind::ScanLimitExceeded,
            ));
        }
        return;
    }
    extract_dynamic_attribute_slots(
        identity,
        source,
        |_| false,
        options,
        state,
        &mut LexicalContext::new(&mut exclusions).with_jsx(has_jsx(identity)),
        work,
    );
    if !state.stopped() && is_plain_text_path(identity) {
        super::text::extract_selected_text_tokens(
            identity,
            source,
            options,
            &exclusions,
            state,
            work,
        );
    }
}

fn token_spans(source: &str) -> impl Iterator<Item = ByteSpan> + '_ {
    let mut cursor = 0;
    std::iter::from_fn(move || {
        while cursor < source.len()
            && source[cursor..].chars().next().is_some_and(char::is_whitespace)
        {
            cursor += source[cursor..].chars().next().map_or(1, char::len_utf8);
        }
        let start = cursor;
        let mut depth = 0_u8;
        while cursor < source.len() {
            let character = source[cursor..].chars().next()?;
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
            } else if depth == 0 && character.is_whitespace() {
                break;
            }
            cursor += character.len_utf8();
        }
        ByteSpan::new(start, cursor).filter(|span| !span.is_empty())
    })
}
