//! Line break class lookup and the Unicode rules that decide each boundary.

use unicode_width::UnicodeWidthChar;

use crate::{UnicodeCluster, UnicodeClusterKind};

use super::{
    break_data::{
        EAST_ASIAN_BREAK_RANGES, MARK_CATEGORY_RANGES, QUOTE_PF_RANGES, QUOTE_PI_RANGES,
        line_break_class_for_code_point,
    },
    break_types::{BreakClass, BreakContext, BreakInfo},
};

pub(super) fn line_break_class(cluster: &UnicodeCluster) -> BreakClass {
    let first = first_code_point(Some(cluster));
    let has_following_mark = cluster.text.chars().skip(1).any(|character| {
        matches!(
            line_break_class_for_code_point(u32::from(character)),
            BreakClass::CM | BreakClass::Zwj
        )
    });
    if has_following_mark && matches!(first, 0x20 | 0x200d) {
        // LB9/LB10 move marks following SPACE or ZWJ onto the cluster's
        // effective class so a grapheme-safe boundary remains non-breaking.
        return BreakClass::CM;
    }
    match cluster.kind {
        UnicodeClusterKind::HardBreak => BreakClass::BK,
        UnicodeClusterKind::Tab => BreakClass::BA,
        _ => line_break_class_for_code_point(first),
    }
}

pub(super) fn is_marked_space(cluster: &UnicodeCluster) -> bool {
    first_code_point(Some(cluster)) == 0x20
        && cluster.text.chars().skip(1).any(|character| {
            matches!(
                line_break_class_for_code_point(u32::from(character)),
                BreakClass::CM | BreakClass::Zwj
            )
        })
}

pub(super) fn is_zero_width_structural(cluster: &UnicodeCluster) -> bool {
    matches!(line_break_class(cluster), BreakClass::WJ | BreakClass::ZW | BreakClass::Zwj)
        && cluster.text.chars().all(|character| character.width().unwrap_or(0) == 0)
}

pub(super) fn is_mandatory_class(value: BreakClass) -> bool {
    matches!(value, BreakClass::BK | BreakClass::CR | BreakClass::LF | BreakClass::NL)
}

pub(super) fn is_before_nonstarter(
    context: &BreakContext,
    left_index: usize,
    next: BreakClass,
) -> bool {
    next == BreakClass::NS
        && matches!(context.previous_non_space[left_index], Some(BreakClass::CL | BreakClass::CP))
}

pub(super) fn is_between_double_hyphen(
    context: &BreakContext,
    left_index: usize,
    next: BreakClass,
) -> bool {
    next == BreakClass::B2 && context.previous_non_space[left_index] == Some(BreakClass::B2)
}

pub(super) fn is_word_initial_hyphen(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    if !matches!(previous, BreakClass::HY | BreakClass::HH) || !is_word(next) {
        return false;
    }
    let before = left_index
        .checked_sub(1)
        .and_then(|index| context.infos.get(index))
        .map(|info| info.resolved);
    before.is_none_or(|value| {
        matches!(
            value,
            BreakClass::BK
                | BreakClass::CR
                | BreakClass::LF
                | BreakClass::NL
                | BreakClass::SP
                | BreakClass::ZW
                | BreakClass::CB
                | BreakClass::GL
        )
    })
}

pub(super) fn is_hebrew_hyphen_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    matches!(previous, BreakClass::HY | BreakClass::HH)
        && next != BreakClass::HL
        && left_index > 0
        && context.infos[left_index - 1].resolved == BreakClass::HL
}

pub(super) fn is_numeric_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    if (is_word(previous) && next == BreakClass::NU)
        || (previous == BreakClass::NU && is_word(next))
        || (previous == BreakClass::PR && is_ideographic(next))
        || (is_ideographic(previous) && next == BreakClass::PO)
        || ((previous == BreakClass::PR || previous == BreakClass::PO) && is_word(next))
        || (is_word(previous) && matches!(next, BreakClass::PR | BreakClass::PO))
    {
        return true;
    }
    if matches!(next, BreakClass::PO | BreakClass::PR) {
        if previous == BreakClass::NU {
            return true;
        }
        if matches!(previous, BreakClass::CL | BreakClass::CP) && context.numeric_before[left_index]
        {
            return true;
        }
        if matches!(previous, BreakClass::IS | BreakClass::SY) && context.numeric_before[left_index]
        {
            return true;
        }
    }
    if next == BreakClass::NU {
        if matches!(previous, BreakClass::HY | BreakClass::IS)
            || (previous == BreakClass::SY && context.numeric_before[left_index])
        {
            return true;
        }
        if matches!(previous, BreakClass::PR | BreakClass::PO) && context.numeric_after[left_index]
        {
            return true;
        }
        if matches!(previous, BreakClass::OP | BreakClass::PR | BreakClass::PO)
            && context.numeric_after[left_index]
        {
            return true;
        }
        if previous == BreakClass::NU {
            return true;
        }
    }
    matches!(previous, BreakClass::PR | BreakClass::PO)
        && next == BreakClass::OP
        && context.numeric_after[left_index]
}

