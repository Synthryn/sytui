//! Shaped cell text kept between frames for the nodes that did not change.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::FramePipelineError;
use crate::node::RetainedNode;
use crate::retained_render::ProportionalText;
use crate::{InlineFragment, LayoutPlacement, PixelDimensions, TextFrame, UnicodeProfile};

/// Everything besides the node that decides a placement's shaped text.
#[derive(Clone, Debug, Eq, PartialEq)]
struct Shape {
    width: u32,
    height: u32,
    /// Its parts on the lines it shares.
    parts: Option<Arc<[InlineFragment]>>,
    visible: bool,
    profile: UnicodeProfile,
    cell: Option<PixelDimensions>,
    /// Proportional text is laid out only once the terminal has reported its foreground.
    foreground_known: bool,
}

#[derive(Debug)]
struct Entry {
    /// The node the frame was shaped from. Holding it makes every later edit copy the node, so
    /// pointer equality proves the node is unchanged.
    node: Arc<RetainedNode>,
    shape: Shape,
    frame: Option<TextFrame>,
}

/// Shaped text by node across frames. A clone of the engine shares it: an entry names the exact
/// node value it was shaped from, so a commit candidate reuses what the presented engine shaped.
#[derive(Debug, Default)]
pub(crate) struct TextFrameCache {
    entries: BTreeMap<u64, Entry>,
}

impl TextFrameCache {
    /// Start one frame; entries the frame does not use again are dropped by [`Self::finish`].
    pub(super) fn begin(&mut self) -> FrameMemo {
        FrameMemo { previous: std::mem::take(&mut self.entries), current: BTreeMap::new() }
    }

    pub(super) fn finish(&mut self, memo: FrameMemo) {
        self.entries = memo.current;
    }
}

/// The cache while one frame is built.
pub(super) struct FrameMemo {
    previous: BTreeMap<u64, Entry>,
    current: BTreeMap<u64, Entry>,
}

impl FrameMemo {
    /// The text of `placement`, shaped by `shape_text` unless the same node was shaped the same
    /// way last frame.
    pub(super) fn frame(
        &mut self,
        node: &Arc<RetainedNode>,
        (placement, parts): (&LayoutPlacement, Option<&Arc<[InlineFragment]>>),
        (visible, profile, proportional): (bool, UnicodeProfile, Option<&ProportionalText>),
        shape_text: impl FnOnce() -> Result<Option<TextFrame>, FramePipelineError>,
    ) -> Result<Option<TextFrame>, FramePipelineError> {
        let id = node.handle.node().get();
        let shape = Shape {
            width: placement.content_rect.width,
            height: placement.content_rect.height,
            parts: parts.cloned(),
            visible,
            profile,
            cell: proportional.map(ProportionalText::cell),
            foreground_known: proportional.is_some_and(ProportionalText::foreground_known),
        };
        let entry = match self.previous.remove(&id) {
            Some(entry) if entry.shape == shape && Arc::ptr_eq(&entry.node, node) => entry,
            _ => Entry { node: Arc::clone(node), shape, frame: shape_text()? },
        };
        let frame = entry.frame.clone();
        self.current.insert(id, entry);
        Ok(frame)
    }
}
