//! Long columns solved by their changed children only.
//!
//! A column of thousands of siblings costs the runtime a visit to every one of them whenever
//! anything inside it changes, though the runtime answers each from its cache. When the column
//! is a plain stack (see [`parent_fits`] and [`item_fits`]) the solver keeps each child's solved
//! layout instead and attaches to the runtime only the children that changed, with one spacer
//! as tall as each run of unchanged children between them. The spacers keep every changed
//! child where the full column would put it, and overflow as far as the children they replace.
//! After the solve the new layouts are read back and the unchanged children below a changed one
//! move by its change of height.
//!
//! The result must equal the full solve, so a column is stacked only while that holds, and the
//! solver checks what it can after each solve ([`LayoutTree::finish_stacks`]): the column keeps
//! the size it had, nothing in it shrank, and every layout read is a whole number of cells. A
//! failed check releases every stack and solves again with all children attached.

use std::rc::Rc;

use taffy::prelude::{
    AlignItems, BoxSizing, Dimension, Layout, LengthPercentageAuto, NodeId, Rect, Size, Style,
};

use super::super::helpers::{overflow_axes, overflow_escapes};
use super::super::limits::LayoutError;
use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutLength, LayoutNode, LayoutPosition,
    LayoutSize,
};
use super::super::style::{LayoutContentSizes, LayoutDisplay};
use super::convert::columns;
use super::solved::overhang;
use super::{Entry, LayoutTree, Leaf, ParentContext};

/// Children a stack keeps attached in one solve; more are solved with the whole column.
const MAX_ATTACHED: usize = 8;

/// Layouts beyond this many cells are not trusted to add up exactly.
const MAX_EXACT: f32 = 1_000_000.0;

#[cfg(test)]
thread_local! {
    /// Lets a test solve the same requests without stacks, to compare.
    pub(crate) static STACKS_OFF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn stacks_enabled() -> bool {
    #[cfg(test)]
    {
        !STACKS_OFF.with(std::cell::Cell::get)
    }
    #[cfg(not(test))]
    {
        true
    }
}

/// The solved children of a stacked column.
#[derive(Clone, Debug)]
pub(super) struct Stack {
    /// Unrounded layout of every child, relative to the column's border box.
    layouts: Vec<Layout>,
    /// Whether each child may shrink. One that a column too short for its children left at its
    /// full height cannot.
    shrinks: Vec<bool>,
    shrinkers: usize,
    /// The width the column's children are laid out in when the layouts were taken.
    inner_width: f32,
    /// Runtime leaves standing in for runs of unchanged children.
    spacers: Vec<NodeId>,
    /// The children attached in the solve of `epoch`, ascending; `None` is every child.
    attached: Option<Vec<usize>>,
    epoch: u64,
    /// The runtime children of the column while only some children are attached.
    compact: Option<Vec<NodeId>>,
    /// Whether a solve that began compactly has yet to be checked.
    pending: bool,
    /// Whether the origin the children were last placed from was a whole number of cells.
    origin_whole: bool,
}

/// The children of a column whose layout was solved anew.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Changed<'tree> {
    Every,
    Listed(&'tree [usize]),
}

impl Changed<'_> {
    /// The solved-anew children as an owned list; `None` is every child.
    pub(crate) fn listed(&self) -> Option<Vec<usize>> {
        match self {
            Self::Every => None,
            Self::Listed(indices) => Some(indices.to_vec()),
        }
    }
}

/// A stacked column as the last solve left it.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StackView<'tree> {
    pub(crate) layouts: &'tree [Layout],
    pub(crate) changed: Changed<'tree>,
    pub(crate) origin_whole: bool,
}

impl Stack {
    pub(super) fn layout(&self, index: u32) -> Option<&Layout> {
        self.layouts.get(usize::try_from(index).ok()?)
    }
}

