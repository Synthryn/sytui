//! A scroll-linked thumb the engine places itself, in the commit that scrolls its container.
//!
//! The host names a scroll container with the property `scrollId` and marks a view as its thumb
//! with `scrollThumbFor`, carrying that name. The thumb sits in a track view; its position in the
//! tree relative to the container does not matter. After each solve the engine derives the
//! thumb's top margin and height from the container's offset and extent, so the thumb moves in
//! the frame that moves the content, with no host round trip.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use sytui_protocol::PropertyValue;

use sytui_protocol::NodeId;

use crate::{LayoutPlacement, node::RetainedNode};

/// Names a scroll container so thumbs can refer to it.
pub(crate) const PROPERTY_SCROLL_ID: &str = "scrollId";
/// Marks a view as the thumb of the scroll container named by this text.
pub(crate) const PROPERTY_SCROLL_THUMB_FOR: &str = "scrollThumbFor";
/// Rows between the top of the track and the thumb, written by the engine.
pub(crate) const PROPERTY_THUMB_TOP: &str = "thumbTop";
/// Rows the thumb covers, written by the engine; zero hides it.
pub(crate) const PROPERTY_THUMB_SIZE: &str = "thumbSize";

/// The rows to write on one thumb.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollThumbEdit {
    /// The thumb node.
    pub node: u64,
    /// Its generation in the retained tree.
    pub generation: u64,
    /// Rows above the thumb.
    pub top: u32,
    /// Rows of the thumb; zero when the content fits.
    pub size: u32,
}

/// Where a thumb sits in a track `track` rows tall: it covers the share of the content that is
/// visible (at least one row) and reaches the last row exactly when the content does.
#[must_use]
pub(crate) fn thumb_rows(offset: u32, extent: u32, viewport: u32, track: u32) -> (u32, u32) {
    if viewport == 0 || track == 0 || extent <= viewport {
        return (0, 0);
    }
    let round_div = |numerator: u64, divisor: u64| (2 * numerator + divisor) / (2 * divisor);
    let size = round_div(u64::from(track) * u64::from(viewport), u64::from(extent))
        .clamp(1, u64::from(track));
    let travel = u64::from(track) - size;
    let range = u64::from(extent - viewport);
    let top = round_div(u64::from(offset).min(range) * travel, range);
    // Both are at most `track`, a u32.
    (u32::try_from(top).unwrap_or(0), u32::try_from(size).unwrap_or(0))
}

fn text<'a>(node: &'a RetainedNode, name: &str) -> Option<&'a str> {
    match node.properties.get(name)? {
        PropertyValue::Text(value) => Some(value.as_str()),
        _ => None,
    }
}

fn integer(node: &RetainedNode, name: &str) -> Option<u32> {
    match node.properties.get(name)? {
        PropertyValue::Integer(value) => u32::try_from(*value).ok(),
        _ => None,
    }
}

/// The edits that bring every live thumb to the rows its container's solved scroll state asks for.
/// `linked` holds every node that ever carried `scrollId` or `scrollThumbFor`.
pub(crate) fn thumb_edits(
    nodes: &BTreeMap<NodeId, Arc<RetainedNode>>,
    linked: &BTreeSet<NodeId>,
    placements: &[LayoutPlacement],
) -> Vec<ScrollThumbEdit> {
    let mut edits = Vec::new();
    for id in linked {
        let Some(node) = nodes.get(id) else { continue };
        let Some(name) = text(node, PROPERTY_SCROLL_THUMB_FOR) else { continue };
        // The first container of that name in node order; names are meant to be unique.
        let Some(container_id) = linked.iter().find(|other| {
            nodes
                .get(other)
                .is_some_and(|candidate| text(candidate, PROPERTY_SCROLL_ID) == Some(name))
        }) else {
            continue;
        };
        let Some(thumb) = placements.iter().find(|p| p.id == id.get() && !p.is_overlay) else {
            continue;
        };
        let Some(track) = thumb
            .owner_id
            .and_then(|owner| placements.iter().find(|p| p.id == owner && !p.is_overlay))
        else {
            continue;
        };
        let Some(container) = placements
            .iter()
            .find(|p| p.id == container_id.get() && !p.is_overlay && p.scroll_axes.rows)
        else {
            continue;
        };
        let (top, size) = thumb_rows(
            container.scroll_offset.rows,
            container.scroll_extent.height,
            container.content_rect.height,
            track.content_rect.height,
        );
        if integer(node, PROPERTY_THUMB_TOP) == Some(top)
            && integer(node, PROPERTY_THUMB_SIZE) == Some(size)
        {
            continue;
        }
        edits.push(ScrollThumbEdit { node: id.get(), generation: thumb.generation, top, size });
    }
    edits
}

#[cfg(test)]
mod tests {
    use super::thumb_rows;

    #[test]
    fn hides_the_thumb_while_the_content_fits() {
        assert_eq!(thumb_rows(0, 10, 10, 10), (0, 0));
        assert_eq!(thumb_rows(0, 5, 10, 10), (0, 0));
        assert_eq!(thumb_rows(0, 50, 0, 10), (0, 0));
    }

    #[test]
    fn covers_the_visible_share_and_reaches_the_last_row_with_the_content() {
        // 20 rows of 200: share 10%, size round(2) = 2 of a 20-row track.
        assert_eq!(thumb_rows(0, 200, 20, 20), (0, 2));
        assert_eq!(thumb_rows(180, 200, 20, 20), (18, 2));
        assert_eq!(thumb_rows(90, 200, 20, 20), (9, 2));
        // Never smaller than one row, never past the track.
        assert_eq!(thumb_rows(0, 100_000, 20, 20), (0, 1));
        assert_eq!(thumb_rows(99_980, 100_000, 20, 20), (19, 1));
        // An offset past the range clamps.
        assert_eq!(thumb_rows(500, 200, 20, 20), (18, 2));
    }

    #[test]
    fn a_track_taller_than_the_view_scales_the_thumb() {
        assert_eq!(thumb_rows(0, 40, 10, 20), (0, 5));
        assert_eq!(thumb_rows(30, 40, 10, 20), (15, 5));
    }
}
