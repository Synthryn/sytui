use std::fmt::Write as _;

use sytui_engine::{
    CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, MAX_UNICODE_INPUT_BYTES,
    REJECTED_LINE_BREAK_CRATE, REJECTED_LINE_BREAK_UNICODE_VERSION,
    SYTUI_EAST_ASIAN_WIDTH_REVISION, SYTUI_GRAPHEME_REVISION, SYTUI_LINE_BREAK_REVISION,
    SYTUI_TAB_SIZE, SYTUI_UNICODE_VERSION, UNICODE_SEGMENTATION_CRATE_VERSION,
    UNICODE_WIDTH_CRATE_VERSION, UnicodeClusterKind, default_unicode_profile, segment_utf8,
    segment_utf8_at, try_segment_utf8, unicode_profile,
};

#[test]
fn profile_metadata_matches_pinned_unicode_17_tables() {
    let narrow = default_unicode_profile();
    let wide = unicode_profile("sytui-unicode-17-cjk-wide-v1").expect("wide profile");

    assert_eq!(narrow, DEFAULT_UNICODE_PROFILE);
    assert_eq!(narrow.unicode_version, SYTUI_UNICODE_VERSION);
    assert_eq!(narrow.unicode_version, "17.0.0");
    assert_eq!(narrow.grapheme_revision, SYTUI_GRAPHEME_REVISION);
    assert_eq!(narrow.line_break_revision, SYTUI_LINE_BREAK_REVISION);
    assert_eq!(narrow.east_asian_width_revision, SYTUI_EAST_ASIAN_WIDTH_REVISION);
    assert_eq!(narrow.ambiguous_width, 1);
    assert_eq!(wide.ambiguous_width, 2);
    assert_eq!(narrow.tab_size, SYTUI_TAB_SIZE);
    assert_eq!(narrow.hash.len(), 64);
    assert_ne!(narrow.hash, wide.hash);
    assert_eq!(UNICODE_SEGMENTATION_CRATE_VERSION, "1.13.3");
    assert_eq!(UNICODE_WIDTH_CRATE_VERSION, "0.2.2");
}

#[test]
fn grapheme_corpus_keeps_zwj_indic_and_combining_sequences_atomic() {
    let value = segment_utf8("a\u{301}👩‍💻क्ष".as_bytes(), default_unicode_profile());

    assert_eq!(
        value.clusters().iter().map(|cluster| cluster.text.as_str()).collect::<Vec<_>>(),
        ["a\u{301}", "👩‍💻", "क्ष"]
    );
    assert_eq!(value.clusters().iter().map(|cluster| cluster.width).collect::<Vec<_>>(), [1, 2, 1]);
    assert!(value.clusters().iter().all(|cluster| cluster.source_end > cluster.source_start));
}

#[test]
fn unicode_17_emoji_and_indic_widths_are_atomic() {
    let value = segment_utf8("a\u{301}🇺🇸👩‍💻क्ष1️⃣👍🏽".as_bytes(), default_unicode_profile());

    assert_eq!(
        value.clusters().iter().map(|cluster| cluster.text.as_str()).collect::<Vec<_>>(),
        ["a\u{301}", "🇺🇸", "👩‍💻", "क्ष", "1️⃣", "👍🏽"]
    );
    assert_eq!(
        value.clusters().iter().map(|cluster| cluster.width).collect::<Vec<_>>(),
        [1, 2, 2, 1, 2, 2]
    );
    assert_eq!(default_unicode_profile().cell_width("\u{301}"), 0);
    assert!(
        value
            .clusters()
            .windows(2)
            .all(|clusters| { clusters[0].source_end == clusters[1].source_start })
    );
}

#[test]
fn width_profiles_distinguish_ambiguous_and_cjk_cells() {
    let narrow = segment_utf8("·界".as_bytes(), default_unicode_profile());
    let wide = segment_utf8("·界".as_bytes(), CJK_WIDE_UNICODE_PROFILE);

    assert_eq!(narrow.clusters()[0].width, 1);
    assert_eq!(narrow.clusters()[1].width, 2);
    assert_eq!(wide.clusters()[0].width, 2);
    assert_eq!(wide.clusters()[1].width, 2);
}

