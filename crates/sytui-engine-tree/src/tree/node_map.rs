//! The retained node table. Forking the engine copies one pointer per id range; facts are cached
//! per range so whole-table questions cost the ranges plus the nodes edited since last asked.

use std::{cell::Cell, sync::Arc};

use sytui_protocol::NodeId;

use crate::node::RetainedNode;
use crate::{Chunk, ChunkedMap, EngineResult, InvalidationRevision, RichStyleMeasure};

#[derive(Clone, Copy, Debug)]
struct DirtySummary {
    any: InvalidationRevision,
    /// The newest structural, layout or text revision: what a layout solve reacts to.
    layout: InvalidationRevision,
}

/// Whether a style draws a box elsewhere than layout placed it.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Moving {
    pub(crate) translate: bool,
    pub(crate) scale: bool,
}

/// Computed on first use and dropped when the range is edited.
#[derive(Clone, Debug, Default)]
struct RangeFacts {
    dirty: Cell<Option<DirtySummary>>,
    /// `(resident, clone)` rich-style bytes.
    rich: Cell<Option<(usize, usize)>>,
    stacking: Cell<Option<bool>>,
    moving: Cell<Option<Moving>>,
    /// Whether a node carries the cell-fallback property, whatever its value.
    fallback_marker: Cell<Option<bool>>,
    media_bytes: Cell<Option<usize>>,
    input_selection: Cell<Option<bool>>,
}

type Range = Chunk<Arc<RetainedNode>, RangeFacts>;

fn shapes_stacking(node: &RetainedNode) -> bool {
    use sytui_protocol::PropertyValue::{Integer, Text};
    let word = |key: &str| match node.styles.get(key) {
        Some(Text(word)) => Some(word.as_str()),
        _ => None,
    };
    word("position").is_some_and(|word| word != "static")
        || word("isolation") == Some("isolate")
        || node.styles.contains_key("z-index")
        || matches!(
            node.styles.get("opacity"),
            Some(Integer(value)) if *value != i64::from(u8::MAX)
        )
}

fn range_shapes_stacking(range: &Range) -> bool {
    let facts = range.cache();
    facts.stacking.get().unwrap_or_else(|| {
        let shapes = range.entries().iter().any(|(_, node)| shapes_stacking(node));
        facts.stacking.set(Some(shapes));
        shapes
    })
}

fn has_input_selection(node: &RetainedNode) -> bool {
    let start = node.properties.get("inputSelectionStart");
    start.is_some() && start != node.properties.get("inputSelectionEnd")
}

fn media_bytes(range: &Range) -> usize {
    let facts = range.cache();
    facts.media_bytes.get().unwrap_or_else(|| {
        let values = range.entries().iter().flat_map(|(_, node)| node.properties.values());
        let total = values.fold(0_usize, |total, value| match value {
            sytui_protocol::PropertyValue::Bytes(bytes) => total.saturating_add(bytes.len()),
            _ => total,
        });
        facts.media_bytes.set(Some(total));
        total
    })
}

fn dirty_summary(range: &Range) -> DirtySummary {
    let facts = range.cache();
    if let Some(summary) = facts.dirty.get() {
        return summary;
    }
    let mut summary = DirtySummary { any: 0, layout: 0 };
    for (_, node) in range.entries() {
        let dirty = node.dirty;
        summary.any = summary.any.max(dirty.revision());
        summary.layout = summary
            .layout
            .max(dirty.structural_revision())
            .max(dirty.layout_revision())
            .max(dirty.text_revision());
    }
    facts.dirty.set(Some(summary));
    summary
}

fn rich_bytes(range: &Range, measure: RichStyleMeasure) -> EngineResult<usize> {
    let facts = range.cache();
    let (resident, clone) = if let Some(sums) = facts.rich.get() {
        sums
    } else {
        let mut resident = 0_usize;
        let mut clone = 0_usize;
        for (_, node) in range.entries() {
            let node_bytes = |measure| super::rich_residency::rich_node_bytes(node, measure);
            resident = resident
                .checked_add(node_bytes(RichStyleMeasure::Resident)?)
                .ok_or_else(super::rich_residency::overflow)?;
            clone = clone
                .checked_add(node_bytes(RichStyleMeasure::Clone)?)
                .ok_or_else(super::rich_residency::overflow)?;
        }
        facts.rich.set(Some((resident, clone)));
        (resident, clone)
    };
    Ok(match measure {
        RichStyleMeasure::Resident => resident,
        RichStyleMeasure::Clone => clone,
    })
}

#[derive(Clone, Debug, Default)]
pub(crate) struct NodeMap(ChunkedMap<Arc<RetainedNode>, RangeFacts>);

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "borrowed-key lookups keep `BTreeMap`-shaped signatures"
)]
impl NodeMap {
    pub(crate) const fn len(&self) -> usize {
        self.0.len()
    }

    pub(crate) const fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn get(&self, id: &NodeId) -> Option<&Arc<RetainedNode>> {
        self.0.get(id)
    }

    pub(crate) fn contains_key(&self, id: &NodeId) -> bool {
        self.0.contains_key(id)
    }

    pub(crate) fn get_mut(&mut self, id: &NodeId) -> Option<&mut Arc<RetainedNode>> {
        self.0.get_mut(id)
    }

    pub(crate) fn insert(
        &mut self,
        id: NodeId,
        node: Arc<RetainedNode>,
    ) -> Option<Arc<RetainedNode>> {
        self.0.insert(id, node)
    }

