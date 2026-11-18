use sytui_engine::{
    ByteSpan, MAX_ARBITRARY_NESTING, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS,
    MAX_UTILITY_LENGTH, StyleUtilityInterner, UtilityParseErrorKind, UtilityPrefixKind,
    UtilityToken, parse_utility_token, tokenize_utility_list,
};

#[test]
fn golden_tokens_preserve_order_raw_text_and_byte_provenance() {
    let source = "  hover:focus:bg-[rgb(1, 2)]\u{2003}p-1";
    let parsed = tokenize_utility_list(source).expect("class list");
    assert_eq!(parsed.as_str(), source);
    assert_eq!(
        parsed.tokens().iter().map(UtilityToken::as_str).collect::<Vec<_>>(),
        ["hover:focus:bg-[rgb(1, 2)]", "p-1",]
    );

    let first = &parsed.tokens()[0];
    assert_eq!(first.span(), ByteSpan::new(2, 28).expect("span"));
    assert_eq!(first.body(), "bg-[rgb(1, 2)]");
    assert_eq!(first.body_span(), ByteSpan::new(14, 28).expect("body span"));
    assert_eq!(first.prefixes().len(), 2);
    assert_eq!(first.prefixes()[0].as_str(), "hover");
    assert_eq!(first.prefixes()[1].as_str(), "focus");
    assert!(matches!(first.prefixes()[0].kind(), UtilityPrefixKind::Identifier));
    assert_eq!(
        first.provenance().prefixes(),
        &[ByteSpan::new(2, 7).expect("prefix span"), ByteSpan::new(8, 13).expect("prefix span"),]
    );
}

#[test]
fn arbitrary_brackets_parentheses_and_variant_prefixes_are_balanced() {
    let parsed = tokenize_utility_list(
        "[&:nth-child(-n+3)]:hover:content-['hello\\_world'] (theme(--brand)):bg-red",
    )
    .expect("balanced arbitrary grammar");
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed.tokens()[0].prefixes()[0].kind(), UtilityPrefixKind::ArbitraryBracket);
    assert_eq!(parsed.tokens()[1].prefixes()[0].kind(), UtilityPrefixKind::ArbitraryParenthesis);
    assert_eq!(parsed.tokens()[0].prefixes()[0].unescaped(), "[&:nth-child(-n+3)]");
    assert_eq!(parsed.tokens()[0].unescaped_body(), "content-['hello_world']");
}

#[test]
fn escaping_keeps_reserved_bytes_inside_one_token() {
    let parsed = tokenize_utility_list(r"hover\:literal foo\ bar bg-[url(foo\]bar)]")
        .expect("escaped source");
    assert_eq!(
        parsed.tokens().iter().map(UtilityToken::as_str).collect::<Vec<_>>(),
        [r"hover\:literal", r"foo\ bar", r"bg-[url(foo\]bar)]",]
    );
    assert_eq!(parsed.tokens()[0].prefixes().len(), 0);
    assert_eq!(parsed.tokens()[0].unescaped_body(), "hover:literal");
    assert_eq!(parsed.tokens()[1].unescaped_body(), "foo bar");
    assert_eq!(parsed.tokens()[2].unescaped_body(), "bg-[url(foo]bar)]");
}

#[test]
fn important_marker_policy_matches_current_typescript_boundary() {
    for source in ["!p-1", "p-1!", "hover:!bg-red"] {
        let error = tokenize_utility_list(source).expect_err("important marker is rejected");
        assert_eq!(error.kind(), UtilityParseErrorKind::ImportantMarkerUnsupported);
    }
    assert!(!sytui_engine::important_markers_accepted());
    parse_utility_token(r"p-\!1").unwrap();
}

