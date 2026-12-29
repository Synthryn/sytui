//! Style authoring packets on the engine state: application, budgets and mode checks.

use std::collections::BTreeMap;

use sytui_protocol::{HostHandle, NodeGeneration, NodeId, OwnedStyleAuthoring, SessionId};

use super::mutation::HitStyles;
use super::{EngineState, STYLE_CLASS_DIRTY_FLAGS};
use crate::{DirtyFlags, EngineError, EngineResult, RichStyleBudget, StyleAuthoringContext};
use crate::{StyleAuthoringNode, StyleAuthoringTheme};

impl EngineState {
    pub(super) fn set_style_authoring(
        &mut self,
        handle: HostHandle,
        source: Option<&OwnedStyleAuthoring>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let owner = budget.as_deref_mut().ok_or_else(missing_budget)?;
        let node = self.node_mut(id).ok_or_else(missing_node)?;
        let Some(source) = source else {
            let Some(authoring) = node.authoring.as_ref() else {
                return Ok(false);
            };
            let bytes = authoring.owned_bytes()?;
            let authoring = node.authoring.take();
            let styles = core::mem::take(&mut node.styles);
            drop(styles);
            drop(authoring);
            owner.release_after_drop(bytes)?;
            self.authoring.changed = true;
            return Ok(true);
        };
        if !node.inline_styles.is_empty()
            || !node.class_source.is_empty()
            || !node.class_styles.is_empty()
        {
            return Err(mixed_mode());
        }
        if let Some(authoring) = node.authoring.as_mut() {
            if authoring.source.as_bytes() == source.as_bytes() {
                return Ok(false);
            }
            let previous = authoring.source.allocation_bytes().ok_or_else(overflow)?;
            owner.reserve(source.allocation_bytes().ok_or_else(overflow)?)?;
            authoring.source = source.clone();
            owner.release_after_drop(previous)?;
            authoring.dirty = true;
        } else {
            owner.reserve(StyleAuthoringNode::source_bytes(source)?)?;
            node.authoring = Some(Box::new(StyleAuthoringNode {
                source: source.clone(),
                retained_bytes: 0,
                last_context: None,
                dirty: true,
            }));
        }
        self.authoring.changed = true;
        Ok(true)
    }

    pub(super) fn set_style_authoring_theme(
        &mut self,
        session: SessionId,
        source: Option<&OwnedStyleAuthoring>,
        light: bool,
        ascii: bool,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        self.check_or_set_session(session)?;
        let owner = budget.as_deref_mut().ok_or_else(missing_budget)?;
        if let Some(source) = source {
            if self.authoring.theme.as_ref().is_some_and(|current| {
                current.source.as_bytes() == source.as_bytes()
                    && current.light == light
                    && current.ascii == ascii
            }) {
                return Ok(false);
            }
            StyleAuthoringTheme::validate(source)?;
            let previous = self
                .authoring
                .theme
                .as_ref()
                .map(|current| StyleAuthoringTheme::source_bytes(&current.source))
                .transpose()?
                .unwrap_or(0);
            owner.reserve(StyleAuthoringTheme::source_bytes(source)?)?;
            self.authoring.theme =
                Some(Box::new(StyleAuthoringTheme { source: source.clone(), light, ascii }));
            owner.release_after_drop(previous)?;
        } else {
            let Some(previous) = self.authoring.theme.as_ref() else {
                return Ok(false);
            };
            let bytes = StyleAuthoringTheme::source_bytes(&previous.source)?;
            let previous = self.authoring.theme.take();
            drop(previous);
            owner.release_after_drop(bytes)?;
        }
        self.authoring.theme_changed = true;
        Ok(true)
    }

    pub(super) fn refresh_style_authoring(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        let force = self.authoring.theme_changed;
        let context_changed = self.style_context_changed || self.style_state_changed;
        let count = self
            .nodes
            .values()
            .filter(|node| {
                node.authoring
                    .as_ref()
                    .is_some_and(|source| force || context_changed || source.dirty)
            })
            .count();
        if count == 0 {
            self.authoring.theme_changed = false;
            self.authoring.changed = false;
            return Ok(());
        }
        self.prune_style_state_evidence();
        if self.authoring.theme.is_none() {
            return Err(EngineError::invalid_state(
                "original style sources require an authoring theme",
            ));
        }
        let owner = budget.as_deref_mut().ok_or_else(missing_budget)?;
        let scratch = count.checked_mul(core::mem::size_of::<NodeId>()).ok_or_else(overflow)?;
        owner.reserve(scratch)?;
        let mut nodes = Vec::with_capacity(count);
        nodes.extend(self.nodes.values().filter_map(|node| {
            node.authoring
                .as_ref()
                .filter(|source| force || context_changed || source.dirty)
                .map(|_| node.handle.node())
        }));
        let result: EngineResult<()> = (|| {
            for id in &nodes {
                let native = self.style_context_for_node(*id)?;
                let node = self.nodes.get(id).ok_or_else(missing_node)?;
                let source = node.authoring.as_ref().ok_or_else(missing_node)?;
                if !force && !source.dirty && source.last_context == Some(native) {
                    continue;
                }
                let view = source.source.view().map_err(packet_error)?;
                let theme = self.authoring.theme.as_ref().ok_or_else(missing_node)?;
                let theme_view = theme.source.view().map_err(packet_error)?;
                let context = StyleAuthoringContext::new(native)
                    .with_light_theme(theme.light)
                    .with_ascii(theme.ascii);
                let output = crate::compile_style_authoring(&view, &theme_view, context, owner)?;
                let node = self.node_mut(*id).ok_or_else(missing_node)?;
                let authoring = node.authoring.as_mut().ok_or_else(missing_node)?;
                authoring.last_context = Some(native);
                authoring.dirty = false;
                if node.styles == *output.styles() {
                    let bytes = output.reservation_bytes();
                    drop(output);
                    owner.release_after_drop(bytes)?;
                    continue;
                }
                let (styles, bytes) = output.into_parts();
                let hits = HitStyles::of(&node.styles);
                node.styles = styles;
                let hits_changed = hits.differ_from(&node.styles);
                owner.release_after_drop(authoring.retained_bytes)?;
                authoring.retained_bytes = bytes;
                pending_dirty
                    .entry((node.handle.node(), node.handle.generation()))
                    .and_modify(|flags| *flags |= STYLE_CLASS_DIRTY_FLAGS)
                    .or_insert(STYLE_CLASS_DIRTY_FLAGS);
                self.hit_style_revision += u64::from(hits_changed);
                self.intrinsic_measurements
                    .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
                self.invalidate_intrinsic_node_and_ancestors(*id);
            }
            Ok(())
        })();
        drop(nodes);
        owner.release_after_drop(scratch)?;
        result?;
        self.authoring.theme_changed = false;
        self.authoring.changed = false;
        Ok(())
    }
}

pub(super) fn mixed_mode() -> EngineError {
    EngineError::invalid_input(
        "original style sources cannot mix with retained style or class mutations",
    )
}

pub(super) fn missing_budget() -> EngineError {
    EngineError::invalid_state("original style sources require shared resident admission")
}

fn missing_node() -> EngineError {
    EngineError::internal("validated authoring node disappeared")
}

fn packet_error(error: sytui_protocol::StyleAuthoringError) -> EngineError {
    EngineError::invalid_input(error.to_string())
}

fn overflow() -> EngineError {
    EngineError::invalid_input("style authoring ownership storage overflowed")
}
