//! Mirrors inline content into the runtime tree: one measured leaf per group of inline-level
//! children, and each atomic box as a root of its own, solved before the lines that hold it.

use std::rc::Rc;
use std::sync::Arc;

use taffy::ExpandedLengthPercentageAuto;
use taffy::prelude::{
    AvailableSpace, Dimension, LengthPercentageAuto, NodeId, Position, Size, Style,
};

use super::super::helpers::{IdMap, overflow_axes};
use super::super::inline::{Atom, InlineContent, Level, Segment, level};
use super::super::limits::LayoutError;
use super::super::model::{LayoutLength, LayoutNode, LayoutOverflow, LayoutSize};
use super::super::style::{LayoutCalc, LayoutContentSize, LayoutDisplay};
use super::convert::{columns, float};
use super::measure::Measure;
use super::refine::CalcBasis;
use super::solved::Origin;
use super::{FRAME, LayoutTree, Leaf, ParentContext, SolvedBox, SyncedKids};

/// Times the lines may be solved again because a box on them had to fit their width.
const MAX_FITS: usize = 3;

/// An atomic box on the lines of a group.
#[derive(Clone, Debug)]
struct AtomKid {
    id: u64,
    shares: Shares,
    /// Its exact width when no line bounds it, and what it then takes of its line.
    natural: Option<(f32, Atom)>,
    /// The width its layout in the runtime tree is for. None for a box that was not solved as a
    /// box of this line: its parent may have laid it out until now, in another width.
    laid: Option<Room>,
    /// Which line of text in it sits on the line it is on; none when its bottom edge does.
    sits_on: Option<TextLine>,
    /// What it takes of its line now.
    atom: Atom,
}

/// The room an atomic box is solved in: without either, as much as its content asks for.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Room {
    /// The width of the line, for a box that has to fit it.
    width: Option<f32>,
    /// What the shares in its sizes refer to.
    basis: Option<Basis>,
}

/// The containing block of an atomic box.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Basis {
    width: f32,
    /// None when it follows the content.
    height: Option<f32>,
}

const NATURAL: Room = Room { width: None, basis: None };

/// The sizes of an atomic box that are shares of its containing block, with percentages in basis
/// points.
#[derive(Clone, Debug)]
struct Shares {
    calc: Option<Arc<[LayoutCalc]>>,
    size: Size<Option<u32>>,
    min: Size<Option<u32>>,
    max: Size<Option<u32>>,
}

impl Shares {
    fn of(node: &LayoutNode) -> Self {
        let bounds = node.percent_bounds;
        // A size that the content gives is no share, whatever else the node says.
        let share = |length, content: Option<LayoutContentSize>| match length {
            LayoutLength::Percent(points) if content.is_none() => Some(points),
            _ => None,
        };
        let content = node.content_sizes;
        Self {
            calc: (!node.calc.is_empty()).then(|| node.calc.clone().into()),
            size: Size {
                width: share(node.width, content.width),
                height: share(node.height, content.height),
            },
            min: Size { width: bounds.min_width, height: bounds.min_height },
            max: Size { width: bounds.max_width, height: bounds.max_height },
        }
    }

    fn any(&self) -> bool {
        self.calc.is_some()
            || [self.size, self.min, self.max]
                .iter()
                .any(|size| size.width.is_some() || size.height.is_some())
    }

    /// Write what they come to, in whole cells, into the style the box was lowered to.
    fn write(&self, style: &mut Style, basis: &CalcBasis) {
        let wide = |points| part(points, basis.containing.width).round();
        // A share of a height that follows the content is `auto`.
        let tall = |points| basis.definite.then(|| part(points, basis.containing.height).round());
        if let Some(points) = self.size.width {
            style.size.width = Dimension::length(wide(points));
        }
        if let Some(points) = self.size.height {
            style.size.height = tall(points).map_or(Dimension::auto(), Dimension::length);
        }
        for (own, bound) in [(self.min, &mut style.min_size), (self.max, &mut style.max_size)] {
            if let Some(points) = own.width {
                bound.width = LengthPercentageAuto::length(wide(points));
            }
            if let Some(points) = own.height {
                bound.height =
                    tall(points).map_or(LengthPercentageAuto::auto(), LengthPercentageAuto::length);
            }
        }
        basis.write(self.calc.as_deref().unwrap_or_default(), style);
    }
}