#[test]
fn malformed_input_reports_stable_bounded_spans() {
    let cases = [
        ("hover::bg-red", UtilityParseErrorKind::EmptyVariant, 6..7),
        ("bg-[x", UtilityParseErrorKind::UnclosedDelimiter, 3..5),
        ("bg-[]", UtilityParseErrorKind::EmptyArbitraryValue, 3..5),
        (r"bg-[x\", UtilityParseErrorKind::DanglingEscape, 5..6),
        ("bg-[(x]", UtilityParseErrorKind::UnmatchedClosingDelimiter, 6..7),
    ];
    for (source, kind, range) in cases {
        let error = tokenize_utility_list(source).expect_err("malformed utility");
        assert_eq!(error.kind(), kind, "{source}");
        assert_eq!(error.span(), ByteSpan::new(range.start, range.end).expect("error span"));
        assert!(error.span().end() <= source.len());
    }
}

#[test]
fn unicode_is_rejected_only_in_identifier_positions_and_spans_are_utf8_safe() {
    let error = tokenize_utility_list("fg-é").expect_err("identifier must be ASCII");
    assert_eq!(error.kind(), UtilityParseErrorKind::NonAsciiIdentifier);
    assert_eq!(error.span(), ByteSpan::new(3, 5).expect("unicode span"));

    let parsed = tokenize_utility_list("bg-[é] @compact:bg-red").expect("arbitrary Unicode");
    assert_eq!(parsed.tokens()[0].body(), "bg-[é]");
    assert_eq!(parsed.tokens()[1].prefixes()[0].as_str(), "@compact");
}

#[test]
fn source_token_nesting_and_count_limits_fail_before_publication() {
    let too_long = "x".repeat(MAX_CLASS_NAME_LENGTH + 1);
    let error = tokenize_utility_list(&too_long).expect_err("source limit");
    assert_eq!(error.kind(), UtilityParseErrorKind::SourceTooLong);

    let too_many = (0..=MAX_CLASS_NAME_TOKENS).map(|_| "x").collect::<Vec<_>>().join(" ");
    let error = tokenize_utility_list(&too_many).expect_err("token limit");
    assert_eq!(error.kind(), UtilityParseErrorKind::TooManyTokens);

    let oversized = format!("bg-[{}]", "x".repeat(MAX_UTILITY_LENGTH));
    let error = tokenize_utility_list(&oversized).expect_err("token limit");
    assert_eq!(error.kind(), UtilityParseErrorKind::TokenTooLong);

    let nested = format!(
        "bg-{}x{}",
        "[".repeat(MAX_ARBITRARY_NESTING + 1),
        "]".repeat(MAX_ARBITRARY_NESTING + 1)
    );
    let error = tokenize_utility_list(&nested).expect_err("nesting limit");
    assert_eq!(error.kind(), UtilityParseErrorKind::NestingTooDeep);
}

#[test]
fn simple_generated_inputs_round_trip_without_reordering() {
    let mut source = String::new();
    for index in 0..128 {
        if index != 0 {
            source.push(if index % 2 == 0 { '\t' } else { ' ' });
        }
        source.push_str("p-");
        source.push_str(&(index % 10).to_string());
    }
    let parsed = tokenize_utility_list(&source).expect("generated bounded list");
    let round_trip = parsed.tokens().iter().map(UtilityToken::as_str).collect::<Vec<_>>().join(" ");
    assert_eq!(round_trip, source.replace('\t', " "));
}

#[test]
fn fuzz_style_bounded_sources_never_escape_their_input_spans() {
    let alphabet =
        ['a', '0', '-', ':', '@', '[', ']', '(', ')', '\\', '!', '#', ' ', '\t', '\0', 'é'];
    let mut state = 0x9e37_79b9_u32;
    for length in 0..64 {
        let mut source = String::new();
        for _ in 0..length {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            source.push(alphabet[(state as usize) % alphabet.len()]);
        }
        if let Err(error) = tokenize_utility_list(&source) {
            assert!(error.span().end() <= source.len());
            assert!(source.is_char_boundary(error.span().start()));
            assert!(source.is_char_boundary(error.span().end()));
        }
    }
}

#[test]
fn interning_returns_stable_handles_without_reparsing_hits() {
    let mut interner = StyleUtilityInterner::with_max_entries(2);
    let first = interner.intern("hover:bg-red").expect("first intern");
    let stale_id = first.id();
    let again = interner.intern("hover:bg-red").expect("cache hit");
    assert_eq!(first.id(), again.id());
    assert_eq!(interner.parse_count(), 1);
    assert_eq!(first.parsed(), again.parsed());

    let mut other = StyleUtilityInterner::new();
    let other_entry = other.intern("hover:bg-red").expect("other intern");
    assert_ne!(stale_id, other_entry.id());
    assert!(other.get(stale_id).is_none());

    let second = interner.intern("focus:bg-blue").expect("second intern");
    assert_eq!(interner.get(second.id()).expect("stored list").as_str(), "focus:bg-blue");
    let error = interner.intern("active:bg-green").expect_err("interner limit");
    assert_eq!(error.kind(), UtilityParseErrorKind::InternerFull);
    assert_eq!(interner.len(), 2);

    interner.clear();
    assert!(interner.get(stale_id).is_none());
    let replacement = interner.intern("hover:bg-red").expect("reinsert after clear");
    assert_ne!(stale_id, replacement.id());
    assert!(interner.get(stale_id).is_none());
    assert!(interner.get(replacement.id()).is_some());
}

#[test]
fn structured_prefixes_preserve_payloads_and_identifier_guards() {
    let token =
        parse_utility_token("min-[640.5px]:data-[kind=menu]:p-2").expect("structured prefixes");
    assert_eq!(token.body(), "p-2");
    assert_eq!(
        token.prefixes().iter().map(sytui_engine::UtilityVariantPrefix::as_str).collect::<Vec<_>>(),
        ["min-[640.5px]", "data-[kind=menu]"]
    );
    assert_eq!(
        token.provenance().prefixes(),
        &[
            ByteSpan::new(0, 13).expect("responsive span"),
            ByteSpan::new(14, 30).expect("attribute span"),
        ]
    );
    let named = parse_utility_token("@min-[40rem]/main:p-2").expect("named structured prefix");
    assert_eq!(named.prefixes()[0].as_str(), "@min-[40rem]/main");
    assert_eq!(named.prefixes()[0].kind(), UtilityPrefixKind::NamedCondition);
    let escaped = parse_utility_token(r"data-[label=\界]:p-1").expect("escaped arbitrary data");
    assert_eq!(escaped.prefixes()[0].unescaped(), "data-[label=界]");
    for (source, kind) in [
        ("min-[]:p-1", UtilityParseErrorKind::EmptyArbitraryValue),
        ("min-50%:p-1", UtilityParseErrorKind::InvalidCharacter),
        ("min-[640px:p-1", UtilityParseErrorKind::UnclosedDelimiter),
        ("data-[x=y]界:p-1", UtilityParseErrorKind::NonAsciiIdentifier),
        ("data-[x=\n]:p-1", UtilityParseErrorKind::ControlCharacter),
    ] {
        assert_eq!(
            parse_utility_token(source).expect_err("invalid structured prefix").kind(),
            kind
        );
    }
}
