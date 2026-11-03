//! Host-property contract for backend-neutral rich media.
//!
//! A fallback is a single direct View child. Fallbacks cannot contain another
//! fallback or an overlay. They share the ordinary retained node/depth limits.
//! Their entire subtree is display-only: no input, focus, or semantic authority.

use crate::{EngineError, EngineState, NodeKind};
use std::collections::BTreeMap;
use sytui_protocol::{NodeId, PropertyValue};

pub const CELL_FALLBACK: &str = "cellFallback";
pub const IMAGE_SOURCE: &str = "image.source";
pub const IMAGE_ALT: &str = "image.alt";
pub const IMAGE_FIT: &str = "image.fit";
pub const IMAGE_CROP: &str = "image.crop";
pub const CANVAS_PATHS: &str = "canvas.paths";
pub const CANVAS_ALT: &str = "canvas.alt";
pub const ICON_NAME: &str = "icon.name";
pub const ICON_GLYPH: &str = "icon.glyph";
pub const ICON_NERD_FONT: &str = "icon.nerdFont";
pub const ICON_LABEL: &str = "icon.label";

/// Maximum binary media property bytes one retained tree may hold across all nodes.
pub const MAX_RETAINED_MEDIA_BYTES: usize = 32 * 1024 * 1024;

/// Whether these retained host properties mark a cell-fallback container.
pub fn is_cell_fallback(properties: &BTreeMap<String, PropertyValue>) -> bool {
    matches!(properties.get(CELL_FALLBACK), Some(PropertyValue::Bool(true)))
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

    pub(crate) fn has_cell_fallback(&self, id: NodeId) -> bool {
        self.nodes.get(&id).is_some_and(|node| {
            node.children.iter().any(|child| {
                self.nodes.get(child).is_some_and(|node| is_cell_fallback(&node.properties))
            })
        })
    }

    pub(crate) fn cell_replaced_child(&self, id: NodeId) -> bool {
        let mut current = id;
        while let Some(parent) = self.nodes.get(&current).and_then(|node| node.parent) {
            if self.has_cell_fallback(parent) {
                return !self
                    .nodes
                    .get(&current)
                    .is_some_and(|node| is_cell_fallback(&node.properties));
            }
            current = parent;
        }
        false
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
        for node in self.nodes.values() {
            if let Some(marker) = node.properties.get(CELL_FALLBACK) {
                if !matches!(marker, PropertyValue::Bool(_)) {
                    return Err(EngineError::invalid_input("cellFallback must be boolean"));
                }
            }
            if is_cell_fallback(&node.properties) {
                if node.kind != NodeKind::View || node.parent.is_none() {
                    return Err(EngineError::invalid_input("cellFallback must mark a child View"));
                }
                if node.parent.and_then(|id| self.cell_fallback_ancestor(id)).is_some() {
                    return Err(EngineError::invalid_input("cellFallback subtrees cannot nest"));
                }
            }
            if self.cell_fallback_ancestor(node.handle.node()).is_some()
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
