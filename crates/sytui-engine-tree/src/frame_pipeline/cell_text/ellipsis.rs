//! `text-overflow: ellipsis` on a box that holds a row of text runs, such as a line of highlighted
//! code: the run at the box's last column ends in a marker.

use std::collections::BTreeMap;

use super::{FramePipelineError, retained_paint_source, text_for_node, text_run_for_node};
use crate::{
    EngineState, LayoutPlacement, LayoutResult, TextAlign, TextFrame, TextLayoutOptions,
    TextRunBuffer, UnicodeProfile,
};

/// The last column of every box that clips its runs and marks the cut, by placement id.
pub(super) struct Ellipses(BTreeMap<u64, i32>);

impl Ellipses {
    pub(super) fn find(
        state: &EngineState,
        layout: &LayoutResult,
    ) -> Result<Self, FramePipelineError> {
        let mut edges = BTreeMap::new();
        for placement in layout.placements.iter() {
            let content = placement.content_rect;
            if !placement.visible
                || content.width == 0
                || placement.scroll_extent.width <= content.width
                || placement.scroll_offset.columns != 0
            {
                continue;
            }
            let Some(node) = retained_paint_source(state, placement)? else { continue };
            let truncates = text_for_node(node).is_none()
                && crate::layout_mapping::paint_policy(node).is_ok_and(|(flow, _)| flow.truncate);
            if truncates {
                edges.insert(placement.id, content.x.saturating_add_unsigned(content.width - 1));
            }
        }
        Ok(Self(edges))
    }

    /// The frame of the run that covers its box's last column: its text up to there, then the
    /// marker. `None` for every other placement.
    pub(super) fn frame(
        &self,
        state: &EngineState,
        placement: &LayoutPlacement,
        profile: UnicodeProfile,
    ) -> Result<Option<TextFrame>, FramePipelineError> {
        let Some(edge) = placement.owner_id.and_then(|owner| self.0.get(&owner)) else {
            return Ok(None);
        };
        let content = placement.content_rect;
        let room = i64::from(*edge) - i64::from(content.x) + 1;
        if room <= 0 || room > i64::from(content.width) {
            return Ok(None);
        }
        let Some(node) = retained_paint_source(state, placement)? else { return Ok(None) };
        let Some(text) = text_for_node(node) else { return Ok(None) };
        let room = usize::try_from(room).unwrap_or(usize::MAX);
        let marker = if node.resolved_ascii { ">" } else { "\u{2026}" };
        let mut shown = String::new();
        let mut used = profile.cell_width(marker);
        for cluster in crate::segment_utf8(text.as_bytes(), profile).clusters() {
            let Some(grapheme) = text.get(cluster.source_start..cluster.source_end) else { break };
            used += profile.cell_width(grapheme);
            if used > room {
                break;
            }
            shown.push_str(grapheme);
        }
        shown.push_str(marker);
        let run = text_run_for_node(node, &shown)?;
        Ok(Some(TextRunBuffer::new(&[run], profile)?.layout_with_alignment(
            room,
            TextLayoutOptions::default(),
            TextAlign::Start,
        )?))
    }
}
