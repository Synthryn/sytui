//! Word breaks for scripts written without spaces (Thai, Lao, Khmer, Myanmar). UAX #14 leaves
//! them to a dictionary.

use icu_segmenter::{LineSegmenter, options::LineBreakOptions};

use crate::UnicodeCluster;

use super::{
    LineBreakOpportunity,
    break_rules::is_mark_category,
    break_types::{BreakClass, BreakInfo},
};

/// Allow a break wherever the dictionary ends a word inside a run of complex-context letters.
/// A boundary is only ever added between two clusters.
pub(super) fn allow_word_breaks(
    clusters: &[UnicodeCluster],
    infos: &[BreakInfo],
    boundaries: &mut [LineBreakOpportunity],
) {
    let mut start = 0;
    while start < infos.len() {
        let length =
            infos[start..].iter().take_while(|info| info.original == BreakClass::SA).count();
        if length > 1 {
            let run = &clusters[start..start + length];
            let text: String = run.iter().map(|cluster| cluster.text.as_str()).collect();
            let mut words = LineSegmenter::new_dictionary(LineBreakOptions::default())
                .segment_str(&text)
                .skip_while(|offset| *offset == 0)
                .peekable();
            let mut end = 0;
            for (index, cluster) in run.iter().enumerate().take(length - 1) {
                end += cluster.text.len();
                while words.next_if(|offset| *offset < end).is_some() {}
                // A word neither starts at a combining mark nor ends with a mark that has no letter.
                let marks = |at: usize| is_mark_category(infos[start + at].code_point);
                if words.peek() == Some(&end) && !marks(index) && !marks(index + 1) {
                    boundaries[start + index] = LineBreakOpportunity::Allowed;
                }
            }
        }
        start += length.max(1);
    }
}

#[cfg(test)]
mod tests {
    use crate::{break_segments, default_unicode_profile, wrap_text};

    fn pieces(text: &str) -> Vec<&str> {
        break_segments(text, default_unicode_profile(), false)
    }

    #[test]
    fn scripts_without_spaces_break_between_words() {
        // Thai "the Thai language", Lao "Lao language", Khmer "Khmer language", Burmese.
        assert_eq!(pieces("ภาษาไทย"), ["ภาษา", "ไทย"]);
        for text in ["ພາສາລາວ", "ខ្ញុំស្រលាញ់អ្នក", "ခွေးနှင့်ကြောင်"]
        {
            let found = pieces(text);
            assert!(found.len() > 1, "{text}: {found:?}");
            assert_eq!(found.concat(), text);
        }
        let rows = wrap_text("ภาษาไทย", 5, default_unicode_profile()).expect("wrap");
        let rows: Vec<&str> = rows.iter().map(|row| row.text.as_str()).collect();
        assert_eq!(rows, ["ภาษา", "ไทย"]);
    }

    #[test]
    fn keep_all_and_other_scripts_are_untouched() {
        let profile = default_unicode_profile();
        assert_eq!(break_segments("ภาษาไทย", profile, true), ["ภาษาไทย"]);
        assert_eq!(pieces("alphabet"), ["alphabet"]);
    }
}
