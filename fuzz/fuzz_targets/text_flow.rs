//! Wrapping, `truncate` and `line-clamp` of painted text.
//!
//! Byte 0 picks the flow policy, byte 1 the column count; the rest is the text.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_layout::{
    LayoutOverflowWrap, LayoutTextPolicy, LayoutWhiteSpace, LayoutWordBreak, paint_text,
};

fuzz_target!(|data: &[u8]| {
    let [flags, columns, rest @ ..] = data else { return };
    let Ok(text) = std::str::from_utf8(rest) else { return };
    let policy = LayoutTextPolicy {
        truncate: flags & 1 != 0,
        line_clamp: (flags & 2 != 0).then(|| u32::from(flags >> 6) + 1),
        white_space: match (flags >> 2) & 3 {
            0 => LayoutWhiteSpace::Unauthored,
            1 => LayoutWhiteSpace::Normal,
            2 => LayoutWhiteSpace::PreLine,
            _ => LayoutWhiteSpace::Pre,
        },
        overflow_wrap: if flags & 16 != 0 {
            LayoutOverflowWrap::BreakWord
        } else {
            LayoutOverflowWrap::Unauthored
        },
        word_break: if flags & 32 != 0 {
            LayoutWordBreak::BreakAll
        } else {
            LayoutWordBreak::Normal
        },
        ..LayoutTextPolicy::default()
    };
    let painted = paint_text(text, &policy, usize::from(*columns), flags & 4 != 0, None);
    if let Some(rows) = policy.line_clamp {
        assert!(painted.split('\n').count() <= usize::try_from(rows).unwrap_or(usize::MAX));
    }
});
