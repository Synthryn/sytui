//! Where each node of a solved request is, in its tree and among the placements, and how the
//! children of a node pair with those it had before.

use std::ops::Range;
use std::rc::Rc;

use super::helpers::IdMap;
use super::limits::LayoutError;
use super::model::LayoutNode;
use super::placements::items::Items;

/// Where a node is.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct NodePlace {
    generation: u64,
    /// Its parent; none for the root.
    parent: Option<u64>,
    /// Its index among the children of its parent.
    index: usize,
    /// The placements of its subtree, which follow each other in preorder.
    start: usize,
    end: usize,
}

/// Where every node of one request is.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct NodePlaces(IdMap<u64, NodePlace>);

impl NodePlaces {
    /// The places in the tree of `root`, which solved to `placements`.
    pub(crate) fn of(root: &LayoutNode, placements: &Items) -> Result<Self, LayoutError> {
        let mut places = Self::default();
        places.place(None, root, (None, 0), (placements, 0))?;
        Ok(places)
    }

    /// Takes over the tree of `root`, which differs from that of `previous` by the nodes of
    /// `departed`, which left it, and by nodes that are new in it.
    pub(crate) fn follow(
        &mut self,
        previous: &LayoutNode,
        root: &LayoutNode,
        departed: &[(u64, u64)],
        placements: &Items,
    ) -> Result<(), LayoutError> {
        for (id, _) in departed {
            self.0.remove(id);
        }
        self.place(Some(previous), root, (None, 0), (placements, 0)).map(|_| ())
    }

    /// Places `node` and what is in it, its first placement being at `start`; returns the end.
    fn place(
        &mut self,
        previous: Option<&LayoutNode>,
        node: &LayoutNode,
        (parent, index): (Option<u64>, usize),
        (placements, start): (&Items, usize),
    ) -> Result<usize, LayoutError> {
        let held = self.0.get(&node.id).copied();
        let unchanged = previous.is_some_and(|previous| std::ptr::eq(previous, node));
        let end = if let Some(held) = held.filter(|held| unchanged && held.start == start) {
            held.end
        } else {
            let placement = placements
                .get(start)
                .ok_or_else(|| LayoutError::invalid("layout placement range is incomplete"))?;
            if placement.id != node.id || placement.is_overlay {
                return Err(LayoutError::invalid(
                    "layout placement order is not retained preorder",
                ));
            }
            let pairs = previous.map(|previous| ChildPairs::of(previous, node));
            let mut end = start + 1;
            for (index, child) in node.children.iter().enumerate() {
                let previous = pairs.as_ref().and_then(|pairs| pairs.previous(index));
                end = self.place(previous, child, (Some(node.id), index), (placements, end))?;
            }
            end
        };
        let place = NodePlace { generation: node.generation, parent, index, start, end };
        if held != Some(place) {
            self.0.insert(node.id, place);
            if previous.is_none() && held.is_some() {
                return Err(LayoutError::invalid("layout node path identity is duplicated"));
            }
        }
        Ok(end)
    }

    pub(crate) fn contains(&self, id: u64) -> bool {
        self.0.contains_key(&id)
    }

    /// The positions of the placements of `id` and what is in it.
    pub(crate) fn range(&self, id: u64) -> Option<Range<usize>> {
        self.0.get(&id).map(|place| place.start..place.end)
    }

    /// The node `id` in the tree of `root`, which these places were taken from or which has the
    /// same nodes at the same places.
    pub(crate) fn node<'node>(
        &self,
        root: &'node LayoutNode,
        (id, generation): (u64, u64),
    ) -> Option<&'node LayoutNode> {
        let place = self.0.get(&id).filter(|place| place.generation == generation)?;
        self.at(root, place)
    }

    /// The node `id` in the tree of `root`, whatever its generation.
    pub(crate) fn find<'node>(
        &self,
        root: &'node LayoutNode,
        id: u64,
    ) -> Option<&'node LayoutNode> {
        self.at(root, self.0.get(&id)?)
    }

    /// The same as [`Self::node`], to be changed.
    pub(crate) fn node_mut<'node>(
        &self,
        root: &'node mut LayoutNode,
        (id, generation): (u64, u64),
    ) -> Option<&'node mut LayoutNode> {
        let mut way = Vec::new();
        let mut place = self.0.get(&id).filter(|place| place.generation == generation)?;
        while let Some(parent) = place.parent {
            way.push(place.index);
            place = self.0.get(&parent)?;
        }
        let down = |node: &'node mut LayoutNode, index: &usize| {
            node.children.get_mut(*index).map(Rc::make_mut)
        };
        way.iter().rev().try_fold(root, down)
    }

    fn at<'node>(&self, root: &'node LayoutNode, place: &NodePlace) -> Option<&'node LayoutNode> {
        match place.parent {
            None => Some(root),
            Some(parent) => {
                self.at(root, self.0.get(&parent)?)?.children.get(place.index).map(|child| &**child)
            }
        }
    }
}

/// How the children of a node pair with those it had in the previous request: those before and
/// after the first and the last that came or went.
pub(crate) struct ChildPairs<'previous> {
    previous: &'previous [Rc<LayoutNode>],
    head: usize,
    tail: usize,
    len: usize,
}

impl<'previous> ChildPairs<'previous> {
    pub(crate) fn of(previous: &'previous LayoutNode, node: &LayoutNode) -> Self {
        let (previous, children) = (previous.children.as_slice(), node.children.as_slice());
        let same = |(left, right): &(&Rc<LayoutNode>, &Rc<LayoutNode>)| {
            Rc::ptr_eq(left, right) || (left.id, left.generation) == (right.id, right.generation)
        };
        let head = previous.iter().zip(children).take_while(same).count();
        let rest = previous[head..].iter().rev().zip(children[head..].iter().rev());
        let tail = rest.take_while(same).count();
        Self { previous, head, tail, len: children.len() }
    }

    /// What the child at `index` was; none for one that came.
    pub(crate) fn previous(&self, index: usize) -> Option<&'previous LayoutNode> {
        let index = if index < self.head {
            index
        } else if index < self.len && index >= self.len - self.tail {
            index + self.previous.len() - self.len
        } else {
            return None;
        };
        self.previous.get(index).map(|child| &**child)
    }

    /// The children that went.
    pub(crate) fn departed(&self) -> &'previous [Rc<LayoutNode>] {
        &self.previous[self.head..self.previous.len() - self.tail]
    }

    /// Whether no child came or went.
    pub(crate) const fn is_same(&self) -> bool {
        self.head == self.len && self.head == self.previous.len()
    }
}