fn part(points: u32, whole: f32) -> f32 {
    whole * float(points) / 10_000.0
}

/// The line of a box that has the baseline of the box.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TextLine {
    /// Of a flex or grid box.
    First,
    /// Of an inline block.
    Last,
}

impl TextLine {
    fn of(node: &LayoutNode) -> Option<Self> {
        match node.display {
            LayoutDisplay::Flex | LayoutDisplay::Grid => Some(Self::First),
            _ => (overflow_axes(node) == (LayoutOverflow::Visible, LayoutOverflow::Visible))
                .then_some(Self::Last),
        }
    }
}

/// One group of inline-level children of a block container.
#[derive(Clone, Debug)]
pub(crate) struct InlineKid {
    node: NodeId,
    leaf: Leaf,
    content: Rc<InlineContent>,
    /// The children it holds, by their index in the container.
    pub(crate) children: Vec<usize>,
    atoms: Vec<AtomKid>,
}

/// The nodes at or below `child` with an entry in the runtime tree: atomic boxes, outside other
/// atomic boxes, and what is not displayed.
fn boxes_of<'a>(child: &'a Rc<LayoutNode>, out: &mut Vec<&'a Rc<LayoutNode>>) {
    match level(child) {
        Level::Atomic | Level::OutOfFlow => out.push(child),
        Level::Span => child.children.iter().for_each(|child| boxes_of(child, out)),
        Level::Block | Level::Text => {}
    }
}

impl AtomKid {
    fn of(node: &LayoutNode, known: Option<&Self>) -> Self {
        let rows = |cells: i32| u32::try_from(cells).unwrap_or(0);
        let margin = (rows(node.margin.top), rows(node.margin.bottom));
        let taken = |atom: Option<Atom>| Atom { margin, ..atom.unwrap_or_default() };
        Self {
            id: node.id,
            shares: Shares::of(node),
            natural: known
                .and_then(|known| known.natural)
                .map(|(width, atom)| (width, taken(Some(atom)))),
            laid: known.and_then(|known| known.laid),
            sits_on: TextLine::of(node),
            atom: taken(known.map(|known| known.atom)),
        }
    }

    /// The room the box has to be solved in on a line of `basis.width`.
    fn room(&self, basis: Basis) -> Room {
        let room = basis.width;
        let limit = self.shares.max.width.map_or(room, |points| part(points, room));
        let natural = self.natural.map_or(0.0, |natural| natural.0);
        Room {
            width: (natural > room.min(limit)).then_some(room),
            basis: self.shares.any().then_some(basis),
        }
    }
}

impl LayoutTree {
    /// Mirror the children of a block container that shares lines between them.
    pub(super) fn sync_segments(
        &mut self,
        node: &LayoutNode,
        segments: Vec<Segment>,
        own: ParentContext,
        depth: usize,
        visited: &mut usize,
    ) -> Result<SyncedKids, LayoutError> {
        let mut held = self.inline.remove(&node.id).unwrap_or_default().into_iter();
        let mut groups = Vec::new();
        let mut kids = Vec::with_capacity(segments.len());
        for segment in segments {
            match segment {
                Segment::Child(index) => {
                    let child = &node.children[index];
                    kids.extend(self.sync_child(child, own, depth, visited)?);
                }
                Segment::Group(children) => {
                    let group = self.sync_group(node, children, held.next(), depth, visited)?;
                    kids.push(group.node);
                    groups.push(group);
                }
            }
        }
        for stale in held {
            self.release_atoms(&stale.atoms, &[])?;
            Self::runtime(self.tree.remove(stale.node))?;
        }
        if groups.iter().any(|group| !group.atoms.is_empty()) {
            self.atom_holders.insert(node.id);
        } else {
            self.atom_holders.remove(&node.id);
        }
        self.inline.insert(node.id, groups);
        Ok(SyncedKids { kids, prior_kids: None, resynced: None, kid_cache: None })
    }

