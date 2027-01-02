//! Host properties of rich media nodes.
//!
//! A cell fallback is a single direct View child, display-only, that cannot contain another
//! fallback or an overlay.

use crate::{EngineError, EngineState, NodeKind};
use std::collections::BTreeMap;
use sytui_protocol::{NodeId, PropertyValue};

/// Property holding the cell-fallback text of a rich media node.
pub const CELL_FALLBACK: &str = "cellFallback";
/// Property holding the image source bytes.
pub const IMAGE_SOURCE: &str = "image.source";
/// Property holding the image alternative text.
pub const IMAGE_ALT: &str = "image.alt";
/// Property holding the image fit mode.
pub const IMAGE_FIT: &str = "image.fit";
/// Property holding the image crop rectangle.
pub const IMAGE_CROP: &str = "image.crop";
/// Property holding the image rendering mode (`pixelated` or smooth).
pub const IMAGE_RENDERING: &str = "image.rendering";
/// Property holding the canvas path records.
pub const CANVAS_PATHS: &str = "canvas.paths";
/// Property holding the canvas alternative text.
pub const CANVAS_ALT: &str = "canvas.alt";
/// Property holding the canvas fit mode: `fill` (default) or `contain`.
pub const CANVAS_FIT: &str = "canvas.fit";
/// Property holding the icon name.
pub const ICON_NAME: &str = "icon.name";
/// Property holding the icon glyph.
pub const ICON_GLYPH: &str = "icon.glyph";
/// Property holding the icon accessible label.
pub const ICON_LABEL: &str = "icon.label";

/// Maximum binary media property bytes one retained tree may hold across all nodes.
pub const MAX_RETAINED_MEDIA_BYTES: usize = 32 * 1024 * 1024;

/// Whether these retained host properties mark a cell-fallback container.
#[must_use]
pub fn is_cell_fallback(properties: &BTreeMap<String, PropertyValue>) -> bool {
    matches!(properties.get(CELL_FALLBACK), Some(PropertyValue::Bool(true)))
}

/// Cell-fallback containers of one retained tree, and the parents that own one.
///
/// Built once per frame (or validation) pass; trees without fallbacks, the
/// common case, answer every query without walking ancestors.
#[derive(Debug, Default)]
pub(crate) struct CellFallbackIndex {
    fallbacks: std::collections::BTreeSet<NodeId>,
    parents: std::collections::BTreeSet<NodeId>,
}

impl CellFallbackIndex {
    /// The nearest fallback container at or above `id`.
    pub(crate) fn ancestor(&self, state: &EngineState, id: NodeId) -> Option<NodeId> {
        if self.fallbacks.is_empty() {
            return None;
        }
        let mut current = Some(id);
        while let Some(id) = current {
            if self.fallbacks.contains(&id) {
                return Some(id);
            }
            current = state.nodes.get(&id)?.parent;
        }
        None
    }

    /// Whether `id` sits under a parent that owns a fallback and is not that fallback itself.
    pub(crate) fn replaced_child(&self, state: &EngineState, id: NodeId) -> bool {
        if self.fallbacks.is_empty() {
            return false;
        }
        let mut current = id;
        while let Some(parent) = state.nodes.get(&current).and_then(|node| node.parent) {
            if self.parents.contains(&parent) {
                return !self.fallbacks.contains(&current);
            }
            current = parent;
        }
        false
    }
}

impl EngineState {
    pub(crate) fn cell_fallback_ancestor(&self, id: NodeId) -> Option<NodeId> {
        let mut current = Some(id);
        while let Some(id) = current {
            let node = self.nodes.get(&id)?;
            if is_cell_fallback(&node.properties) {
                return Some(id);
            }
            current = node.parent;
        }
        None
    }

    /// Whether any node is a cell-fallback container.
    pub(crate) fn has_cell_fallback_node(&self) -> bool {
        self.nodes.cell_fallbacks().next().is_some()
    }

