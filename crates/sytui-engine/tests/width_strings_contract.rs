//! The engine and the JavaScript width function agree on one list of strings.

use sytui_engine::{default_unicode_profile, segment_utf8};

#[test]
fn every_listed_string_has_the_width_javascript_gives_it() {
    let rows = include_str!("../../../packages/sytui/test/core/width-strings.tsv");
    for row in rows.lines() {
        let (text, width) = row.split_once('\t').unwrap_or((row, ""));
        let drawn: usize = segment_utf8(text.as_bytes(), default_unicode_profile())
            .clusters()
            .iter()
            .map(|cluster| cluster.width)
            .sum();
        assert_eq!(drawn.to_string(), width, "{text:?}");
    }
}