    fn sync_group(
        &mut self,
        node: &LayoutNode,
        children: Vec<usize>,
        held: Option<InlineKid>,
        depth: usize,
        visited: &mut usize,
    ) -> Result<InlineKid, LayoutError> {
        let mut boxes = Vec::new();
        for index in &children {
            boxes_of(&node.children[*index], &mut boxes);
        }
        let mut atoms: Vec<AtomKid> = Vec::with_capacity(boxes.len());
        for child in boxes {
            self.sync_apart(child, FRAME, depth, visited)?;
            if level(child) == Level::OutOfFlow {
                continue;
            }
            // Until it is solved the box keeps the size it had: an unchanged line stays.
            let known = held.iter().flat_map(|held| &held.atoms).find(|atom| atom.id == child.id);
            atoms.push(AtomKid::of(child, known));
        }
        if let Some(held) = &held {
            self.release_atoms(&held.atoms, &atoms)?;
        }
        let atom_of = |child: &LayoutNode| {
            atoms.iter().find(|atom| atom.id == child.id).map_or(Atom::default(), |atom| atom.atom)
        };
        let content = Rc::new(InlineContent::new(
            (node.inline_flow, node.rtl, self.units),
            children.iter().map(|index| &*node.children[*index]),
            &atom_of,
        ));
        let leaf = Leaf {
            id: node.id,
            generation: node.generation,
            depth: depth + 1,
            baseline: Some(0),
            intrinsic: None,
            inline: Some(Rc::clone(&content)),
            ..Leaf::sized(LayoutSize::default())
        };
        let runtime = if let Some(held) = held {
            if held.leaf != leaf {
                Self::runtime(self.tree.set_node_context(held.node, Some(leaf.clone())))?;
            }
            held.node
        } else {
            let style = Style { display: taffy::Display::Block, ..Style::default() };
            Self::runtime(self.tree.new_leaf_with_context(style, leaf.clone()))?
        };
        Ok(InlineKid { node: runtime, leaf, content, children, atoms })
    }

    /// Drop the groups of a container that has none now.
    pub(super) fn forget_inline(&mut self, id: u64) -> Result<(), LayoutError> {
        self.atom_holders.remove(&id);
        for group in self.inline.remove(&id).unwrap_or_default() {
            self.release_atoms(&group.atoms, &[])?;
            Self::runtime(self.tree.remove(group.node))?;
        }
        Ok(())
    }

    /// Give the boxes of `atoms` that are not among `kept` the style they were lowered to.
    fn release_atoms(&mut self, atoms: &[AtomKid], kept: &[AtomKid]) -> Result<(), LayoutError> {
        for atom in atoms.iter().filter(|atom| kept.iter().all(|kept| kept.id != atom.id)) {
            let Some(entry) = self.entries.get(&atom.id) else { continue };
            let (node, style) = (entry.node, entry.style.clone());
            self.set_if_changed(node, style)?;
        }
        Ok(())
    }

    /// How wide the box `atom` is where its content is as narrow as it gets; none for a box of a
    /// fixed width. Its layout is left to be solved again.
    fn least_width(
        &mut self,
        atom: &AtomKid,
        node: NodeId,
        measure: &mut Measure<'_>,
    ) -> Result<Option<f32>, LayoutError> {
        let Some(style) = self.entries.get(&atom.id).map(|entry| entry.style.clone()) else {
            return Ok(None);
        };
        if style.size.width.into_option().is_some() {
            return Ok(None);
        }
        self.set_if_changed(node, style)?;
        let space = Size { width: AvailableSpace::MinContent, height: AvailableSpace::MaxContent };
        self.solve_refined(node, space, measure)?;
        Ok(Some(self.layout_of(node).size.width))
    }

