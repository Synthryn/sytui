use std::{fmt, slice::Iter};

use super::super::super::text::NativeTextSource;
use super::{PaintList, PaintNode};

impl PaintList {
    /// Return an iterator over canonical preorder paint order.
    ///
    /// Cell and graphics lowerers should consume this iterator rather than
    /// inventing a backend-specific traversal.
    #[must_use]
    pub fn iter(&self) -> PaintNodeIter<'_> {
        PaintNodeIter { pending: vec![self.nodes.iter()], max_depth: self.limits.max_depth }
    }

    /// Alias for iter.
    #[must_use]
    pub fn ordered(&self) -> PaintNodeIter<'_> {
        self.iter()
    }

    /// Return structural enter/exit events in canonical preorder.
    ///
    /// Each node receives one unique source order on entry. Depth is zero for
    /// a top-level node and increases by one for each child wrapper.
    #[must_use]
    pub fn events(&self) -> PaintEventIter<'_> {
        PaintEventIter {
            roots: self.nodes.iter(),
            stack: Vec::new(),
            next_source_order: 0,
            max_depth: self.limits.max_depth,
        }
    }

    /// Alias for events.
    #[must_use]
    pub fn traverse(&self) -> PaintEventIter<'_> {
        self.events()
    }

    /// Return native-text sources in canonical preorder.
    ///
    /// The source is retained separately from native glyphs and any raster
    /// output, so a framework command can copy or search text without
    /// inspecting rendered pixels.  Anchors without semantic metadata are
    /// omitted rather than represented by display-only text.
    #[must_use = "iterate the retained native text sources"]
    pub fn native_text_sources(&self) -> impl Iterator<Item = (usize, &NativeTextSource)> + '_ {
        self.events().filter_map(|event| match event {
            PaintTraversalEvent::Enter {
                node: PaintNode::NativeTextAnchor(anchor),
                source_order,
                ..
            } => anchor.source().map(|source| (source_order, source)),
            PaintTraversalEvent::Enter { .. } | PaintTraversalEvent::Exit { .. } => None,
        })
    }

    /// Resolve copy-command text for one canonical source order.
    #[must_use]
    pub fn copy_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.copy())
    }

    /// Resolve search-index text for one canonical source order.
    #[must_use]
    pub fn search_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.search())
    }
}

/// Bounded preorder iterator for one paint list.
pub struct PaintNodeIter<'a> {
    pending: Vec<Iter<'a, PaintNode>>,
    max_depth: usize,
}

impl<'a> Iterator for PaintNodeIter<'a> {
    type Item = &'a PaintNode;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let iterator = self.pending.last_mut()?;
            let Some(node) = iterator.next() else {
                self.pending.pop();
                continue;
            };
            if !node.children().is_empty() && self.pending.len() < self.max_depth {
                self.pending.push(node.children().iter());
            }
            return Some(node);
        }
    }
}

/// Structural paint traversal event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintTraversalEvent<'a> {
    /// A node is entered before any children are visited.
    Enter {
        /// Node being entered.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order.
        source_order: usize,
    },
    /// A node is exited after all children are visited.
    Exit {
        /// Node being exited.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order shared with entry.
        source_order: usize,
    },
}

impl<'a> PaintTraversalEvent<'a> {
    /// Return the referenced node.
    #[must_use]
    pub const fn node(self) -> &'a PaintNode {
        match self {
            Self::Enter { node, .. } | Self::Exit { node, .. } => node,
        }
    }

    /// Return the canonical zero-based depth.
    #[must_use]
    pub const fn depth(self) -> usize {
        match self {
            Self::Enter { depth, .. } | Self::Exit { depth, .. } => depth,
        }
    }

    /// Return the unique source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        match self {
            Self::Enter { source_order, .. } | Self::Exit { source_order, .. } => source_order,
        }
    }

    /// Return whether this is an enter event.
    #[must_use]
    pub const fn is_enter(self) -> bool {
        matches!(self, Self::Enter { .. })
    }

    /// Return whether this is an exit event.
    #[must_use]
    pub const fn is_exit(self) -> bool {
        matches!(self, Self::Exit { .. })
    }
}

struct PaintEventFrame<'a> {
    node: &'a PaintNode,
    children: Iter<'a, PaintNode>,
    depth: usize,
    source_order: usize,
    entered: bool,
}

/// Bounded structural enter/exit iterator.
pub struct PaintEventIter<'a> {
    roots: Iter<'a, PaintNode>,
    stack: Vec<PaintEventFrame<'a>>,
    next_source_order: usize,
    max_depth: usize,
}

impl<'a> Iterator for PaintEventIter<'a> {
    type Item = PaintTraversalEvent<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.stack.is_empty() {
                let node = self.roots.next()?;
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node,
                    children: node.children().iter(),
                    depth: 0,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let stack_depth = self.stack.len();
            let child = {
                let frame = self.stack.last_mut()?;
                if !frame.entered {
                    frame.entered = true;
                    return Some(PaintTraversalEvent::Enter {
                        node: frame.node,
                        depth: frame.depth,
                        source_order: frame.source_order,
                    });
                }
                if stack_depth < self.max_depth {
                    frame.children.next()
                } else {
                    while frame.children.next().is_some() {}
                    None
                }
            };
            if let Some(child) = child {
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node: child,
                    children: child.children().iter(),
                    depth: stack_depth,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let frame = self.stack.pop()?;
            return Some(PaintTraversalEvent::Exit {
                node: frame.node,
                depth: frame.depth,
                source_order: frame.source_order,
            });
        }
    }
}

impl fmt::Debug for PaintEventIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PaintEventIter")
            .field("next_source_order", &self.next_source_order)
            .field("max_depth", &self.max_depth)
            .finish()
    }
}

impl fmt::Debug for PaintNodeIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PaintNodeIter").field("max_depth", &self.max_depth).finish()
    }
}