/// How the children of a node attach to the runtime tree in one solve.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Attach {
    /// The stack attached them; the runtime children are set.
    Compact,
    /// Every child attaches; `forced` when the runtime children must be set again though the
    /// list is the one the entry holds.
    Full { forced: bool },
}

fn outer_top(layout: &Layout) -> f32 {
    layout.location.y - layout.margin.top
}

fn outer_bottom(layout: &Layout) -> f32 {
    layout.location.y + layout.size.height + layout.margin.bottom
}

fn whole(value: f32) -> bool {
    value.fract() == 0.0 && value.abs() < MAX_EXACT
}

/// Whether the vertical extent of `layout` adds up exactly in `f32`.
fn layout_is_exact(layout: &Layout) -> bool {
    [layout.location.y, layout.size.height, layout.margin.top, layout.margin.bottom]
        .into_iter()
        .all(whole)
}

/// The part of [`overhang`] that counts as overflow of the column `child` is in.
fn escaping(child: &LayoutNode, layout: &Layout) -> [f32; 4] {
    let past = overhang(layout);
    if past.iter().all(|cells| *cells <= 0.0) {
        return past;
    }
    let (columns, rows) = overflow_escapes(child);
    let keep = |escapes: bool, cells: f32| if escapes { cells } else { 0.0 };
    let [top, right, bottom, left] = past;
    [keep(rows, top), keep(columns, right), keep(rows, bottom), keep(columns, left)]
}

/// Whether nothing of `child` reaches past its own top or the left side of its column: a spacer
/// can only reach past its right and bottom edge in its place.
fn starts_within(child: &LayoutNode, layout: &Layout) -> bool {
    let [top, _, _, left] = escaping(child, layout);
    top <= 0.0 && layout.location.x - left >= 0.0
}

/// The box a spacer stands for: its height, the margin below it, and how far right and down of its
/// top left corner its content reaches.
struct Run {
    height: f32,
    below: f32,
    reach: Size<f32>,
}

impl Run {
    /// The boxes that stand for a run of children: one down to the last child that is not empty,
    /// and one for the empty children below it, whose room the column does not count as content.
    fn of(children: &[Rc<LayoutNode>], layouts: &[Layout], column: &Layout) -> [Option<Self>; 2] {
        let (Some(first), Some(last)) = (layouts.first(), layouts.last()) else {
            return [None, None];
        };
        let top = outer_top(first);
        let start = column.border.left + column.padding.left;
        let mut reach = Size::ZERO;
        let mut filled = None;
        for (index, (child, layout)) in children.iter().zip(layouts).enumerate() {
            let [_, right, bottom, _] = escaping(child, layout);
            let (width, height) = (layout.size.width + right, layout.size.height + bottom);
            if width <= 0.0 || height <= 0.0 {
                continue;
            }
            reach.width = (layout.location.x + width - start).max(reach.width);
            reach.height = (layout.location.y + height - top).max(reach.height);
            filled = Some((index, layout));
        }
        let content = filled.map(|(_, lowest)| {
            let height = lowest.location.y + lowest.size.height - top;
            Self { height, below: lowest.margin.bottom, reach }
        });
        let empty = layouts.get(filled.map_or(0, |(index, _)| index + 1)).map(|next| {
            let below = outer_bottom(last) - outer_top(next);
            Self { height: 0.0, below, reach: Size::ZERO }
        });
        [content, empty]
    }
}

/// Whether `column` scrolls, and so shares none of its children's overflow with the boxes
/// around it.
fn keeps_overflow(column: &LayoutNode) -> bool {
    let (horizontal, vertical) = overflow_axes(column);
    horizontal.contains() || vertical.contains()
}

/// The width a column's children are laid out in.
fn inner_width(column: &Layout) -> f32 {
    column.size.width
        - column.padding.left
        - column.padding.right
        - column.border.left
        - column.border.right
        - column.scrollbar_size.width
}

