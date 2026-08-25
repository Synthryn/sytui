use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

#[test]
fn segmentation_keeps_combining_and_zwj_sequences_intact() {
    let clusters: Vec<&str> = "e\u{301}👩‍💻".graphemes(true).collect();

    assert_eq!(clusters, ["e\u{301}", "👩‍💻"]);
}

#[test]
fn width_matches_terminal_cell_expectations() {
    assert_eq!("e\u{301}".width(), 1);
    assert_eq!("👩‍💻".width(), 2);
    assert_eq!("界".width(), 2);
    assert_eq!("\u{301}".width(), 0);
    assert_eq!("·".width_cjk(), 2);
}

#[test]
fn segmentation_and_width_are_repeatable() {
    let text = "A e\u{301} 👩‍💻 界";
    let first = text.graphemes(true).map(str::to_owned).collect::<Vec<_>>();
    let second = text.graphemes(true).map(str::to_owned).collect::<Vec<_>>();

    assert_eq!(first, second);
    assert_eq!(text.width(), 9);
}