    /// Solve the box `atom`, whose runtime node is `node`, in `room`.
    fn solve_atom(
        &mut self,
        atom: &AtomKid,
        node: NodeId,
        room: Room,
        measure: &mut Measure<'_>,
    ) -> Result<(), LayoutError> {
        let Some(mut style) = self.entries.get(&atom.id).map(|entry| entry.style.clone()) else {
            return Ok(());
        };
        if let Some(Basis { width, height }) = room.basis {
            let own = self.inner_size(node);
            let containing = Size { width, height: height.unwrap_or(0.0) };
            let basis = CalcBasis {
                containing,
                area: containing,
                own_width: own.width,
                own_height: self.definite_height(node)?.then_some(own.height),
                main_is_row: None,
                basis_auto: false,
                definite: height.is_some(),
                kept_column: None,
            };
            atom.shares.write(&mut style, &basis);
        }
        self.set_if_changed(node, style)?;
        let width = room.width.map_or(AvailableSpace::MaxContent, AvailableSpace::Definite);
        self.solve_refined(node, Size { width, height: AvailableSpace::MaxContent }, measure)?;
        self.fill_maximum(node, width, measure)
    }

    /// Solve `node` again in its maximum width when that is all it got of the wider `available`:
    /// the runtime breaks the lines of its content for the room around it, not for the maximum.
    fn fill_maximum(
        &mut self,
        node: NodeId,
        available: AvailableSpace,
        measure: &mut Measure<'_>,
    ) -> Result<(), LayoutError> {
        let style = self.style_of(node)?;
        let ExpandedLengthPercentageAuto::Length(maximum) = style.max_size.width.expand() else {
            return Ok(());
        };
        if style.size.width.into_option().is_some() {
            return Ok(());
        }
        let layout = self.layout_of(node);
        let most = maximum + self.box_edges(node)?.width;
        let room = most + layout.margin.left + layout.margin.right;
        let wider = available.into_option().is_none_or(|available| available > room);
        if !wider || layout.size.width < most {
            return Ok(());
        }
        let space =
            Size { width: AvailableSpace::Definite(room), height: AvailableSpace::MaxContent };
        self.solve_refined(node, space, measure)
    }

    /// Solve `root` with the boxes on its lines: those first, at the width their content asks
    /// for, then again those a line has no room for.
    pub(super) fn solve_with_atoms(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        measure: &mut Measure<'_>,
    ) -> Result<(), LayoutError> {
        let mut holders: Vec<(usize, u64)> = self
            .atom_holders
            .iter()
            .filter_map(|id| Some((self.entries.get(id)?.depth, *id)))
            .collect();
        holders.sort_unstable();
        if !self.unfit_atoms(root, &mut holders)? {
            return self.solve_refined(root, available, measure);
        }
        // A box can hold lines with boxes of their own, which are sized first.
        for (_, id) in holders.iter().rev() {
            self.fit_atoms(*id, false, measure)?;
        }
        self.solve_refined(root, available, measure)?;
        for _ in 0..MAX_FITS {
            let mut changed = false;
            for (_, id) in &holders {
                changed |= self.fit_atoms(*id, true, measure)?;
            }
            if !changed {
                break;
            }
            self.solve_refined(root, available, measure)?;
        }
        Ok(())
    }

