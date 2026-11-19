//! Classification of the break opportunities between Unicode clusters.

use crate::UnicodeCluster;

use super::{
    LineBreakOpportunity,
    break_data::line_break_class_for_code_point,
    break_rules::line_break_class,
    break_rules::{
        first_code_point, has_brahmic_start_after_first, is_after_initial_quote,
        is_before_nonstarter, is_between_double_hyphen, is_brahmic_boundary,
        is_brahmic_cluster_boundary, is_east_asian, is_emoji_modifier_boundary, is_final_quote,
        is_hangul, is_hangul_boundary, is_hebrew_hyphen_boundary, is_initial_quote,
        is_letter_or_number, is_mandatory_class, is_mark_category, is_marked_space,
        is_numeric_after_separator, is_numeric_boundary, is_numeric_separator,
        is_unresolved_quote_boundary, is_word, is_word_initial_hyphen,
    },
    break_types::{BreakClass, BreakContext, BreakInfo},
};

pub(super) fn classify_boundaries(clusters: &[UnicodeCluster]) -> Vec<LineBreakOpportunity> {
    let context = build_break_context(clusters);
    (0..clusters.len().saturating_sub(1))
        .map(|index| classify_boundary(clusters, index, &context))
        .collect()
}

/// The two clusters around one boundary and everything the rules read about them.
struct Boundary<'a> {
    left: &'a UnicodeCluster,
    right: &'a UnicodeCluster,
    left_index: usize,
    previous: BreakClass,
    next: BreakClass,
    previous_info: BreakInfo,
    next_info: BreakInfo,
    context: &'a BreakContext,
}

/// Rules apply in this order; the first one that decides the boundary wins.
fn classify_boundary(
    clusters: &[UnicodeCluster],
    left_index: usize,
    context: &BreakContext,
) -> LineBreakOpportunity {
    let (Some(left), Some(right)) = (clusters.get(left_index), clusters.get(left_index + 1)) else {
        return LineBreakOpportunity::Prohibited;
    };
    let previous_info = context.infos[left_index];
    let next_info = context.infos[left_index + 1];
    let boundary = Boundary {
        left,
        right,
        left_index,
        previous: previous_info.resolved,
        next: next_info.resolved,
        previous_info,
        next_info,
        context,
    };
    hard_break_rules(&boundary)
        .or_else(|| non_tailorable_rules(&boundary))
        .or_else(|| punctuation_rules(&boundary))
        .or_else(|| word_and_numeric_rules(&boundary))
        .or_else(|| script_rules(&boundary))
        .unwrap_or(LineBreakOpportunity::Allowed)
}