/// Whether a node with this style, below `parent`, lays out its children as a plain column:
/// one line from the start, no reversal, and nothing that reads a child's baseline. A spacer
/// stands for what its children reach to the right of it, so the column starts at the left.
pub(super) fn parent_fits(node: &LayoutNode, parent: ParentContext) -> bool {
    node.display == LayoutDisplay::Flex
        && node.direction == LayoutAxis::Column
        && !node.reverse
        && !node.rtl
        && !node.wrap
        && matches!(node.justify, LayoutJustify::Start | LayoutJustify::Stretch)
        && node.align != LayoutAlign::Baseline
        && node.align_self.unwrap_or(parent.align) != LayoutAlign::Baseline
        && matches!(node.position, LayoutPosition::Static | LayoutPosition::Relative)
}

/// Whether `child` keeps its size whatever its siblings are: in flow, never growing, with fixed
/// or automatic sizes and margins that take no free space.
pub(super) fn item_fits(child: &LayoutNode, parent: &LayoutNode) -> bool {
    let bounds = child.percent_bounds;
    let inset = child.inset;
    child.is_in_flow()
        && matches!(child.position, LayoutPosition::Static | LayoutPosition::Relative)
        && child.order == 0
        && [inset.top, inset.right, inset.bottom, inset.left]
            .into_iter()
            .all(|side| matches!(side, LayoutInset::Unset | LayoutInset::Auto))
        && [child.margin.top, child.margin.right, child.margin.bottom, child.margin.left]
            .into_iter()
            .all(|side| side >= 0)
        && !(child.margin_auto.top
            || child.margin_auto.right
            || child.margin_auto.bottom
            || child.margin_auto.left)
        && child.flex_grow == 0
        && [child.width, child.height, child.flex_basis]
            .into_iter()
            .all(|length| matches!(length, LayoutLength::Auto | LayoutLength::Fixed(_)))
        && bounds.min_width.is_none()
        && bounds.max_width.is_none()
        && child.min_height.is_none()
        && child.max_height.is_none()
        && child.content_sizes == LayoutContentSizes::default()
        && bounds.min_height.is_none()
        && bounds.max_height.is_none()
        && !overflow_axes(child).1.contains()
        && child.aspect_ratio.is_none()
        && child.align_self.unwrap_or(parent.align) != LayoutAlign::Baseline
}

