use crate::{NativeTextPolicy, PaintNode, PaintOrder};

use super::paint::{CellOrderAnalysis, is_graphical};

pub(super) fn protected_graphics(
    order: &PaintOrder<'_>,
    style_text_policy: Option<NativeTextPolicy>,
    analysis: &CellOrderAnalysis<'_>,
) -> Vec<bool> {
    let entries = order.entries();
    let max_source_order = entries.iter().map(|entry| entry.source_order).max().unwrap_or(0);
    let mut protected = vec![false; max_source_order.saturating_add(1)];
    for (text_index, text) in entries.iter().enumerate() {
        let PaintNode::NativeTextAnchor(anchor) = text.node else { continue };
        if !anchor.policy.requires_native()
            && !style_text_policy.is_some_and(NativeTextPolicy::requires_native)
        {
            continue;
        }
        for graphic in entries.iter().skip(text_index.saturating_add(1)) {
            if !is_graphical(graphic.kind()) {
                continue;
            }
            let overlaps = analysis.may_overlap(text.source_order, graphic.source_order);
            if overlaps {
                if let Some(slot) = protected.get_mut(graphic.source_order) {
                    *slot = true;
                }
            }
        }
    }
    protected
}
