//! The paint levels of a page, without a look at each of its boxes.
//!
//! The ordinary boxes of a stacking context follow each other in the source and stand on one
//! level, so the box that forms it, the run of ordinary boxes in it and what is stacked in it
//! apart say the level of all of them.

use std::ops::Range;

use sytui_engine_core::IdMap;
use sytui_protocol::NodeId;

use super::{Context, Item, Member, StackLevels, Stacking, paint_level};
use crate::{EngineState, LayoutPlacements, LayoutResult, VisitStage, count_visits};

/// The level each box paints at: `(level, source order)` sorts the boxes bottom first.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PaintLevels {
    page: i32,
    stacks: IdMap<u64, (i32, i32)>,
    overlays: Vec<(usize, i32)>,
}

impl PaintLevels {
    /// The level of the boxes that are in no stacking context of the page.
    #[must_use]
    pub const fn page(&self) -> i32 {
        self.page
    }

    /// The nodes that stack what is in them apart, each with the level of its own box and that of
    /// the ordinary boxes in it.
    pub fn stacks(&self) -> impl Iterator<Item = (u64, i32, i32)> + '_ {
        self.stacks.iter().map(|(node, (own, content))| (*node, *own, *content))
    }

    /// The overlays by position, ascending, each with its level.
    #[must_use]
    pub fn overlays(&self) -> &[(usize, i32)] {
        &self.overlays
    }

    /// The level of the box at `index` of `placements`, which these are the levels of.
    fn at(&self, placements: &LayoutPlacements, index: usize) -> Option<i32> {
        if let Some((_, level)) = self.overlays.iter().find(|(overlay, _)| *overlay == index) {
            return Some(*level);
        }
        let mut around = Some(index);
        while let Some(at) = around {
            if let Some((own, content)) = self.stacks.get(&placements.local_at(at)?.id) {
                return Some(if at == index { *own } else { *content });
            }
            around = placements.around(at);
        }
        Some(self.page)
    }
}

/// A box that stacks what is in it apart.
struct Root {
    node: u64,
    boxes: Range<usize>,
    context: usize,
    /// Which of all roots are directly in it, ascending.
    inner: Vec<usize>,
}

/// The levels of the boxes of `layout`.
pub(crate) fn paint_levels(state: &EngineState, layout: &LayoutResult) -> PaintLevels {
    let placements = &layout.placements;
    let overlays = placements.overlays();
    let placed = |node: &std::sync::Arc<crate::node::RetainedNode>| {
        let id = node.handle.node();
        Some((placements.subtree(id.get())?, id))
    };
    let mut shaping: Vec<_> = state.nodes.shaping().filter_map(placed).collect();
    shaping.sort_unstable_by_key(|(boxes, _)| boxes.start);
    count_visits(VisitStage::Names, shaping.len() + overlays.len());
    let mut stacking = Stacking {
        state,
        contexts: vec![Context { floor: 0, items: Vec::new() }],
        scopes: IdMap::default(),
        shaped: state.nodes.shapes_stacking(),
    };
    let mut roots: Vec<Root> = Vec::new();
    for (boxes, id) in shaping {
        let order = source_order(boxes.start);
        let scope = stacking.scope(id, order);
        if scope.root {
            stacking.push(scope.context, false, i32::MIN, order, Member::Own(roots.len()));
            stacking.push(scope.context, false, 0, order, Member::Content(roots.len()));
            let (node, context) = (id.get(), scope.context);
            roots.push(Root { node, boxes, context, inner: Vec::new() });
        }
    }
    let outermost = nest(&mut roots);
    stacking.push_run(0, ordinary(&roots, 0..overlays.start, &outermost));
    for root in &roots {
        let inside = root.boxes.start + 1..root.boxes.end;
        stacking.push_run(root.context, ordinary(&roots, inside, &root.inner));
    }
    for index in overlays {
        let overlay = placements.local_at(index);
        let source = overlay.and_then(|own| NodeId::new(own.owner_id?).ok());
        if let (Some(overlay), Some(source)) = (overlay, source) {
            stacking.push_overlay(source, overlay.z_index, source_order(index), index);
        }
    }
    let levels = resolve(stacking, &roots);
    debug_assert_eq!(
        (0..placements.len()).map(|index| levels.at(placements, index)).collect::<Vec<_>>(),
        super::box_levels(state, layout).into_iter().map(Some).collect::<Vec<_>>(),
    );
    levels
}

fn source_order(index: usize) -> u64 {
    u64::try_from(index).unwrap_or(u64::MAX)
}

/// Tells each of `roots`, which are in source order, those directly in it; returns the others.
fn nest(roots: &mut [Root]) -> Vec<usize> {
    let mut outermost = Vec::new();
    let mut open: Vec<usize> = Vec::new();
    for at in 0..roots.len() {
        let start = roots[at].boxes.start;
        while open.last().is_some_and(|around| roots[*around].boxes.end <= start) {
            open.pop();
        }
        match open.last() {
            Some(around) => roots[*around].inner.push(at),
            None => outermost.push(at),
        }
        open.push(at);
    }
    outermost
}

/// The source order of the first and the last of `boxes` that are in none of the `inner` roots.
fn ordinary(roots: &[Root], boxes: Range<usize>, inner: &[usize]) -> Option<(u64, u64)> {
    let Range { mut start, mut end } = boxes;
    for root in inner.iter().map(|root| &roots[*root].boxes) {
        if root.start != start {
            break;
        }
        start = root.end;
    }
    for root in inner.iter().rev().map(|root| &roots[*root].boxes) {
        if root.end != end || end <= start {
            break;
        }
        end = root.start;
    }
    (start < end).then(|| (source_order(start), source_order(end - 1)))
}

fn resolve(mut stacking: Stacking<'_>, roots: &[Root]) -> PaintLevels {
    let mut resolved = PaintLevels::default();
    let mut stacks = vec![StackLevels::default(); roots.len()];
    stacking.assign(
        0,
        &mut |member, level| match member {
            Member::Own(root) => stacks[root].own = level,
            Member::Content(root) => stacks[root].content = level,
            Member::Run(0) => resolved.page = level,
            Member::Whole(overlay) => resolved.overlays.push((overlay, level)),
            // The run of a context is on the level of its content, which comes right before it.
            Member::Run(_) | Member::Context(_) => {}
        },
        &mut None,
    );
    resolved.overlays.sort_unstable();
    let stacks = roots.iter().zip(stacks);
    resolved.stacks = stacks.map(|(root, held)| (root.node, (held.own, held.content))).collect();
    resolved
}

impl Stacking<'_> {
    /// The ordinary boxes of `context`, by the source order of the first and the last.
    fn push_run(&mut self, context: usize, boxes: Option<(u64, u64)>) {
        if let Some(held) = self.contexts.get_mut(context)
            && let Some((order, last)) = boxes
        {
            let member = Member::Run(context);
            held.items.push(Item { overlay: false, level: 0, order, last, member });
        }
    }

    /// The overlay at `index`, which shows `source` on `layer`.
    pub(super) fn push_overlay(&mut self, source: NodeId, layer: i32, order: u64, index: usize) {
        let scope = self.scope(source, order);
        // An overlay's layer level (modal above popover) outranks every CSS z-index below it.
        let (overlay, level) = match layer {
            0 => (false, self.floor(scope.context)),
            layer => (layer > 0, paint_level(layer, false)),
        };
        self.push(0, overlay, level, order, Member::Whole(index));
    }
}