#[test]
fn controls_tabs_and_crlf_follow_the_admission_policy() {
    let value = segment_utf8_at(b"A\tB\r\n\x1bC", default_unicode_profile(), 0);
    let clusters = value.clusters();

    assert_eq!(clusters[0].text, "A");
    assert_eq!(clusters[1].kind, UnicodeClusterKind::Tab);
    assert_eq!(clusters[1].text, "   ");
    assert_eq!(clusters[1].width, 3);
    assert_eq!(clusters[3].kind, UnicodeClusterKind::HardBreak);
    assert_eq!(clusters[3].text, "");
    assert_eq!(clusters[3].width, 0);
    assert_eq!(clusters[4].kind, UnicodeClusterKind::Control);
    assert_eq!(clusters[4].text, "\\x1B");
    assert_eq!(clusters[4].width, 4);
}

#[test]
fn all_mandatory_breaks_reset_tab_columns_and_controls_are_escaped() {
    let value = segment_utf8_at(
        "\tA\r\n\tB\r\tC\n\tD\u{0085}\tE\u{2028}\tF\u{2029}\tG\0\u{007f}\u{0080}".as_bytes(),
        default_unicode_profile(),
        3,
    );
    let clusters = value.clusters();

    assert_eq!(clusters[0].kind, UnicodeClusterKind::Tab);
    assert_eq!(clusters[0].width, 1);
    assert_eq!(clusters[2].kind, UnicodeClusterKind::HardBreak);
    assert_eq!(clusters[3].kind, UnicodeClusterKind::Tab);
    assert_eq!(clusters[3].width, 4);
    assert_eq!(
        clusters.iter().filter(|cluster| cluster.kind == UnicodeClusterKind::HardBreak).count(),
        6
    );
    let controls = clusters
        .iter()
        .filter(|cluster| cluster.kind == UnicodeClusterKind::Control)
        .map(|cluster| cluster.text.as_str())
        .collect::<Vec<_>>();
    assert_eq!(controls, ["\\u{0}", "\\u{7F}", "\\u{80}"]);
    assert!(clusters.iter().all(|cluster| cluster.source_end <= value.source_length()));
}

#[test]
fn bidi_controls_are_escaped_without_changing_rtl_letters() {
    let controls = [
        '\u{061c}', '\u{200e}', '\u{200f}', '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}',
        '\u{202e}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
    ];
    let source = format!("א{}م", controls.iter().collect::<String>());
    let value = segment_utf8(source.as_bytes(), default_unicode_profile());
    let mut expected = String::from("א");
    for control in controls {
        write!(&mut expected, "\\u{{{:X}}}", u32::from(control))
            .expect("writing to a String cannot fail");
    }
    expected.push('م');

    assert_eq!(
        value.clusters().iter().map(|cluster| cluster.text.as_str()).collect::<String>(),
        expected
    );
    assert_eq!(value.clusters().len(), controls.len() + 2);
    for (cluster, control) in value.clusters()[1..=controls.len()].iter().zip(controls) {
        assert_eq!(cluster.kind, UnicodeClusterKind::Control);
        assert_eq!(cluster.text, format!("\\u{{{:X}}}", u32::from(control)));
        assert_eq!(cluster.width, cluster.text.chars().count());
    }
    assert_eq!(value.clusters()[0].text, "א");
    assert_eq!(value.clusters().last().expect("right-to-left text").text, "م");
}