    /// Solve the atomic boxes on the lines of `id` that changed at their natural width, or once
    /// the lines have a width (`bounded`) those that a line of it bounds. Returns whether a size
    /// changed.
    fn fit_atoms(
        &mut self,
        id: u64,
        bounded: bool,
        measure: &mut Measure<'_>,
    ) -> Result<bool, LayoutError> {
        let mut changed = false;
        for index in 0..self.inline.get(&id).map_or(0, Vec::len) {
            let Some(group) = self.inline.get(&id).and_then(|groups| groups.get(index)) else {
                continue;
            };
            let runtime = group.node;
            // Lines in a subtree that is solved apart have no width yet.
            if group.atoms.is_empty() || (bounded && Self::runtime(self.tree.dirty(runtime))?) {
                continue;
            }
            let mut atoms = group.atoms.clone();
            let holder = self.entries.get(&id).map(|entry| entry.node);
            let height = match holder.filter(|_| atoms.iter().any(|atom| atom.shares.any())) {
                Some(holder) if self.definite_height(holder)? => {
                    Some(self.inner_size(holder).height)
                }
                _ => None,
            };
            let basis = Basis { width: self.layout_of(runtime).size.width, height };
            for atom in &mut atoms {
                let Some(node) = self.entries.get(&atom.id).map(|entry| entry.node) else {
                    continue;
                };
                if Self::runtime(self.tree.dirty(node))? {
                    atom.laid = None;
                    if !bounded {
                        atom.natural = None;
                    }
                }
                let wanted = if bounded { atom.room(basis) } else { NATURAL };
                if atom.laid == Some(wanted) && wanted == NATURAL
                    || !bounded && atom.natural.is_some()
                {
                    continue;
                }
                let least = if bounded { None } else { self.least_width(atom, node, measure)? };
                if atom.laid != Some(wanted) || least.is_some() {
                    self.solve_atom(atom, node, wanted, measure)?;
                    atom.laid = Some(wanted);
                }
                let size = self.layout_of(node).size;
                let whole = |cells: f32| u32::try_from(columns(cells.ceil())).unwrap_or(u32::MAX);
                atom.atom.size =
                    LayoutSize { width: whole(size.width), height: whole(size.height) };
                if !bounded {
                    atom.atom.most = atom.atom.size.width;
                    atom.atom.least = whole(least.unwrap_or(size.width)).min(atom.atom.most);
                }
                let end = match atom.sits_on {
                    Some(line) => self.text_end(node, line)?.map(|end| (end - 0.5).ceil()),
                    None => None,
                };
                atom.atom.below = end.map_or(0, |end| whole((size.height - end).max(0.0)));
                if wanted == NATURAL {
                    atom.natural = Some((size.width, atom.atom));
                }
            }
            changed |= self.take_atoms(id, index, atoms)?;
        }
        Ok(changed)
    }

    /// Give the lines of a group of `id` their boxes as they are now. Returns whether one takes
    /// other room than before.
    fn take_atoms(
        &mut self,
        id: u64,
        index: usize,
        atoms: Vec<AtomKid>,
    ) -> Result<bool, LayoutError> {
        let Some(group) = self.inline.get_mut(&id).and_then(|groups| groups.get_mut(index)) else {
            return Ok(false);
        };
        let sized = atoms.iter().zip(&group.atoms).any(|(new, old)| new.atom != old.atom);
        group.atoms = atoms;
        if sized {
            let found =
                |id: u64| group.atoms.iter().find(|atom| atom.id == id).map(|atom| atom.atom);
            group.content = Rc::new(group.content.with_atoms(&found));
            group.leaf.inline = Some(Rc::clone(&group.content));
            let (node, leaf) = (group.node, group.leaf.clone());
            Self::runtime(self.tree.set_node_context(node, Some(leaf)))?;
        }
        Ok(sized)
    }

    /// Give the boxes that had to fit their line in the last solve the room they ask for again,
    /// when `root` has to be solved anew: a line can be as wide as what is on it, and would
    /// otherwise stay as narrow as its boxes were made then. Returns whether it has to be: where a
    /// box and its line never agree, fitting them once more would end at another of their sizes. For
    /// the same reason `holders` keeps only those that are laid out with `root`.
    fn unfit_atoms(
        &mut self,
        root: NodeId,
        holders: &mut Vec<(usize, u64)>,
    ) -> Result<bool, LayoutError> {
        let mut stale = Self::runtime(self.tree.dirty(root))?;
        // The container whose lines hold each box.
        let mut holder_of = IdMap::default();
        let mut on_line = IdMap::default();
        for (_, id) in holders.iter() {
            for group in self.inline_groups(*id) {
                for atom in &group.atoms {
                    let Some(entry) = self.entries.get(&atom.id) else { continue };
                    stale |= Self::runtime(self.tree.dirty(entry.node))?;
                    holder_of.insert(u64::from(entry.node), *id);
                    on_line.insert(u64::from(entry.node), atom.id);
                }
            }
        }
        self.on_line = on_line;
        if !stale {
            return Ok(false);
        }
        holders.retain(|(_, id)| self.is_solved_with(*id, root, &holder_of));
        for (_, id) in holders.iter() {
            for index in 0..self.inline_groups(*id).len() {
                let group = &self.inline_groups(*id)[index];
                if group.atoms.iter().all(|atom| atom.laid == Some(NATURAL)) {
                    continue;
                }
                let mut atoms = group.atoms.clone();
                for atom in &mut atoms {
                    atom.atom = atom.natural.map_or(atom.atom, |natural| natural.1);
                }
                self.take_atoms(*id, index, atoms)?;
            }
        }
        Ok(true)
    }

