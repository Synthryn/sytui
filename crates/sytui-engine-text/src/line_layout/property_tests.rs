//! Property tests for line breaking and cell width. `PROPTEST_CASES=20000 cargo test -p
//! sytui-engine-text line_layout::property_tests` runs a longer search than the default count.

use proptest::prelude::*;
use unicode_segmentation::UnicodeSegmentation;

use super::{
    LineBreakOpportunity, classify_boundaries, hard_bound, truncate_text, wrap_text, wrap_text_at,
};
use crate::{
    CJK_WIDE_UNICODE_PROFILE, UnicodeClusterKind, UnicodeProfile, default_unicode_profile,
    segment_utf8,
};

const PIECES: &[&str] = &[
    "a",
    "word",
    "  ",
    " ",
    "-",
    "/",
    ".",
    ",",
    ")",
    "(",
    "!",
    "\n",
    "\r\n",
    "\t",
    "e\u{301}",
    "\u{200b}",
    "\u{2060}",
    "\u{a0}",
    "\u{200d}",
    "\u{4e2d}\u{6587}",
    "\u{ac00}",
    "\u{1f600}",
    "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
    "\u{1f1ef}\u{1f1f5}",
    "\u{fe0f}",
    "\u{ff21}",
    "\u{b1}",
];

fn text() -> impl Strategy<Value = String> {
    let piece = prop_oneof![
        4 => proptest::sample::select(PIECES).prop_map(str::to_owned),
        1 => any::<char>().prop_map(String::from),
    ];
    proptest::collection::vec(piece, 0..16).prop_map(|pieces| pieces.concat())
}

fn profile() -> impl Strategy<Value = UnicodeProfile> {
    prop_oneof![Just(default_unicode_profile()), Just(CJK_WIDE_UNICODE_PROFILE)]
}

/// Cells the engine assigns to `text`; a control character is shown as a visible token, so its
/// width is the cluster's and not the Unicode table's.
fn cells(profile: UnicodeProfile, text: &str) -> usize {
    segment_utf8(text.as_bytes(), profile).clusters().iter().map(|cluster| cluster.width).sum()
}