#[test]
fn malformed_utf8_uses_replacement_without_losing_source_offsets() {
    let value = segment_utf8(&[0xc3, 0x28, b'a'], default_unicode_profile());

    assert_eq!(value.source_length(), 3);
    assert_eq!(value.malformed_count(), 1);
    assert_eq!(value.clusters()[0].kind, UnicodeClusterKind::Replacement);
    assert_eq!(value.clusters()[0].text, "�");
    assert_eq!(value.clusters()[0].source_start, 0);
    assert_eq!(value.clusters()[0].source_end, 1);
    assert_eq!(value.clusters()[1].text, "(");
    assert_eq!(value.clusters()[1].source_start, 1);
    assert_eq!(value.clusters()[2].text, "a");
}

#[test]
fn unicode_admission_rejects_oversized_payloads_before_decoding() {
    let input = vec![b'a'; MAX_UNICODE_INPUT_BYTES + 1];
    let error = try_segment_utf8(&input, default_unicode_profile()).expect_err("oversized input");

    assert_eq!(error.actual(), MAX_UNICODE_INPUT_BYTES + 1);
    assert_eq!(error.maximum(), MAX_UNICODE_INPUT_BYTES);
}

#[test]
fn native_segmentation_and_widths_match_the_unicode_17_grapheme_contract() {
    let corpus = include_str!("../../../spec/sytui/unicode/GraphemeBreakTest-17.0.0.txt");
    let width_corpus = include_str!("../../../spec/sytui/unicode/GraphemeWidthTest-17.0.0.txt");
    let width_rows = width_corpus.lines().filter(|line| !line.starts_with('#')).collect::<Vec<_>>();
    assert_eq!(width_rows.len(), 766);
    let profiles = [default_unicode_profile(), CJK_WIDE_UNICODE_PROFILE];
    let mut vector_count = 0;
    for line in corpus.lines() {
        let body = line.split('#').next().unwrap_or_default().trim();
        if body.is_empty() {
            continue;
        }
        let tokens = body.split_whitespace().collect::<Vec<_>>();
        let mut groups = Vec::new();
        let mut current = String::new();
        for index in (1..tokens.len()).step_by(2) {
            if tokens[index - 1] == "÷" && !current.is_empty() {
                groups.push(std::mem::take(&mut current));
            }
            let code_point = u32::from_str_radix(tokens[index], 16).expect("corpus code point");
            current.push(char::from_u32(code_point).expect("corpus scalar"));
        }
        if !current.is_empty() {
            groups.push(current);
        }

        let mut source = String::new();
        let mut expected_boundaries = Vec::with_capacity(groups.len());
        for group in groups {
            let start = source.len();
            source.push_str(&group);
            expected_boundaries.push((start, source.len()));
        }
        let (narrow_widths, wide_widths) =
            width_rows[vector_count].split_once('|').expect("native width row profiles");
        let parse_widths = |widths: &str| {
            widths
                .split(',')
                .map(|width| width.parse::<usize>().expect("native grapheme width"))
                .collect::<Vec<_>>()
        };
        let expected_widths = [parse_widths(narrow_widths), parse_widths(wide_widths)];
        for (profile, profile_widths) in profiles.into_iter().zip(expected_widths) {
            let actual = segment_utf8(source.as_bytes(), profile);
            let actual_boundaries = actual
                .clusters()
                .iter()
                .map(|cluster| (cluster.source_start, cluster.source_end))
                .collect::<Vec<_>>();
            assert_eq!(
                actual_boundaries, expected_boundaries,
                "Unicode grapheme vector {vector_count}"
            );
            let actual_widths =
                actual.clusters().iter().map(|cluster| cluster.width).collect::<Vec<_>>();
            assert_eq!(actual_widths, profile_widths, "Unicode widths vector {vector_count}");
        }
        vector_count += 1;
    }
    assert_eq!(vector_count, 766);
}

#[test]
fn unicode_15_line_break_candidate_is_rejected_for_profile_mismatch() {
    assert_eq!(REJECTED_LINE_BREAK_CRATE, "unicode-linebreak 0.1.5");
    assert_eq!(REJECTED_LINE_BREAK_UNICODE_VERSION, "15.0.0");
    assert_ne!(REJECTED_LINE_BREAK_UNICODE_VERSION, SYTUI_UNICODE_VERSION);
}