    /// Whether the lines of `id` are laid out when `root` is, on their own or in boxes on lines.
    fn is_solved_with(&self, id: u64, root: NodeId, holder_of: &IdMap<u64, u64>) -> bool {
        let mut at = self.entries.get(&id).map(|entry| entry.node);
        while let Some(node) = at {
            if node == root {
                return true;
            }
            at = self.parent_of(node).or_else(|| {
                let holder = holder_of.get(&u64::from(node))?;
                self.entries.get(holder).map(|entry| entry.node)
            });
        }
        false
    }

    /// Rows from the top of the border box of `node` to the end of its first or last line of text.
    fn text_end(&self, node: NodeId, line: TextLine) -> Result<Option<f32>, LayoutError> {
        let layout = self.layout_of(node);
        if layout.size.height <= 0.0 {
            return Ok(None);
        }
        if let Some(leaf) = self.tree.get_node_context(node) {
            let top = layout.border.top + layout.padding.top;
            let bottom = layout.size.height - layout.border.bottom - layout.padding.bottom;
            let lines =
                leaf.inline.as_ref().map(|content| content.lines(whole_columns(layout.size.width)));
            return Ok(match (lines, line) {
                (Some(lines), TextLine::First) => lines.first().map(|line| top + float(line.above)),
                (Some(lines), TextLine::Last) => {
                    lines.last().map(|line| bottom - float(line.below))
                }
                (None, _) if leaf.text.is_none() && leaf.baseline.is_none() => None,
                (None, TextLine::First) => {
                    let rows = leaf.text.as_ref().map_or(1, |text| text.size.max(1));
                    Some(top + float(rows * self.units.rows))
                }
                (None, TextLine::Last) => Some(bottom),
            });
        }
        let mut found = None;
        for child in Self::runtime(self.tree.children(node))? {
            if Self::runtime(self.tree.style(child))?.position == Position::Absolute {
                continue;
            }
            if let Some(end) = self.text_end(child, line)? {
                found = Some(self.layout_of(child).location.y + end);
                if line == TextLine::First {
                    break;
                }
            }
        }
        Ok(found)
    }

    /// The groups of inline-level children of `id`.
    pub(crate) fn inline_groups(&self, id: u64) -> &[InlineKid] {
        self.inline.get(&id).map_or(&[], Vec::as_slice)
    }

    /// The solved box of a group of `container`, whose border box sits at `origin`, with its
    /// content and the whole columns its lines were made for.
    pub(crate) fn solved_group(
        &self,
        container: u64,
        group: &InlineKid,
        origin: Origin,
    ) -> Result<(SolvedBox, Rc<InlineContent>, usize), LayoutError> {
        let layout = self.layout_of(group.node);
        let solved = Self::box_of(layout, origin, Some(self.layout_by_id(container)?));
        Ok((solved, Rc::clone(&group.content), whole_columns(layout.size.width)))
    }
}

/// The whole cells of a width: rounding a box's two edges can leave it one cell narrower than
/// it was solved, and a line made for more would lose its end.
pub(super) fn whole_columns(width: f32) -> usize {
    columns((width + 0.01).floor())
}