proptest! {
    #[test]
    fn wrapped_lines_cover_the_text_on_grapheme_boundaries(
        text in text(),
        columns in 1_usize..40,
        profile in profile(),
    ) {
        let lines = wrap_text(&text, columns, profile).expect("bounded input");
        let boundaries: Vec<usize> = text
            .grapheme_indices(true)
            .map(|(start, _)| start)
            .chain([text.len()])
            .collect();
        let mut consumed = 0;
        for line in &lines {
            prop_assert!(boundaries.contains(&line.source_start), "{line:?}");
            prop_assert!(boundaries.contains(&line.source_end), "{line:?}");
            prop_assert!(consumed <= line.source_start && line.source_start <= line.source_end);
            // Only a hard break may sit between two lines.
            let skipped = segment_utf8(&text.as_bytes()[consumed..line.source_start], profile);
            prop_assert!(
                skipped.clusters().iter().all(|cluster| cluster.kind == UnicodeClusterKind::HardBreak),
                "text between lines is not a hard break: {:?}",
                &text[consumed..line.source_start],
            );
            consumed = line.source_end;
        }
        let rest = segment_utf8(&text.as_bytes()[consumed..], profile);
        prop_assert!(
            rest.clusters().iter().all(|cluster| cluster.kind == UnicodeClusterKind::HardBreak),
            "text after the last line is not a hard break: {:?}",
            &text[consumed..],
        );
    }

    #[test]
    fn a_line_exceeds_the_viewport_only_as_one_wide_grapheme(
        text in text(),
        columns in 1_usize..40,
        profile in profile(),
    ) {
        for line in wrap_text(&text, columns, profile).expect("bounded input") {
            prop_assert_eq!(line.fits(columns), line.width <= columns, "{:?}", line);
            if line.overflow {
                let source = &text[line.source_start..line.source_end];
                prop_assert!(line.width > columns, "{line:?}");
                // A space that does not fit hangs at the end of its row.
                let content = source.trim_end_matches(' ');
                prop_assert_eq!(content.graphemes(true).count(), 1, "{:?}", line);
            }
        }
    }

    #[test]
    fn an_occupied_first_column_never_lets_a_later_line_start_past_the_viewport(
        text in text(),
        columns in 1_usize..40,
        occupied in 0_usize..40,
    ) {
        let occupied = occupied.min(columns);
        let profile = default_unicode_profile();
        let lines = wrap_text_at(&text, columns, occupied, profile).expect("bounded input");
        for line in lines.iter().skip(1) {
            prop_assert!(line.width <= columns || line.overflow, "{line:?}");
        }
    }

    #[test]
    fn break_opportunities_follow_the_unicode_line_break_rules(
        text in text(),
        profile in profile(),
    ) {
        let segmented = segment_utf8(text.as_bytes(), profile);
        let clusters = segmented.clusters();
        let boundaries = classify_boundaries(clusters);
        prop_assert_eq!(boundaries.len(), clusters.len().saturating_sub(1));
        for (index, opportunity) in boundaries.iter().copied().enumerate() {
            let left = &clusters[index];
            let right = &clusters[index + 1];
            // LB4 and LB5: a hard break always ends the line, and only a hard break does.
            prop_assert_eq!(
                opportunity == LineBreakOpportunity::Mandatory,
                left.kind == UnicodeClusterKind::HardBreak,
                "{:?} | {:?}",
                left,
                right,
            );
            if left.kind == UnicodeClusterKind::HardBreak {
                continue;
            }
            let left_text = &text[left.source_start..left.source_end];
            let right_text = &text[right.source_start..right.source_end];
            let prohibited = |rule: &str| {
                prop_assert_eq!(
                    opportunity,
                    LineBreakOpportunity::Prohibited,
                    "{} must not break {:?} | {:?}",
                    rule,
                    left_text,
                    right_text,
                );
                Ok(())
            };
            // LB11: never break before or after a word joiner. A break after a zero width space
            // (LB8) wins over the rule, and so does the one after the spaces that follow it.
            if left_text.ends_with('\u{2060}')
                || right_text.starts_with('\u{2060}')
                    && !left_text.ends_with([' ', '\u{200b}'])
            {
                prohibited("LB11")?;
            }
            // LB12: never break after a no-break space.
            if left_text.ends_with('\u{a0}') {
                prohibited("LB12")?;
            }
            // LB13: never break before closing punctuation, `!`, `?` or an infix separator that
            // follows an ordinary letter.
            if left_text.chars().all(|character| character.is_ascii_alphanumeric())
                && matches!(right_text, ")" | "!" | "," | "." | "/")
            {
                prohibited("LB13")?;
            }
        }
    }

    #[test]
    fn a_hard_bound_prefix_is_the_longest_grapheme_prefix_that_fits(
        text in "[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]{0,40}",
        columns in 1_usize..30,
        profile in profile(),
    ) {
        let prefix = hard_bound(&text, columns, profile).expect("bounded input");
        prop_assert!(cells(profile, &prefix) <= columns, "{prefix:?}");
        if prefix == "\u{fffd}" && !text.starts_with(&prefix) {
            // A first grapheme wider than the viewport is shown as a placeholder.
            prop_assert!(cells(profile, text.graphemes(true).next().unwrap_or("")) > columns);
            return Ok(());
        }
        prop_assert!(text.starts_with(&prefix));
        if let Some(next) = text[prefix.len()..].graphemes(true).next() {
            // One more grapheme would not fit. When the first one is wider than the viewport the
            // prefix is empty.
            let longer = &text[..prefix.len() + next.len()];
            prop_assert!(cells(profile, longer) > columns, "{prefix:?} then {next:?}");
        }
    }

    #[test]
    fn truncated_text_fits_and_keeps_text_that_already_fits(
        text in "[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]{0,40}",
        columns in 1_usize..30,
        profile in profile(),
    ) {
        let truncated = truncate_text(&text, columns, profile).expect("bounded input");
        prop_assert!(cells(profile, &truncated) <= columns, "{truncated:?}");
        if cells(profile, &text) <= columns {
            prop_assert_eq!(truncated, text);
        }
    }

    #[test]
    fn marks_and_joiners_do_not_widen_a_cluster(
        base in prop_oneof![Just("a"), Just("\u{4e2d}"), Just("\u{1f600}"), Just("0")],
        marks in proptest::collection::vec(0x300_u32..0x370, 0..6),
        profile in profile(),
    ) {
        let mut cluster = String::from(base);
        cluster.extend(marks.iter().filter_map(|mark| char::from_u32(*mark)));
        prop_assert_eq!(cluster.graphemes(true).count(), 1);
        prop_assert_eq!(profile.cell_width(&cluster), profile.cell_width(base), "{:?}", cluster);
    }

    #[test]
    fn a_zero_width_joiner_sequence_of_emoji_is_two_cells(count in 1_usize..5) {
        let sequence = vec!["\u{1f468}"; count].join("\u{200d}");
        prop_assert_eq!(sequence.graphemes(true).count(), 1);
        prop_assert_eq!(default_unicode_profile().cell_width(&sequence), 2);
    }
}

#[test]
fn a_marker_as_wide_as_the_viewport_leaves_no_room_for_a_placeholder() {
    let profile = default_unicode_profile();
    assert_eq!(truncate_text("\u{6f22}\u{5b57}\u{6f22}\u{5b57}", 3, profile).as_deref(), Ok("..."));
}

#[test]
fn a_placeholder_wider_than_the_viewport_is_omitted() {
    // U+FFFD is ambiguous width: two cells under the CJK profile.
    assert_eq!(hard_bound("\u{a4}", 1, CJK_WIDE_UNICODE_PROFILE).as_deref(), Ok(""));
    assert_eq!(hard_bound("\u{ff01}", 1, default_unicode_profile()).as_deref(), Ok("\u{fffd}"));
}