impl LayoutTree {
    /// What `id`'s layouts were when the last solve of it finished.
    pub(crate) fn stack_view(&self, id: u64) -> Option<StackView<'_>> {
        let stack = self.entries.get(&id)?.stack.as_deref().filter(|stack| !stack.pending)?;
        let changed = match &stack.attached {
            Some(attached) if stack.epoch == self.epoch => Changed::Listed(attached),
            None if stack.epoch == self.epoch => Changed::Every,
            _ => Changed::Listed(&[]),
        };
        Some(StackView { layouts: &stack.layouts, changed, origin_whole: stack.origin_whole })
    }

    /// Decide how the children of `node` attach to the runtime tree in this solve. `kids` are all
    /// of them and `resynced` the indices this walk mirrored again, or `None` when it did not
    /// recognise any child from the last walk. `blocked` is `None` for a node without a child
    /// cache, which is never stacked.
    pub(super) fn attach_stack(
        &mut self,
        node: &LayoutNode,
        style: &Style,
        kids: &[NodeId],
        resynced: Option<&[usize]>,
        blocked: Option<bool>,
    ) -> Result<Attach, LayoutError> {
        let Some(entry) = self.entries.get(&node.id) else {
            self.note_candidate(node.id, blocked);
            return Ok(Attach::Full { forced: false });
        };
        let compact = blocked == Some(false)
            && self.no_stack == 0
            && resynced.is_some_and(|resynced| {
                resynced.len() <= MAX_ATTACHED
                    && entry.stack.as_deref().is_some_and(|stack| {
                        !stack.pending
                            && stack.layouts.len() == kids.len()
                            && entry.style == *style
                            && resynced.iter().all(|index| {
                                node.children
                                    .get(*index)
                                    .is_some_and(|child| item_fits(child, node))
                            })
                    })
            });
        if compact {
            self.attach_compact(node, kids, resynced.unwrap_or_default())?;
            return Ok(Attach::Compact);
        }
        let forced = entry.stack.as_deref().is_some_and(|stack| stack.compact.is_some());
        self.release_stack(node.id, false)?;
        self.note_candidate(node.id, blocked);
        Ok(Attach::Full { forced })
    }

    pub(super) fn note_candidate(&mut self, id: u64, blocked: Option<bool>) {
        if blocked == Some(false) && self.no_stack == 0 && stacks_enabled() {
            self.candidates.push(id);
        }
    }

    fn attach_compact(
        &mut self,
        node: &LayoutNode,
        kids: &[NodeId],
        resynced: &[usize],
    ) -> Result<(), LayoutError> {
        // Of the changed children, from the styles this walk just lowered.
        for index in resynced {
            let shrinks = node
                .children
                .get(*index)
                .and_then(|child| self.entries.get(&child.id))
                .is_some_and(|entry| may_shrink(&entry.style));
            if let Some(stack) =
                self.entries.get_mut(&node.id).and_then(|entry| entry.stack.as_deref_mut())
                && let Some(slot) = stack.shrinks.get_mut(*index)
            {
                stack.shrinkers = stack.shrinkers + usize::from(shrinks) - usize::from(*slot);
                *slot = shrinks;
            }
        }
        // A changed child may be a new runtime node; its slot must name the node attached.
        for index in resynced {
            let old = self.entries.get(&node.id).and_then(|entry| entry.kids.get(*index)).copied();
            if let (Some(new), Ok(slot)) = (kids.get(*index).copied(), u32::try_from(*index)) {
                if let Some(old) = old.filter(|old| *old != new) {
                    self.slots.remove(&u64::from(old));
                }
                self.slots.insert(u64::from(new), (node.id, slot));
            }
        }
        let Some(entry) = self.entries.get(&node.id) else { return Ok(()) };
        let Some(stack) = entry.stack.as_deref() else { return Ok(()) };
        let column = entry.node;
        let solved = *self.layout_of(column);
        // Each run of unchanged children is as tall as it was, gaps within it included.
        let starts = [0].into_iter().chain(resynced.iter().map(|index| index + 1));
        let ends = resynced.iter().copied().chain([kids.len()]);
        let runs = starts
            .zip(ends)
            .map(|(start, end)| {
                Run::of(&node.children[start..end], &stack.layouts[start..end], &solved)
            })
            .collect::<Vec<_>>();
        let mut spacers = stack.spacers.clone();
        let previous = stack.compact.clone();
        let mut list = Vec::with_capacity(runs.len() + resynced.len());
        let mut used = 0;
        let mut changed = resynced.iter().filter_map(|index| kids.get(*index));
        for boxes in runs {
            for run in boxes.into_iter().flatten() {
                list.push(self.spacer(&mut spacers, used, &run)?);
                used += 1;
            }
            list.extend(changed.next());
        }
        if previous.as_ref() != Some(&list) {
            Self::runtime(self.tree.set_children(column, &list))?;
        }
        let epoch = self.epoch;
        if let Some(stack) =
            self.entries.get_mut(&node.id).and_then(|entry| entry.stack.as_deref_mut())
        {
            stack.spacers = spacers;
            stack.compact = Some(list);
            stack.attached = Some(resynced.to_vec());
            stack.epoch = epoch;
            stack.pending = true;
        }
        Ok(())
    }

    /// The `used`th spacer of a stack, made to stand for `run`.
    fn spacer(
        &mut self,
        spacers: &mut Vec<NodeId>,
        used: usize,
        run: &Run,
    ) -> Result<NodeId, LayoutError> {
        let style = Style {
            size: Size { width: Dimension::length(0.0), height: Dimension::length(run.height) },
            margin: Rect { bottom: LengthPercentageAuto::length(run.below), ..Rect::zero() },
            align_self: Some(AlignItems::START),
            flex_grow: 0.0,
            flex_shrink: 0.0,
            ..Style::default()
        };
        // What a leaf measures beyond its size is its overflow.
        let whole = |value: f32| u32::try_from(columns(value)).unwrap_or(u32::MAX);
        let leaf = Leaf::sized(LayoutSize {
            width: whole(run.reach.width),
            height: whole(run.reach.height),
        });
        if let Some(spacer) = spacers.get(used).copied() {
            if Self::runtime(self.tree.style(spacer))? != &style {
                Self::runtime(self.tree.set_style(spacer, style))?;
            }
            if self.tree.get_node_context(spacer) != Some(&leaf) {
                Self::runtime(self.tree.set_node_context(spacer, Some(leaf)))?;
            }
            return Ok(spacer);
        }
        let spacer = Self::runtime(self.tree.new_leaf_with_context(style, leaf))?;
        spacers.push(spacer);
        Ok(spacer)
    }

    /// Give back the runtime nodes of the stack of `id`, attaching every child again when asked.
    fn release_stack(&mut self, id: u64, reattach: bool) -> Result<(), LayoutError> {
        let Some(entry) = self.entries.get_mut(&id) else { return Ok(()) };
        let Some(stack) = entry.stack.take() else { return Ok(()) };
        let (column, kids) = (entry.node, entry.kids.clone());
        self.stacked.remove(&id);
        for kid in &kids {
            self.slots.remove(&u64::from(*kid));
        }
        if reattach && stack.compact.is_some() {
            Self::runtime(self.tree.set_children(column, &kids))?;
        }
        for spacer in stack.spacers {
            Self::runtime(self.tree.remove(spacer))?;
        }
        Ok(())
    }

    /// Release the stacks a solve began and did not finish checking: its layouts may be stale.
    pub(super) fn release_unchecked_stacks(&mut self) -> Result<(), LayoutError> {
        let unchecked: Vec<u64> = self
            .stacked
            .iter()
            .copied()
            .filter(|id| {
                self.entries
                    .get(id)
                    .and_then(|entry| entry.stack.as_deref())
                    .is_some_and(|stack| stack.pending)
            })
            .collect();
        for id in unchecked {
            self.release_stack(id, true)?;
        }
        Ok(())
    }

    /// Release every stack and queue the unblocked ones to be taken again.
    pub(super) fn release_stacks(&mut self, blocked: Option<u64>) -> Result<(), LayoutError> {
        let ids: Vec<u64> = self.stacked.iter().copied().collect();
        for id in ids {
            self.release_stack(id, true)?;
            if Some(id) == blocked {
                self.block_stack(id);
            } else {
                self.candidates.push(id);
            }
        }
        Ok(())
    }

    fn block_stack(&mut self, id: u64) {
        if let Some(cache) = self.entries.get_mut(&id).and_then(|entry| entry.kid_cache.as_mut()) {
            cache.stack_blocked = true;
        }
    }

    /// Check the stacks after a solve of the whole frame and take the layouts of the columns
    /// that were solved with all their children. `false` means a stack differs from the full
    /// solve and every stack must be released; the column to block is left in `self.culprit`.
    pub(super) fn finish_stacks(&mut self) -> bool {
        let ids: Vec<u64> = self.stacked.iter().copied().collect();
        for id in ids {
            if !self.verify_stack(id) {
                self.culprit = Some(id);
                return false;
            }
        }
        for id in std::mem::take(&mut self.candidates) {
            self.capture_stack(id);
        }
        true
    }

    /// Whether the layouts of the stack of `id` still equal a full solve; updates them from the
    /// children solved this time.
    #[expect(clippy::float_cmp, reason = "whole-cell layouts compare exactly")]
    fn verify_stack(&mut self, id: u64) -> bool {
        let Some(entry) = self.entries.get(&id) else { return false };
        let Some(stack) = entry.stack.as_deref() else { return false };
        let column = *self.layout_of(entry.node);
        if inner_width(&column) != stack.inner_width {
            return false;
        }
        let (Some(source), Some(cache)) = (entry.source.as_ref(), entry.kid_cache.as_ref()) else {
            return false;
        };
        let keeps = keeps_overflow(source);
        let walked = stack.epoch == self.epoch && stack.attached.is_some();
        let mut layouts = None;
        let mut rigid = Vec::new();
        if walked {
            let mut fresh_layouts = stack.layouts.clone();
            let mut moved = 0.0;
            let mut next = 0;
            for index in stack.attached.iter().flatten().copied() {
                let Some(kid) = entry.kids.get(index) else { return false };
                let fresh = *self.tree.unrounded_layout(*kid);
                let Some(old) = fresh_layouts.get(index).copied() else { return false };
                let within = keeps
                    || cache.sources.get(index).is_some_and(|child| starts_within(child, &fresh));
                if !within || !layout_is_exact(&fresh) {
                    return false;
                }
                shift(&mut fresh_layouts, next..index, moved);
                moved += (fresh.size.height + fresh.margin.top + fresh.margin.bottom)
                    - (old.size.height + old.margin.top + old.margin.bottom);
                fresh_layouts[index] = fresh;
                next = index + 1;
            }
            let end = fresh_layouts.len();
            shift(&mut fresh_layouts, next..end, moved);
            if stack.shrinkers > 0 && !fits_without_shrinking(&fresh_layouts, &column) {
                // The spacers keep their height, so only the children solved this time could give.
                let could = stack.attached.iter().flatten().copied();
                rigid = could.filter(|index| stack.shrinks.get(*index) == Some(&true)).collect();
                let shrank = |index: &usize| {
                    cache.sources.get(*index).zip(fresh_layouts.get(*index)).is_none_or(
                        |(child, layout)| {
                            self.entries.get(&child.id).is_none_or(|entry| shrank(entry, layout))
                        },
                    )
                };
                if rigid.len() < stack.shrinkers || rigid.iter().any(shrank) {
                    return false;
                }
            }
            layouts = Some(fresh_layouts);
        }
        if let Some(stack) = self.entries.get_mut(&id).and_then(|entry| entry.stack.as_deref_mut())
        {
            if let Some(layouts) = layouts {
                stack.layouts = layouts;
            }
            for index in rigid {
                stack.shrinks[index] = false;
                stack.shrinkers -= 1;
            }
            stack.pending = false;
        }
        true
    }

    /// Take the layouts of the column `id`, solved with every child attached, when it is a stack.
    fn capture_stack(&mut self, id: u64) {
        let Some(entry) = self.entries.get(&id) else { return };
        if entry.stack.is_some() {
            return;
        }
        let (Some(source), Some(cache)) = (entry.source.as_ref(), entry.kid_cache.as_ref()) else {
            return;
        };
        if cache.keeps_from_stacking() || entry.kids.len() != cache.sources.len() {
            return;
        }
        let fits = parent_fits(source, entry.parent)
            && cache.sources.iter().all(|child| item_fits(child, source));
        let layouts: Vec<Layout> =
            entry.kids.iter().map(|kid| *self.tree.unrounded_layout(*kid)).collect();
        let column = *self.layout_of(entry.node);
        let has_room = fits_without_shrinking(&layouts, &column);
        let flexible = |child: &Rc<LayoutNode>| {
            self.entries.get(&child.id).filter(|entry| may_shrink(&entry.style))
        };
        // Where the column is too short, a child that kept its height is one that cannot give.
        let nothing_shrank =
            has_room
                || cache.sources.iter().zip(&layouts).all(|(child, layout)| {
                    flexible(child).is_none_or(|entry| !shrank(entry, layout))
                });
        let shrinks: Vec<bool> =
            cache.sources.iter().map(|child| has_room && flexible(child).is_some()).collect();
        let shrinkers = shrinks.iter().filter(|shrinks| **shrinks).count();
        let kids = entry.kids.clone();
        let stackable = fits
            && (keeps_overflow(source)
                || cache
                    .sources
                    .iter()
                    .zip(&layouts)
                    .all(|(child, layout)| starts_within(child, layout)))
            && layouts.iter().all(layout_is_exact)
            && nothing_shrank
            && layouts.windows(2).all(|pair| outer_top(&pair[1]) >= outer_bottom(&pair[0]));
        if !stackable {
            self.block_stack(id);
            return;
        }
        for (index, kid) in kids.iter().enumerate() {
            if let Ok(index) = u32::try_from(index) {
                self.slots.insert(u64::from(*kid), (id, index));
            }
        }
        self.stacked.insert(id);
        let epoch = self.epoch;
        if let Some(entry) = self.entries.get_mut(&id) {
            entry.stack = Some(Box::new(Stack {
                layouts,
                shrinks,
                shrinkers,
                inner_width: inner_width(&column),
                spacers: Vec::new(),
                attached: None,
                epoch,
                compact: None,
                pending: false,
                origin_whole: false,
            }));
        }
    }

    /// How many columns hold a stack.
    #[cfg(test)]
    pub(crate) fn stacked_columns(&self) -> usize {
        self.stacked.len()
    }

    /// Record whether the children of the column `id` were placed from a whole-cell origin.
    pub(crate) fn note_origin(&mut self, id: u64, whole: bool) {
        if let Some(stack) = self.entries.get_mut(&id).and_then(|entry| entry.stack.as_deref_mut())
        {
            stack.origin_whole = whole;
        }
    }

    /// Forget the stack of an entry about to be removed from the mirror.
    pub(super) fn forget_stack(&mut self, id: u64, entry: &mut Entry) -> Result<(), LayoutError> {
        let Some(stack) = entry.stack.take() else { return Ok(()) };
        self.stacked.remove(&id);
        for kid in &entry.kids {
            self.slots.remove(&u64::from(*kid));
        }
        for spacer in stack.spacers {
            Self::runtime(self.tree.remove(spacer))?;
        }
        Ok(())
    }
}