/// LB4-LB6: hard breaks are resolved before any other rule.
fn hard_break_rules(boundary: &Boundary<'_>) -> Option<LineBreakOpportunity> {
    let Boundary { left, right, previous, next, previous_info, next_info, .. } = *boundary;
    if previous == BreakClass::CR && next == BreakClass::LF {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if is_mandatory_class(previous) {
        return Some(LineBreakOpportunity::Mandatory);
    }
    if is_mandatory_class(next) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if is_marked_space(right) {
        return Some(LineBreakOpportunity::Prohibited);
    }

    // LB28a also applies when a Brahmic base and its virama/visual-form mark
    // are folded into one grapheme cluster by the renderer. Preserve the
    // no-break boundary using the code points inside the clusters.
    if is_brahmic_cluster_boundary(left, right, previous, next, previous_info, next_info) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    None
}

/// LB7-LB12a: explicit spaces, zero-width controls, combining marks, and
/// non-breaking characters are non-tailorable.
fn non_tailorable_rules(boundary: &Boundary<'_>) -> Option<LineBreakOpportunity> {
    let Boundary { left_index, previous, next, previous_info, next_info, context, .. } = *boundary;
    if matches!(next, BreakClass::SP | BreakClass::ZW) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::ZW || context.previous_non_space[left_index] == Some(BreakClass::ZW)
    {
        return Some(LineBreakOpportunity::Allowed);
    }
    if previous_info.original == BreakClass::Zwj {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if (matches!(next_info.original, BreakClass::CM | BreakClass::Zwj)
        || (next_info.original == BreakClass::SA && is_mark_category(next_info.code_point)))
        && !matches!(
            previous,
            BreakClass::BK
                | BreakClass::CR
                | BreakClass::LF
                | BreakClass::NL
                | BreakClass::SP
                | BreakClass::ZW
        )
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::WJ || next == BreakClass::WJ || previous == BreakClass::GL {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if next == BreakClass::GL
        && !matches!(previous, BreakClass::SP | BreakClass::BA | BreakClass::HY | BreakClass::HH)
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    None
}

/// LB13-LB18: punctuation and spaces. These rules deliberately precede
/// the ordinary space rule so that spaces cannot permit a break before a
/// closing mark, nonstarter, or fixed-width break-after character.
fn punctuation_rules(boundary: &Boundary<'_>) -> Option<LineBreakOpportunity> {
    let Boundary { left_index, previous, next, next_info, context, .. } = *boundary;
    if matches!(next, BreakClass::CL | BreakClass::CP | BreakClass::EX | BreakClass::SY) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if context.previous_non_space[left_index] == Some(BreakClass::OP) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if is_initial_quote(next_info, context, left_index, previous) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if is_final_quote(next_info, context, left_index) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if next == BreakClass::IS {
        return Some(
            if previous == BreakClass::SP
                && context
                    .infos
                    .get(left_index + 2)
                    .is_some_and(|info| info.resolved == BreakClass::NU)
            {
                LineBreakOpportunity::Allowed
            } else {
                LineBreakOpportunity::Prohibited
            },
        );
    }
    if is_before_nonstarter(context, left_index, next)
        || is_between_double_hyphen(context, left_index, next)
        || is_after_initial_quote(context, left_index)
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::SP {
        return Some(LineBreakOpportunity::Allowed);
    }
    if is_unresolved_quote_boundary(context, left_index, previous, next) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::CB || next == BreakClass::CB {
        return Some(LineBreakOpportunity::Allowed);
    }
    None
}

/// LB20a-LB25 punctuation, letters and numeric expressions, then LB26-LB29: Korean syllable
/// blocks, alphabetic words, Brahmic syllables, and infix punctuation.
fn word_and_numeric_rules(boundary: &Boundary<'_>) -> Option<LineBreakOpportunity> {
    let Boundary { left, left_index, previous, next, context, .. } = *boundary;
    if is_word_initial_hyphen(context, left_index, previous, next)
        || matches!(next, BreakClass::BA | BreakClass::HH | BreakClass::HY | BreakClass::NS)
        || previous == BreakClass::BB
        || is_hebrew_hyphen_boundary(context, left_index, previous, next)
        || (previous == BreakClass::SY && next == BreakClass::HL)
        || next == BreakClass::IN
        || is_numeric_boundary(context, left_index, previous, next)
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if is_hangul_boundary(previous, next)
        || (is_hangul(previous) && next == BreakClass::PO)
        || (previous == BreakClass::PR && is_hangul(next))
        || (is_word(previous) && is_word(next))
        || (is_brahmic_boundary(context, left_index, previous, next)
            && !(previous == BreakClass::AP && has_brahmic_start_after_first(left)))
        || (previous == BreakClass::IS && is_word(next))
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    None
}

/// LB30: retain the UAX `East_Asian_Width` distinction instead of using a
/// script-range approximation for fullwidth opening and closing marks.
fn script_rules(boundary: &Boundary<'_>) -> Option<LineBreakOpportunity> {
    let Boundary { left, right, left_index, previous, next, previous_info, context, .. } =
        *boundary;
    if is_letter_or_number(previous)
        && next == BreakClass::OP
        && !is_east_asian(context.infos[left_index + 1].code_point)
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::CP
        && is_letter_or_number(next)
        && !is_east_asian(previous_info.code_point)
    {
        return Some(LineBreakOpportunity::Prohibited);
    }
    if previous == BreakClass::RI && next == BreakClass::RI {
        return Some(if context.regional_indicator_run[left_index].is_multiple_of(2) {
            LineBreakOpportunity::Allowed
        } else {
            LineBreakOpportunity::Prohibited
        });
    }
    if is_emoji_modifier_boundary(left, right, previous, next) {
        return Some(LineBreakOpportunity::Prohibited);
    }
    None
}

fn build_break_context(clusters: &[UnicodeCluster]) -> BreakContext {
    let mut infos = Vec::with_capacity(clusters.len());
    let mut previous_original = None;
    for cluster in clusters {
        let original = line_break_class(cluster);
        let code_point = first_code_point(Some(cluster));
        let resolved = resolve_class(
            original,
            code_point,
            previous_original,
            infos.last().map(|info: &BreakInfo| info.resolved),
        );
        infos.push(BreakInfo { original, resolved, code_point });
        previous_original = Some(original);
    }

    let mut previous_non_space = Vec::with_capacity(clusters.len());
    let mut numeric_before = Vec::with_capacity(clusters.len());
    let mut numeric_after = vec![false; clusters.len()];
    let mut regional_indicator_run = Vec::with_capacity(clusters.len());

    let mut nearest_non_space = None;
    let mut nearest_numeric_before = None;
    let mut regional_count = 0;
    for (index, cluster) in clusters.iter().enumerate() {
        let value = infos[index].resolved;
        numeric_before.push(nearest_numeric_before == Some(BreakClass::NU));
        if !is_numeric_separator(value) {
            nearest_numeric_before = Some(value);
        }

        if infos[index].original == BreakClass::RI {
            regional_count += cluster
                .text
                .chars()
                .filter(|character| {
                    line_break_class_for_code_point(u32::from(*character)) == BreakClass::RI
                })
                .count();
        } else {
            regional_count = 0;
        }
        regional_indicator_run.push(regional_count);
        if value != BreakClass::SP {
            nearest_non_space = Some(value);
        }
        previous_non_space.push(nearest_non_space);
    }

    let mut nearest_numeric_after = None;
    for index in (0..clusters.len()).rev() {
        numeric_after[index] = nearest_numeric_after == Some(BreakClass::NU);
        let value = infos[index].resolved;
        if !is_numeric_after_separator(value) {
            nearest_numeric_after = Some(value);
        }
    }

    BreakContext {
        infos,
        previous_non_space,
        numeric_before,
        numeric_after,
        regional_indicator_run,
    }
}

fn resolve_class(
    original: BreakClass,
    code_point: u32,
    previous_original: Option<BreakClass>,
    previous_resolved: Option<BreakClass>,
) -> BreakClass {
    match original {
        BreakClass::CJ => BreakClass::NS,
        BreakClass::SA => {
            if is_mark_category(code_point)
                && previous_original.is_some_and(|value| {
                    !matches!(
                        value,
                        BreakClass::BK
                            | BreakClass::CR
                            | BreakClass::LF
                            | BreakClass::NL
                            | BreakClass::SP
                            | BreakClass::ZW
                    )
                })
            {
                previous_resolved.unwrap_or(BreakClass::AL)
            } else {
                BreakClass::AL
            }
        }
        BreakClass::CM | BreakClass::Zwj => {
            if previous_original.is_some_and(|value| {
                !matches!(
                    value,
                    BreakClass::BK
                        | BreakClass::CR
                        | BreakClass::LF
                        | BreakClass::NL
                        | BreakClass::SP
                        | BreakClass::ZW
                )
            }) {
                previous_resolved.unwrap_or(BreakClass::AL)
            } else {
                BreakClass::AL
            }
        }
        value => value,
    }
}
