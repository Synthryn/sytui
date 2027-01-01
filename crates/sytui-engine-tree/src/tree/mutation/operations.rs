//! The individual mutation operations applied to the retained state.

use super::{
    BTreeMap, DirtyFlags, EngineError, EngineResult, EngineState, HostHandle, InvalidationRevision,
    Mutation, NodeGeneration, NodeId, NodeKind, PropertyValue, RichStyleBudget, insert_style_value,
    rebuild_styles,
};
#[cfg(feature = "unsent-mutations")]
use super::{
    CallbackToken, ProtocolCustomPaintNodeValue, RichStyleMeasure, release_rich,
    remove_style_value, rich_map_bytes,
};
use crate::SpacingRounding;
use sytui_protocol::BoundedText;

/// Marks a node that plays its last transitions before the host removes it.
const PROPERTY_EXITING: &str = "data-exiting";

impl EngineState {
    pub(in super::super) fn apply_operation(
        &mut self,
        operation: &Mutation,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        match operation {
            Mutation::CreateRoot { handle } => self.create_root(*handle),
            Mutation::CreateView { handle, parent } => {
                self.create_child(*handle, *parent, NodeKind::View, None)
            }
            Mutation::CreateText { handle, parent, text } => {
                self.create_child(*handle, *parent, NodeKind::Text, Some(text.as_str()))
            }
            Mutation::SetText { handle, text } => self.set_text(*handle, text.as_str()),
            Mutation::Append { parent, child } => self.append(*parent, *child),
            #[cfg(feature = "unsent-mutations")]
            Mutation::CallbackToken { handle, token } => self.set_callback(*handle, *token),
            Mutation::Remove { parent, child } => self.remove(*parent, *child),
            Mutation::Delete { handle } => self.delete(*handle, budget),
            Mutation::InsertBefore { parent, child, before } => {
                self.insert_before(*parent, *child, *before)
            }
            Mutation::SetProperty { handle, name, value } => {
                self.set_property(*handle, name.as_str(), value)
            }
            Mutation::RemoveProperty { handle, name } => {
                self.remove_property(*handle, name.as_str())
            }
            Mutation::SetStyle { handle, name, value } => {
                self.set_style(*handle, name.as_str(), value, budget)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::RemoveStyle { handle, name } => {
                self.remove_style(*handle, name.as_str(), budget)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetStyleClasses { handle, source } => {
                self.set_style_classes(*handle, source.as_str(), budget)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetStyleAuthoring { handle, source } => {
                self.set_style_authoring(*handle, source.as_ref(), budget)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetStyleAuthoringTheme { session, source, light, ascii } => {
                self.set_style_authoring_theme(*session, source.as_ref(), *light, *ascii, budget)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetCustomPaint { handle, value } => {
                self.set_custom_paint(*handle, value.as_ref())
            }
            Mutation::RegisterPrograms { packets } => self.register_programs(packets),
            Mutation::AttachPrograms { handle, program_ids, theme_scope_id } => {
                self.attach_programs(*handle, program_ids, *theme_scope_id)
            }
            Mutation::RetirePrograms { program_ids } => self.programs.retire(program_ids),
            Mutation::SetThemeScope { scope_id, parent_scope_id, variables } => {
                self.programs.set_scope(*scope_id, *parent_scope_id, variables)
            }
            Mutation::RemoveThemeScope { scope_id } => self.programs.remove_scope(*scope_id),
            #[cfg(feature = "unsent-mutations")]
            Mutation::InsertText { handle, offset, text } => {
                self.insert_text(*handle, *offset, text.as_str())
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::DeleteText { handle, offset, length } => {
                self.delete_text(*handle, *offset, *length)
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetStyleParameter { parameter, value } => {
                self.set_style_parameter(*parameter, value)
            }
            Mutation::Commit { .. } => {
                Err(EngineError::invalid_input("commit is not an apply operation"))
            }
        }
    }

    pub(in super::super) fn operation_targets(&self, operation: &Mutation) -> Vec<HostHandle> {
        let mut targets = Vec::new();
        let add_parent = |targets: &mut Vec<HostHandle>, id: NodeId| {
            if let Some(node) = self.nodes.get(&id)
                && let Some(parent) = node.parent.and_then(|parent| self.nodes.get(&parent))
            {
                push_target(targets, parent.handle);
            }
        };
        match operation {
            Mutation::CreateRoot { handle }
            | Mutation::SetText { handle, .. }
            | Mutation::SetProperty { handle, .. }
            | Mutation::RemoveProperty { handle, .. }
            | Mutation::SetStyle { handle, .. }
            | Mutation::CreateView { handle, .. }
            | Mutation::CreateText { handle, .. }
            | Mutation::AttachPrograms { handle, .. } => {
                push_target(&mut targets, *handle);
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::CallbackToken { handle, .. }
            | Mutation::RemoveStyle { handle, .. }
            | Mutation::DeleteText { handle, .. }
            | Mutation::InsertText { handle, .. }
            | Mutation::SetStyleClasses { handle, .. }
            | Mutation::SetStyleAuthoring { handle, .. }
            | Mutation::SetCustomPaint { handle, .. } => {
                push_target(&mut targets, *handle);
            }
            Mutation::Delete { handle } => {
                push_target(&mut targets, *handle);
                add_parent(&mut targets, handle.node());
            }
            Mutation::Append { parent, child } | Mutation::Remove { parent, child } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node())
                    && let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id))
                {
                    push_target(&mut targets, old_parent.handle);
                }
            }
            Mutation::InsertBefore { parent, child, before } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                push_target(&mut targets, *before);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node())
                    && let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id))
                {
                    push_target(&mut targets, old_parent.handle);
                }
            }
            Mutation::SetThemeScope { scope_id, parent_scope_id, variables }
                if self.changes_rounding(*scope_id, *parent_scope_id, variables) =>
            {
                // Density reaches nodes without programs too, and no program reads it.
                for retained in self.nodes.values() {
                    push_target(&mut targets, retained.handle);
                }
            }
            Mutation::RegisterPrograms { .. } | Mutation::SetThemeScope { .. } => {
                for node in self.program_operation_nodes(operation) {
                    if let Some(retained) = self.nodes.get(&node) {
                        push_target(&mut targets, retained.handle);
                    }
                }
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::SetStyleParameter { .. } | Mutation::SetStyleAuthoringTheme { .. } => {}
            Mutation::RetirePrograms { .. }
            | Mutation::RemoveThemeScope { .. }
            | Mutation::Commit { .. } => {}
        }
        targets
    }

    fn changes_rounding(
        &self,
        scope: u32,
        parent: u32,
        variables: &[(BoundedText, BoundedText)],
    ) -> bool {
        // The root is its own parent: without the variable it goes back to the default.
        let inherited = || match scope {
            0 => SpacingRounding::Up,
            _ => self.scope_rounding(crate::ThemeScopeId::new(parent)),
        };
        let next = variables
            .iter()
            .find(|(name, _)| name.as_str() == SpacingRounding::VARIABLE)
            .map_or_else(inherited, |(_, value)| SpacingRounding::parse(value.as_str()));
        // An unknown scope has no nodes yet; the root always exists.
        let id = crate::ThemeScopeId::new(scope);
        let known = self.programs.scopes().parent(id).is_some();
        known && next != self.scope_rounding(id)
    }

    pub(in super::super) fn collect_dirty(
        &self,
        target: HostHandle,
        flags: DirtyFlags,
        pending: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let Some(node) = self.nodes.get(&target.node()) else {
            return;
        };
        if node.handle != target {
            return;
        }
        let mut current = Some(target.node());
        let mut current_flags = flags;
        while let Some(id) = current {
            let Some(node) = self.nodes.get(&id) else {
                break;
            };
            let key = (node.handle.node(), node.handle.generation());
            pending
                .entry(key)
                .and_modify(|existing| *existing |= current_flags)
                .or_insert(current_flags);
            current_flags = current_flags.difference(DirtyFlags::TEXT);
            current = node.parent;
        }
    }

    pub(in super::super) fn next_revision(&self) -> EngineResult<InvalidationRevision> {
        self.revision
            .checked_add(1)
            .ok_or_else(|| EngineError::invalid_state("invalidation revision exhausted"))
    }

    pub(in super::super) fn set_text(
        &mut self,
        handle: HostHandle,
        text: &str,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.text.as_deref() == Some(text) {
            return Ok(false);
        }
        node.text = Some(text.to_owned());
        node.remask();
        Ok(true)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn set_callback(
        &mut self,
        handle: HostHandle,
        callback: CallbackToken,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.callback == Some(callback) {
            return Ok(false);
        }
        node.callback = Some(callback);
        self.last_callback = Some(callback);
        Ok(true)
    }

    pub(in super::super) fn set_property(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.properties.get(name) == Some(value) {
            return Ok(false);
        }
        node.properties.insert(name.to_owned(), value.clone());
        node.remask();
        if name == PROPERTY_EXITING {
            self.exiting.insert(id);
        }
        Ok(true)
    }

    pub(in super::super) fn remove_property(
        &mut self,
        handle: HostHandle,
        name: &str,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let removed = node.properties.remove(name).is_some();
        node.remask();
        if name == PROPERTY_EXITING {
            self.exiting.remove(&id);
        }
        Ok(removed)
    }

    pub(in super::super) fn set_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        if (name == "gradient" && !matches!(value, PropertyValue::Gradient(_)))
            || (name == "shadow" && !matches!(value, PropertyValue::Shadow(_)))
        {
            return Err(EngineError::invalid_input("rich styles require their typed paint value"));
        }

        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        #[cfg(feature = "unsent-mutations")]
        if node.authoring.is_some() {
            return Err(super::super::authoring::mixed_mode());
        }
        if node.inline_styles.get(name) == Some(value) {
            return Ok(false);
        }
        insert_style_value(&mut node.inline_styles, name, value, budget)?;
        rebuild_styles(node, budget)?;
        Ok(true)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn remove_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.authoring.is_some() {
            return Err(super::super::authoring::mixed_mode());
        }
        let removed = remove_style_value(&mut node.inline_styles, name, budget)?;
        if removed {
            rebuild_styles(node, budget)?;
        }
        Ok(removed)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn set_style_classes(
        &mut self,
        handle: HostHandle,
        source: &str,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(source)?;
        if self.nodes.get(&id).is_some_and(|node| node.authoring.is_some()) {
            return Err(super::super::authoring::mixed_mode());
        }
        if self.programs.has_programs(id) {
            // Official programs own this node's class styles; the class bridge keeps its own.
            return if source.is_empty() {
                Ok(false)
            } else {
                Err(EngineError::invalid_state(
                    "set-style-classes is not allowed on a node with attached programs",
                ))
            };
        }
        let context = self.style_context_for_node(id)?;
        let compiled_source =
            if source.is_empty() { String::new() } else { self.style_source_for_node(id, source)? };
        let selected = self.style_capture_selects(handle) && !compiled_source.is_empty();
        let variants =
            if selected { Some(self.style_token_variants(id, source, context)?) } else { None };
        let mut captured = None;
        let styles = if compiled_source.is_empty() {
            BTreeMap::new()
        } else {
            let compiler = self.style_compiler.as_mut().ok_or_else(|| {
                EngineError::invalid_state("canonical style catalog is unavailable")
            })?;
            if selected {
                let values = super::super::style_rich::compile_values_captured(
                    compiler,
                    &self.style_theme,
                    &compiled_source,
                    context,
                    budget,
                )?;
                captured = variants.map(|variants| super::super::style_capture::CapturedClass {
                    program: values.program,
                    assignments: values.assignments,
                    variants,
                });
                values.styles
            } else {
                super::super::style_rich::compile_values(
                    compiler,
                    &self.style_theme,
                    &compiled_source,
                    context,
                    budget,
                )?
            }
        };
        // Replace the capture before the equal-value early return below.
        if self.style_capture_selects(handle) {
            self.replace_style_capture(handle, captured);
        }
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let source_changed = node.class_source != source;
        if node.class_styles == styles && !source_changed {
            let bytes = if budget.is_some() {
                rich_map_bytes(&styles, RichStyleMeasure::Resident)?
            } else {
                0
            };
            drop(styles);
            release_rich(budget, bytes)?;
            return Ok(false);
        }
        let previous = if budget.is_some() {
            rich_map_bytes(&node.class_styles, RichStyleMeasure::Resident)?
        } else {
            0
        };
        node.class_source = String::from(source);
        node.class_styles = styles;
        release_rich(budget, previous)?;
        rebuild_styles(node, budget)?;
        Ok(true)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn set_custom_paint(
        &mut self,
        handle: HostHandle,
        value: Option<&ProtocolCustomPaintNodeValue>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let custom = value.map(|value| self.admit_custom_paint(value)).transpose()?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.custom_paint == custom {
            return Ok(false);
        }
        node.custom_paint = custom;
        Ok(true)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn set_style_parameter(
        &mut self,
        parameter: sytui_protocol::StyleParameterId,
        value: &sytui_protocol::StyleParameterValue,
    ) -> EngineResult<bool> {
        let program_id = crate::StyleProgramId::new(parameter.program()).ok_or_else(|| {
            EngineError::invalid_input("style parameter program identity is zero")
        })?;
        let program = self.style_programs.get_mut(&program_id).ok_or_else(|| {
            EngineError::invalid_state("style parameter program is not registered")
        })?;
        let invalidation =
            program.update_protocol_parameter(parameter, value).map_err(|error| {
                EngineError::invalid_input(format!("style parameter update rejected: {error}"))
            })?;
        Ok(!invalidation.parameters().is_empty())
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn insert_text(
        &mut self,
        handle: HostHandle,
        offset: u32,
        text: &str,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let maximum = usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX);
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let offset = usize::try_from(offset).unwrap_or(usize::MAX);
        if offset > current.len() || !current.is_char_boundary(offset) {
            return Err(EngineError::invalid_input(
                "text insertion offset is not a UTF-8 boundary",
            ));
        }
        if current.len().saturating_add(text.len()) > maximum {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        current.insert_str(offset, text);
        Ok(true)
    }

    #[cfg(feature = "unsent-mutations")]
    pub(in super::super) fn delete_text(
        &mut self,
        handle: HostHandle,
        offset: u32,
        length: u32,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node =
            self.node_mut(id).ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let start = usize::try_from(offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(length).unwrap_or(usize::MAX));
        if start >= end
            || end > current.len()
            || !current.is_char_boundary(start)
            || !current.is_char_boundary(end)
        {
            return Err(EngineError::invalid_input("text deletion range is not a UTF-8 boundary"));
        }
        current.replace_range(start..end, "");
        Ok(true)
    }
}

pub(in super::super) fn push_target(targets: &mut Vec<HostHandle>, target: HostHandle) {
    if !targets.contains(&target) {
        targets.push(target);
    }
}