/// Move the layouts of `range` down by `by` cells.
fn shift(layouts: &mut [Layout], range: std::ops::Range<usize>, by: f32) {
    if by == 0.0 {
        return;
    }
    if let Some(moved) = layouts.get_mut(range) {
        for layout in moved {
            layout.location.y += by;
        }
    }
}

/// Whether an item that [`item_fits`] can get lower than it asks for: one with no height of its
/// own is as high as its content, which is also its minimum.
fn may_shrink(style: &Style) -> bool {
    style.flex_shrink > 0.0 && !style.flex_basis.is_auto()
}

/// Whether `layout` is lower than the height `entry` asks for.
fn shrank(entry: &Entry, layout: &Layout) -> bool {
    let edges = if entry.style.box_sizing == BoxSizing::ContentBox {
        (layout.padding + layout.border).sum_axes().height
    } else {
        0.0
    };
    layout.size.height < entry.style.flex_basis.value() + edges
}

/// Whether the children fill no more of the column than it holds, so none of them shrank.
fn fits_without_shrinking(layouts: &[Layout], column: &Layout) -> bool {
    let (Some(first), Some(last)) = (layouts.first(), layouts.last()) else { return true };
    let inner = column.size.height
        - column.padding.top
        - column.padding.bottom
        - column.border.top
        - column.border.bottom
        - column.scrollbar_size.height;
    outer_bottom(last) - outer_top(first) <= inner
}