pub(super) fn is_numeric_separator(value: BreakClass) -> bool {
    matches!(value, BreakClass::SY | BreakClass::IS)
}

pub(super) fn is_numeric_after_separator(value: BreakClass) -> bool {
    matches!(value, BreakClass::OP | BreakClass::IS | BreakClass::SY)
}

pub(super) fn is_hangul_boundary(previous: BreakClass, next: BreakClass) -> bool {
    match previous {
        BreakClass::JL => {
            matches!(next, BreakClass::JL | BreakClass::JV | BreakClass::H2 | BreakClass::H3)
        }
        BreakClass::JV | BreakClass::H2 => matches!(next, BreakClass::JV | BreakClass::JT),
        BreakClass::JT | BreakClass::H3 => next == BreakClass::JT,
        _ => false,
    }
}

pub(super) fn is_hangul(value: BreakClass) -> bool {
    matches!(
        value,
        BreakClass::JL | BreakClass::JV | BreakClass::JT | BreakClass::H2 | BreakClass::H3
    )
}

pub(super) fn is_brahmic_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    let previous_is_dotted_circle = context.infos[left_index].code_point == 0x25cc;
    let next_is_dotted_circle = context.infos[left_index + 1].code_point == 0x25cc;
    let previous_start =
        matches!(previous, BreakClass::AK | BreakClass::AS) || previous_is_dotted_circle;
    let next_start = matches!(next, BreakClass::AK | BreakClass::AS) || next_is_dotted_circle;
    if previous == BreakClass::AP && next_start {
        return true;
    }
    if previous_start && matches!(next, BreakClass::VF | BreakClass::VI) {
        return true;
    }
    if previous == BreakClass::VI && next_start {
        let before = left_index.checked_sub(1).and_then(|index| context.infos.get(index));
        if before.is_some_and(|info| {
            matches!(info.resolved, BreakClass::AK | BreakClass::AS) || info.code_point == 0x25cc
        }) {
            return true;
        }
    }
    if previous_start && next_start {
        let after = context.infos.get(left_index + 2);
        if after.is_some_and(|info| info.resolved == BreakClass::VF) {
            return true;
        }
    }
    false
}

pub(super) fn has_brahmic_start_after_first(cluster: &UnicodeCluster) -> bool {
    cluster.text.chars().skip(1).any(|character| {
        matches!(
            line_break_class_for_code_point(u32::from(character)),
            BreakClass::AK | BreakClass::AS
        )
    })
}

fn has_brahmic_mark_after_first(cluster: &UnicodeCluster, class: BreakClass) -> bool {
    let mut found = false;
    for character in cluster.text.chars().skip(1) {
        let code_point = u32::from(character);
        let value = line_break_class_for_code_point(code_point);
        if value == class {
            found = true;
        } else if found
            && (matches!(value, BreakClass::AK | BreakClass::AS) || code_point == 0x25cc)
        {
            return false;
        }
    }
    found
}

pub(super) fn is_brahmic_cluster_boundary(
    left: &UnicodeCluster,
    right: &UnicodeCluster,
    previous: BreakClass,
    next: BreakClass,
    previous_info: BreakInfo,
    next_info: BreakInfo,
) -> bool {
    let previous_start =
        matches!(previous, BreakClass::AK | BreakClass::AS) || previous_info.code_point == 0x25cc;
    let next_start =
        matches!(next, BreakClass::AK | BreakClass::AS) || next_info.code_point == 0x25cc;
    previous_start
        && next_start
        && (has_brahmic_mark_after_first(left, BreakClass::VI)
            || has_brahmic_mark_after_first(right, BreakClass::VF))
}

pub(super) fn is_letter_or_number(value: BreakClass) -> bool {
    is_word(value) || value == BreakClass::NU
}

pub(super) fn is_word(value: BreakClass) -> bool {
    matches!(value, BreakClass::AL | BreakClass::HL)
}

pub(super) fn is_ideographic(value: BreakClass) -> bool {
    matches!(value, BreakClass::ID | BreakClass::EB | BreakClass::EM)
}

