//! Consecutive proportional text runs of a row, laid out as one line.
//!
//! Each run rounded up to whole cells on its own leaves a gap after every word or span. A run of
//! several is instead sized by cumulative rounding, so its box ends where the line so far
//! rounds to, and its glyphs are drawn at the exact shaped offset (`LayoutInline`). Only the
//! line's end rounds up to a cell; a run that is not shaped text breaks the line there.
//! A word that is a row of several boxes (text after a chip) contributes its runs to its row's line.

use std::rc::Rc;

use super::{
    EngineState, LayoutAxis, LayoutDisplay, LayoutInline, LayoutLength, LayoutMapper, LayoutNode,
    LayoutOverflow, LayoutPosition, LayoutSize, LayoutTextPolicy, MEASURE_HEIGHT, MEASURE_WIDTH,
    NodeId, PropertyValue, measurement_token,
};
use crate::{LayoutAutoMargin, LayoutInsets, LayoutJustify, LayoutMargin};
use sytui_engine_core::SaturatingFrom;

/// Fractions of a cell [`LayoutInline`] counts in.
const FRACTION: f32 = 64.0;

/// One run of text that may join a line.
struct Run {
    leaf: u64,
    advance: f32,
    height: u32,
}

/// A box that is exactly as wide as its content and nothing else: only then does the width
/// cumulative rounding gives its text decide the box.
fn is_plain(node: &LayoutNode) -> bool {
    !node.overlay
        && !node.cell_fallback
        && !matches!(node.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
        && node.display != LayoutDisplay::None
        && node.flex_grow == 0
        && node.has_auto_width()
        && node.flex_basis == LayoutLength::Auto
        // `min-width: 0` only lets the box shrink below its text.
        && node.min_width.unwrap_or(0) == 0
        && node.percent_bounds.min_width.is_none()
        && node.max_width.is_none()
        && node.aspect_ratio.is_none()
        && node.margin == LayoutMargin::default()
        && node.margin_auto == LayoutAutoMargin::default()
        && node.padding == LayoutInsets::default()
        && node.border == LayoutInsets::default()
        && node.overflow == LayoutOverflow::Visible
        && node.overflow_x.is_none()
        && node.overflow_y.is_none()
}

/// Whether the node lays its children out in one row, from the start, with no gap between.
fn is_row(node: &LayoutNode) -> bool {
    node.display == LayoutDisplay::Flex
        && node.direction == LayoutAxis::Row
        && !node.reverse
        && !node.wrap_reverse
        && matches!(node.justify, LayoutJustify::Start | LayoutJustify::Stretch)
        && node.gap == 0
        && node.column_gap == 0
        && node.children.iter().all(|child| child.order == 0)
}

fn fraction(cells: f32) -> u32 {
    u32::saturating_from(f64::from(cells * FRACTION).round())
}

/// The text at the end of a chain of boxes that each hold nothing but the next: `item` itself when
/// it is the text. A row's item is such a chain, as a date segment's box holds its text's box.
fn leaf_of(item: &LayoutNode) -> &LayoutNode {
    match item.children.as_slice() {
        [only] => leaf_of(only),
        _ => item,
    }
}

/// A plain row of several boxes, as a word that holds a chip and the text after it is: its
/// children join the line of the row it is in, so the text after a chip is not a lone run.
fn is_word(node: &LayoutNode) -> bool {
    node.children.len() > 1 && node.text.is_none() && is_plain(node) && is_row(node)
}

fn leaf_slot(item: &mut Rc<LayoutNode>) -> &mut Option<LayoutInline> {
    let node = Rc::make_mut(item);
    if node.children.len() == 1 {
        return leaf_slot(&mut node.children[0]);
    }
    &mut node.inline
}

/// Give each run of `item`, in the order [`LayoutMapper::collect_runs`] listed them, its slot.
fn set_slots(item: &mut Rc<LayoutNode>, slots: &mut impl Iterator<Item = Option<LayoutInline>>) {
    if is_word(item) {
        for child in &mut Rc::make_mut(item).children {
            set_slots(child, slots);
        }
        return;
    }
    let slot = slots.next().flatten();
    if leaf_of(item).inline != slot {
        *leaf_slot(item) = slot;
    }
}

impl LayoutMapper {
    /// Size the runs of `node`'s row that make one line; a run outside such a line carries no
    /// join data.
    pub(super) fn join_inline_runs(
        &self,
        state: &EngineState,
        measurements: &std::collections::BTreeMap<NodeId, LayoutSize>,
        node: &mut LayoutNode,
    ) {
        if self.display_fonts.is_none() {
            return;
        }
        let joins = node.children.len() > 1 && is_row(node);
        if !joins {
            // Not a line of its own: whatever a line it was in left behind goes.
            for item in &mut node.children {
                if leaf_of(item).inline.is_some() {
                    *leaf_slot(item) = None;
                }
            }
            return;
        }
        let mut runs: Vec<Option<Run>> = Vec::new();
        for child in &node.children {
            self.collect_runs(state, measurements, child, &mut runs);
        }
        let mut slots: Vec<Option<LayoutInline>> = vec![None; runs.len()];
        let mut start = 0;
        while start < runs.len() {
            let Some(first) = &runs[start] else {
                start += 1;
                continue;
            };
            let end = (start + 1..runs.len())
                .find(|&index| runs[index].as_ref().is_none_or(|run| run.height != first.height))
                .unwrap_or(runs.len());
            if end - start > 1 {
                join(&runs[start..end], &mut slots[start..end]);
            }
            start = end;
        }
        let mut slots = slots.into_iter();
        for item in &mut node.children {
            set_slots(item, &mut slots);
        }
    }

    /// The runs `item` holds, in order: one entry per run, or per box that breaks the line.
    fn collect_runs(
        &self,
        state: &EngineState,
        measurements: &std::collections::BTreeMap<NodeId, LayoutSize>,
        item: &LayoutNode,
        out: &mut Vec<Option<Run>>,
    ) {
        if is_word(item) {
            for child in &item.children {
                self.collect_runs(state, measurements, child, out);
            }
        } else {
            out.push(self.run_of(state, measurements, item));
        }
    }

    fn run_of(
        &self,
        state: &EngineState,
        measurements: &std::collections::BTreeMap<NodeId, LayoutSize>,
        item: &LayoutNode,
    ) -> Option<Run> {
        if !is_plain(item) {
            return None;
        }
        // A spinbutton is highlighted and holds the caret on its own box, which stays on whole
        // cells, so its text starts there too.
        let role =
            NodeId::new(item.id).ok().and_then(|id| state.nodes.get(&id)?.properties.get("role"));
        if matches!(role, Some(PropertyValue::Text(role)) if role.as_str() == "spinbutton") {
            return None;
        }
        match item.children.as_slice() {
            [] => self.text_run(state, measurements, item),
            [only] if item.text.is_none() => self.run_of(state, measurements, only),
            _ => None,
        }
    }

    /// `leaf` as a run when it is proportional text that always shows as one line.
    fn text_run(
        &self,
        state: &EngineState,
        measurements: &std::collections::BTreeMap<NodeId, LayoutSize>,
        leaf: &LayoutNode,
    ) -> Option<Run> {
        let id = NodeId::new(leaf.id).ok()?;
        let retained = state.nodes.get(&id)?;
        let aligned = ["text-align", "textAlign"].iter().all(|key| {
            retained.styles.get(*key).is_none_or(
                |value| matches!(value, PropertyValue::Text(align) if align.as_str() == "start"),
            )
        });
        if !aligned
            || crate::frame_pipeline::has_source_text(retained)
            || retained.properties.contains_key("value")
            || measurements.contains_key(&id)
            || measurement_token(&retained.properties, &MEASURE_WIDTH).is_some()
            || measurement_token(&retained.properties, &MEASURE_HEIGHT).is_some()
        {
            return None;
        }
        let text = Self::node_text(retained).filter(|text| !text.is_empty())?;
        let measure = self.text_measure(retained)?;
        let policy = LayoutTextPolicy {
            keep_edge_spaces: true,
            ..leaf.text.as_ref().map_or_else(LayoutTextPolicy::default, |text| text.policy)
        };
        let advance = crate::single_line_advance(text, &policy, &measure)?;
        let height = match &leaf.text {
            Some(text) => text.size.max(1),
            None => leaf.intrinsic?.height,
        };
        Some(Run { leaf: leaf.id, advance, height })
    }
}

/// Size `runs` as one line: each box ends where the line so far rounds to (at least a cell wide),
/// and the last where it rounds up, so the line starts and ends on cells.
fn join(runs: &[Option<Run>], slots: &mut [Option<LayoutInline>]) {
    let Some(group) = runs.first().and_then(|run| run.as_ref()).map(|run| run.leaf) else {
        return;
    };
    let (mut before, mut cells) = (0.0_f32, 0_u32);
    for (index, (run, slot)) in runs.iter().zip(slots).enumerate() {
        let Some(run) = run else { return };
        let end = before + run.advance;
        let edge = if index + 1 == runs.len() {
            f64::from(end - 1e-3).ceil()
        } else {
            f64::from(end).round()
        };
        let next = u32::saturating_from(edge).max(cells + 1);
        *slot = Some(LayoutInline {
            group,
            before: fraction(before),
            advance: fraction(run.advance),
            columns: next - cells,
            height: run.height,
        });
        (before, cells) = (end, next);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(advances: &[f32]) -> Vec<LayoutInline> {
        let runs: Vec<Option<Run>> = advances
            .iter()
            .zip(1..)
            .map(|(advance, leaf)| Some(Run { leaf, advance: *advance, height: 1 }))
            .collect();
        let mut slots = vec![None; runs.len()];
        join(&runs, &mut slots);
        slots.into_iter().map(|slot| slot.expect("every run joins")).collect()
    }

    #[test]
    fn boxes_end_where_the_line_so_far_rounds_to_and_the_last_rounds_up() {
        // 2.3, 2.7 and 6.6 cells in: the boxes end at 2, 3 and 7.
        let line = joined(&[2.3, 0.4, 3.9]);
        assert_eq!(line.iter().map(|run| run.columns).collect::<Vec<_>>(), [2, 1, 4]);
        assert_eq!(line.iter().map(|run| run.before).collect::<Vec<_>>(), [0, 147, 173]);
        assert!(line.iter().all(|run| run.group == 1), "the first run names the line");
    }

    #[test]
    fn a_line_is_never_wider_than_its_text_rounded_up_once() {
        // Rounding each of these up alone takes twenty-two cells; the line takes eighteen.
        let advances = [1.6_f32; 11];
        let line = joined(&advances);
        let cells: u32 = line.iter().map(|run| run.columns).sum();
        assert_eq!(cells, 18, "17.6 cells of text");
    }

    #[test]
    fn a_run_narrower_than_a_cell_still_has_one_to_be_hit_in() {
        let line = joined(&[0.1, 0.1, 0.1]);
        assert!(line.iter().all(|run| run.columns >= 1));
    }
}