    /// Whether any node is a picture or a canvas, which cells draw as blocks.
    pub(crate) fn has_picture_node(&self) -> bool {
        self.nodes.values().any(|node| {
            [IMAGE_SOURCE, CANVAS_PATHS].iter().any(|name| node.properties.contains_key(*name))
        })
    }

    pub(crate) fn has_cell_fallback(&self, id: NodeId) -> bool {
        self.nodes.get(&id).is_some_and(|node| {
            node.children.iter().any(|child| {
                self.nodes.get(child).is_some_and(|node| is_cell_fallback(&node.properties))
            })
        })
    }

    /// Index every cell-fallback container once so per-node queries avoid rescanning siblings.
    pub(crate) fn cell_fallback_index(&self) -> CellFallbackIndex {
        let mut index = CellFallbackIndex::default();
        for node in self.nodes.cell_fallbacks() {
            index.fallbacks.insert(node.handle.node());
            index.parents.extend(node.parent);
        }
        index
    }

    /// Whether the raster layer draws the content a fallback container replaces:
    /// its parent, or a rich-media node anywhere under that parent outside the
    /// fallback subtree. `covered` holds the node ids the raster layer owns.
    pub(crate) fn cell_fallback_owned(
        &self,
        fallback: NodeId,
        covered: &std::collections::BTreeSet<u64>,
    ) -> bool {
        let Some(parent) = self.nodes.get(&fallback).and_then(|node| node.parent) else {
            return false;
        };
        let mut pending = vec![parent];
        while let Some(id) = pending.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            let rich = [IMAGE_SOURCE, CANVAS_PATHS, ICON_NAME]
                .iter()
                .any(|name| node.properties.contains_key(*name));
            if covered.contains(&id.get()) && (id == parent || rich) {
                return true;
            }
            pending.extend(node.children.iter().filter(|child| **child != fallback));
        }
        false
    }

    /// Refuse a candidate whose binary media properties exceed the retained residency bound.
    pub(crate) fn validate_media_residency(&self) -> Result<(), EngineError> {
        let mut total = 0_usize;
        for node in self.nodes.values() {
            for value in node.properties.values() {
                if let PropertyValue::Bytes(bytes) = value {
                    total = total.saturating_add(bytes.len());
                }
            }
        }
        if total > MAX_RETAINED_MEDIA_BYTES {
            return Err(EngineError::invalid_input("retained media property residency exceeded"));
        }
        Ok(())
    }

    pub(crate) fn validate_cell_fallbacks(&self) -> Result<(), EngineError> {
        let index = self.cell_fallback_index();
        for node in self.nodes.values() {
            if let Some(marker) = node.properties.get(CELL_FALLBACK)
                && !matches!(marker, PropertyValue::Bool(_))
            {
                return Err(EngineError::invalid_input("cellFallback must be boolean"));
            }
            if is_cell_fallback(&node.properties) {
                if node.kind != NodeKind::View || node.parent.is_none() {
                    return Err(EngineError::invalid_input("cellFallback must mark a child View"));
                }
                if node.parent.and_then(|id| index.ancestor(self, id)).is_some() {
                    return Err(EngineError::invalid_input("cellFallback subtrees cannot nest"));
                }
            }
            if index.ancestor(self, node.handle.node()).is_some()
                && matches!(node.properties.get("overlay"), Some(PropertyValue::Bool(true)))
            {
                return Err(EngineError::invalid_input(
                    "cellFallback subtrees cannot contain overlays",
                ));
            }
            if node
                .children
                .iter()
                .filter(|id| {
                    self.nodes.get(id).is_some_and(|child| is_cell_fallback(&child.properties))
                })
                .count()
                > 1
            {
                return Err(EngineError::invalid_input(
                    "a parent may have at most one cellFallback container",
                ));
            }
        }
        Ok(())
    }
}