pub(super) fn is_initial_quote(
    right: BreakInfo,
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
) -> bool {
    if right.original != BreakClass::QU || !is_pi(right.code_point) {
        return false;
    }
    if matches!(
        previous,
        BreakClass::BK
            | BreakClass::CR
            | BreakClass::LF
            | BreakClass::NL
            | BreakClass::OP
            | BreakClass::QU
            | BreakClass::GL
    ) {
        return true;
    }
    if matches!(previous, BreakClass::SP | BreakClass::ZW) {
        return false;
    }
    let left_east_asian = is_east_asian(context.infos[left_index].code_point);
    let following_east_asian =
        context.infos.get(left_index + 2).is_some_and(|info| is_east_asian(info.code_point));
    !left_east_asian || !following_east_asian
}

pub(super) fn is_after_initial_quote(context: &BreakContext, left_index: usize) -> bool {
    let mut quote_index = left_index;
    while quote_index > 0 && context.infos[quote_index].resolved == BreakClass::SP {
        quote_index -= 1;
    }
    let quote = context.infos[quote_index];
    if quote.original != BreakClass::QU || !is_pi(quote.code_point) || quote_index >= left_index {
        return false;
    }
    quote_index == 0
        || context.infos.get(quote_index - 1).is_some_and(|info| {
            matches!(
                info.resolved,
                BreakClass::BK
                    | BreakClass::CR
                    | BreakClass::LF
                    | BreakClass::NL
                    | BreakClass::OP
                    | BreakClass::QU
                    | BreakClass::GL
                    | BreakClass::SP
                    | BreakClass::ZW
            )
        })
}

pub(super) fn is_final_quote(right: BreakInfo, context: &BreakContext, left_index: usize) -> bool {
    if right.original != BreakClass::QU || !is_pf(right.code_point) {
        return false;
    }
    context.infos.get(left_index + 2).is_none_or(|info| {
        matches!(
            info.resolved,
            BreakClass::SP
                | BreakClass::GL
                | BreakClass::WJ
                | BreakClass::CL
                | BreakClass::QU
                | BreakClass::CP
                | BreakClass::EX
                | BreakClass::IS
                | BreakClass::SY
                | BreakClass::BK
                | BreakClass::CR
                | BreakClass::LF
                | BreakClass::NL
                | BreakClass::ZW
        )
    })
}

pub(super) fn is_unresolved_quote_boundary(
    context: &BreakContext,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    let left = context.infos[left_index];
    let right = context.infos[left_index + 1];
    if next == BreakClass::QU
        && !is_pi(right.code_point)
        && previous != BreakClass::SP
        && previous != BreakClass::ZW
    {
        return true;
    }
    if previous == BreakClass::QU && !is_pf(left.code_point) {
        return true;
    }
    if next == BreakClass::QU
        && !is_pi(right.code_point)
        && !is_pf(right.code_point)
        && (!is_east_asian(left.code_point)
            || context.infos.get(left_index + 2).is_none_or(|info| !is_east_asian(info.code_point)))
    {
        return true;
    }
    previous == BreakClass::QU
        && (left_index == 0 || !is_east_asian(context.infos[left_index - 1].code_point))
}

pub(super) fn is_emoji_modifier_boundary(
    _left: &UnicodeCluster,
    _right: &UnicodeCluster,
    previous: BreakClass,
    next: BreakClass,
) -> bool {
    previous == BreakClass::EB && next == BreakClass::EM
}

pub(super) fn first_code_point(cluster: Option<&UnicodeCluster>) -> u32 {
    let Some(cluster) = cluster else {
        return 0xfffd;
    };
    if cluster.kind == UnicodeClusterKind::Control {
        if let Some(value) = cluster.text.strip_prefix("\\x") {
            return u32::from_str_radix(value, 16).unwrap_or(0xfffd);
        }
        if let Some(value) =
            cluster.text.strip_prefix("\\u{").and_then(|value| value.strip_suffix('}'))
        {
            return u32::from_str_radix(value, 16).unwrap_or(0xfffd);
        }
    }
    cluster.text.chars().next().map_or(0xfffd, u32::from)
}

pub(super) fn is_mark_category(code_point: u32) -> bool {
    MARK_CATEGORY_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}

pub(super) fn is_east_asian(code_point: u32) -> bool {
    EAST_ASIAN_BREAK_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
        || matches!(
            code_point,
            0x1100..=0x115f
                | 0x2329..=0x232a
                | 0x2e80..=0xa4cf
                | 0xac00..=0xd7a3
                | 0xf900..=0xfaff
                | 0xfe10..=0xfe19
                | 0xfe30..=0xfe6f
                | 0xff00..=0xff60
                | 0xffe0..=0xffe6
                | 0x20000..=0x3fffd
        )
}

fn is_pi(code_point: u32) -> bool {
    QUOTE_PI_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}

fn is_pf(code_point: u32) -> bool {
    QUOTE_PF_RANGES.iter().any(|&(start, end)| (start..=end).contains(&code_point))
}
