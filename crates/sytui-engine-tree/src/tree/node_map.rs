//! The retained node table: a persistent, chunked ordered map.
//!
//! Forking the engine for a commit copies one pointer per id range and an edit copies only the
//! range it touches. Each range also caches facts about its nodes (the newest dirty revisions,
//! the rich-style bytes, whether any node shapes stacking) that are recomputed only after an
//! edit to that range, so whole-table questions cost the number of ranges plus the number of
//! nodes edited since they were last asked.

use std::{cell::Cell, sync::Arc};

use sytui_protocol::NodeId;

use crate::node::RetainedNode;
use crate::{Chunk, ChunkedMap, EngineResult, InvalidationRevision, RichStyleMeasure};

/// The newest dirty revisions among a range's nodes.
#[derive(Clone, Copy, Debug)]
struct DirtySummary {
    /// The newest revision of any category.
    any: InvalidationRevision,
    /// The newest structural, layout or text revision: what a layout solve reacts to.
    layout: InvalidationRevision,
}

/// Facts about one range of nodes, computed on first use and dropped when the range is edited.
#[derive(Clone, Debug, Default)]
struct RangeFacts {
    dirty: Cell<Option<DirtySummary>>,
    /// Rich-style bytes of the range's nodes: resident and clone measures.
    rich: Cell<Option<(usize, usize)>>,
    /// Whether some node can form or order a stacking context.
    stacking: Cell<Option<bool>>,
    /// Whether some node is a cell-fallback container.
    cell_fallback: Cell<Option<bool>>,
}

type Range = Chunk<Arc<RetainedNode>, RangeFacts>;

/// Whether the node's styles can form a stacking context or lift it to a layer: a `position`
/// other than `static`, a `z-index`, a translucent `opacity` or `isolation: isolate`.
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

/// An ordered `NodeId` to node map with cheap whole-table clones and per-range facts.
#[derive(Clone, Debug, Default)]
pub(crate) struct NodeMap(ChunkedMap<Arc<RetainedNode>, RangeFacts>);

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "borrowed-key lookups keep the signatures of the map the callers were written against"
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

    /// The node for `id`, un-shared from every clone so it may be edited.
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

    /// Nodes some dirty category was last set on after `since`, in id order.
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

    /// Nodes whose structure, layout or text was last dirtied after `since`, in id order.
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

    /// Clear `flags` on every node, copying only the nodes that carry any of them.
    pub(crate) fn clear_dirty(&mut self, flags: crate::DirtyFlags) {
        self.0.edit_chunks(
            |range| range.entries().iter().any(|(_, node)| node.dirty.flags().intersects(flags)),
            |node| Arc::make_mut(node).dirty.clear(flags),
        );
    }

    /// Whether any node can form a stacking context or lift itself to a layer; when none can,
    /// every box paints in source order.
    pub(crate) fn shapes_stacking(&self) -> bool {
        self.0.chunks().any(|range| {
            let facts = range.cache();
            facts.stacking.get().unwrap_or_else(|| {
                let shapes = range.entries().iter().any(|(_, node)| shapes_stacking(node));
                facts.stacking.set(Some(shapes));
                shapes
            })
        })
    }

    /// The cell-fallback containers, found by walking only the ranges that hold one.
    pub(crate) fn cell_fallbacks(&self) -> impl Iterator<Item = &Arc<RetainedNode>> {
        self.0
            .chunks()
            .filter(|range| {
                let facts = range.cache();
                facts.cell_fallback.get().unwrap_or_else(|| {
                    let any = range
                        .entries()
                        .iter()
                        .any(|(_, node)| crate::rich_media::is_cell_fallback(&node.properties));
                    facts.cell_fallback.set(Some(any));
                    any
                })
            })
            .flat_map(|range| range.entries().iter().map(|(_, node)| node))
            .filter(|node| crate::rich_media::is_cell_fallback(&node.properties))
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
