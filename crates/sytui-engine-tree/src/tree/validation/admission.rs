//! Admission of retained tree values: overlay owners, property and text limits and tree invariants.

use std::collections::BTreeSet;

use sytui_protocol::{PropertyValue, ProtocolError};

use super::{EngineError, EngineResult, EngineState, NodeId, NodeKind};
use crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID;
use crate::{LayoutError, LayoutOverlay, VisitStage, count_visits};

impl EngineState {
    pub(in super::super) fn validate_overlay_owners(
        &self,
        overlays: &[LayoutOverlay],
    ) -> Result<(), LayoutError> {
        for overlay in overlays {
            // A solve leaves out a placed overlay whose owner has no layout.
            if matches!(overlay.geometry, crate::LayoutOverlayGeometry::Placed { .. }) {
                continue;
            }
            if overlay.owner_id == SYNTHETIC_LAYOUT_ROOT_ID {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    "overlay owner cannot be the synthetic layout root",
                ));
            }
            let owner_id = NodeId::new(overlay.owner_id).map_err(|_| {
                LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} is not a valid retained node", overlay.owner_id),
                )
            })?;
            if !self.nodes.contains_key(&owner_id) {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} does not exist", overlay.owner_id),
                ));
            }
            if self.detached.contains(&owner_id) {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} is detached from the layout tree", overlay.owner_id),
                ));
            }
        }
        Ok(())
    }

    pub(in super::super) fn ensure_property_limit(
        &self,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<()> {
        let (value_text_bytes, value_media_bytes) = match value {
            PropertyValue::Bool(_)
            | PropertyValue::Integer(_)
            | PropertyValue::Gradient(_)
            | PropertyValue::Shadow(_) => (0, 0),
            PropertyValue::Text(text) => (text.len(), 0),
            PropertyValue::Bytes(bytes) => (0, bytes.len()),
        };
        let total = name
            .len()
            .checked_add(value_text_bytes)
            .ok_or_else(|| EngineError::invalid_input("retained property size overflow"))?;
        if total > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained property limit exceeded"));
        }
        if value_media_bytes > usize::try_from(self.limits.max_media_bytes()).unwrap_or(usize::MAX)
        {
            return Err(EngineError::invalid_input("retained media property limit exceeded"));
        }
        Ok(())
    }

    pub(in super::super) fn ensure_text_limit(&self, text: &str) -> EngineResult<()> {
        if text.len() > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        Ok(())
    }

    pub(in super::super) fn validate_invariants(&self) -> EngineResult<()> {
        count_visits(VisitStage::Invariants, self.nodes.len());
        self.validate_cell_fallbacks()?;
        self.validate_media_residency()?;
        let mut reachable = BTreeSet::new();
        for root in &self.roots {
            let root_node = self
                .nodes
                .get(root)
                .ok_or_else(|| EngineError::internal("retained root disappeared"))?;
            if root_node.parent.is_some() || root_node.kind != NodeKind::Root {
                return Err(EngineError::internal("retained root invariant is broken"));
            }
            self.walk_reachable(*root, &mut reachable)?;
            self.validate_depth(*root, 1)?;
        }
        for detached in &self.detached {
            let detached_node = self
                .nodes
                .get(detached)
                .ok_or_else(|| EngineError::internal("retained detached node disappeared"))?;
            if detached_node.parent.is_some() || detached_node.kind == NodeKind::Root {
                return Err(EngineError::internal("retained detached invariant is broken"));
            }
            self.walk_reachable(*detached, &mut reachable)?;
            self.validate_depth(*detached, 1)?;
        }
        if self.nodes.values().any(|node| {
            node.parent.is_none()
                && !self.roots.contains(&node.handle.node())
                && !self.detached.contains(&node.handle.node())
        }) {
            return Err(EngineError::internal("retained top-level node is not indexed"));
        }
        if reachable.len() != self.nodes.len() {
            return Err(EngineError::internal("retained tree contains an unreachable node"));
        }
        Ok(())
    }

    pub(in super::super) fn validate_depth(&self, id: NodeId, depth: usize) -> EngineResult<()> {
        if depth > usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::internal("retained tree nesting depth exceeded"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.validate_depth(*child, depth.saturating_add(1))?;
        }
        Ok(())
    }
}

pub(in super::super) fn protocol_error(error: sytui_protocol::RevisionError) -> EngineError {
    EngineError::invalid_input(ProtocolError::from(error).to_string())
}