    pub(crate) fn remove(&mut self, id: &NodeId) -> Option<Arc<RetainedNode>> {
        self.0.remove(id)
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = (&NodeId, &Arc<RetainedNode>)> {
        self.0.iter()
    }

    pub(crate) fn values(&self) -> impl Iterator<Item = &Arc<RetainedNode>> {
        self.0.values()
    }

    pub(crate) fn dirtied_after(
        &self,
        since: InvalidationRevision,
    ) -> impl Iterator<Item = &Arc<RetainedNode>> {
        self.0
            .chunks()
            .filter(move |range| dirty_summary(range).any > since)
            .flat_map(|range| range.entries().iter().map(|(_, node)| node))
            .filter(move |node| node.dirty.revision() > since)
    }

    pub(crate) fn layout_dirtied_after(
        &self,
        since: InvalidationRevision,
    ) -> impl Iterator<Item = &Arc<RetainedNode>> {
        self.0
            .chunks()
            .filter(move |range| dirty_summary(range).layout > since)
            .flat_map(|range| range.entries().iter().map(|(_, node)| node))
            .filter(move |node| {
                node.dirty
                    .structural_revision()
                    .max(node.dirty.layout_revision())
                    .max(node.dirty.text_revision())
                    > since
            })
    }

    pub(crate) fn clear_dirty(&mut self, flags: crate::DirtyFlags) {
        self.0.edit_chunks(
            |range| range.entries().iter().any(|(_, node)| node.dirty.flags().intersects(flags)),
            |node| Arc::make_mut(node).dirty.clear(flags),
        );
    }

    /// When no node can form a stacking context or lift itself to a layer, every box paints in
    /// source order.
    pub(crate) fn shapes_stacking(&self) -> bool {
        self.0.chunks().any(range_shapes_stacking)
    }

    /// The node `id`, and whether it or one in its range can do that.
    pub(crate) fn get_shaping(&self, id: &NodeId) -> Option<(&Arc<RetainedNode>, bool)> {
        let (node, range) = self.0.get_in_chunk(id)?;
        Some((node, range_shapes_stacking(range)))
    }

    /// Whether any node has a `translate`, and whether any has a `scale`.
    pub(crate) fn moving(&self) -> Moving {
        self.0.chunks().fold(Moving::default(), |all, range| {
            let facts = range.cache();
            let own = facts.moving.get().unwrap_or_else(|| {
                let any = |key: &str| {
                    range.entries().iter().any(|(_, node)| node.styles.contains_key(key))
                };
                let own = Moving { translate: any("translate"), scale: any("scale") };
                facts.moving.set(Some(own));
                own
            });
            Moving { translate: all.translate || own.translate, scale: all.scale || own.scale }
        })
    }

    /// The nodes that carry the cell-fallback property, whatever its value.
    pub(crate) fn fallback_markers(&self) -> impl Iterator<Item = &Arc<RetainedNode>> {
        let marked = |node: &Arc<RetainedNode>| {
            node.properties.contains_key(crate::rich_media::CELL_FALLBACK)
        };
        self.0
            .chunks()
            .filter(move |range| {
                let facts = range.cache();
                facts.fallback_marker.get().unwrap_or_else(|| {
                    let any = range.entries().iter().any(|(_, node)| marked(node));
                    facts.fallback_marker.set(Some(any));
                    any
                })
            })
            .flat_map(|range| range.entries().iter().map(|(_, node)| node))
            .filter(move |node| marked(node))
    }

    pub(crate) fn cell_fallbacks(&self) -> impl Iterator<Item = &Arc<RetainedNode>> {
        self.fallback_markers().filter(|node| crate::rich_media::is_cell_fallback(&node.properties))
    }

    /// The bytes of every binary property.
    pub(crate) fn media_bytes(&self) -> usize {
        self.0.chunks().map(media_bytes).fold(0, usize::saturating_add)
    }

    /// The text field with selected text; only the focused one shows a selection.
    pub(crate) fn input_selection(&self) -> Option<NodeId> {
        self.0
            .chunks()
            .filter(|range| {
                let facts = range.cache();
                facts.input_selection.get().unwrap_or_else(|| {
                    let any = range.entries().iter().any(|(_, node)| has_input_selection(node));
                    facts.input_selection.set(Some(any));
                    any
                })
            })
            .flat_map(Chunk::entries)
            .find_map(|(id, node)| has_input_selection(node).then_some(*id))
    }

    pub(crate) fn rich_bytes(&self, measure: RichStyleMeasure) -> EngineResult<usize> {
        let mut total = 0_usize;
        for range in self.0.chunks() {
            total = total
                .checked_add(rich_bytes(range, measure)?)
                .ok_or_else(super::rich_residency::overflow)?;
        }
        Ok(total)
    }
}

impl std::ops::Index<&NodeId> for NodeMap {
    type Output = Arc<RetainedNode>;

    fn index(&self, index: &NodeId) -> &Self::Output {
        &self.0[index]
    }
}

impl<'a> IntoIterator for &'a NodeMap {
    type Item = (&'a NodeId, &'a Arc<RetainedNode>);
    type IntoIter = Box<dyn Iterator<Item = Self::Item> + 'a>;

    fn into_iter(self) -> Self::IntoIter {
        Box::new(self.iter())
    }
}
