//! Validation of mutations and style programs against the retained tree, with handle reservation.

use super::mutation::rebuild_styles;
use super::{
    BTreeMap, BTreeSet, DirtyFlags, Engine, EngineError, EngineResult, EngineState, HostHandle,
    LayoutError, LayoutOverlay, NodeGeneration, NodeId, NodeKind, PropertyValue,
    ProtocolCustomPaintCapability, ProtocolCustomPaintCellFallback, ProtocolCustomPaintFallback,
    ProtocolCustomPaintNodeValue, ProtocolCustomPaintPathCommand, ProtocolCustomPaintPayload,
    ProtocolCustomPaintSemanticRole, ProtocolError, RelationshipNode, STYLE_CLASS_DIRTY_FLAGS,
    SYNTHETIC_LAYOUT_ROOT_ID, SessionId, StyleCacheContext, StyleCacheNodeIdentity, StyleCatalog,
    StyleIR, StyleLocalStateKey, StyleLocalVariantContext, StyleProgram, StyleRelationshipKind,
    StyleRelationshipPredicate,
};

mod admission;
pub(super) use admission::{parse_local_data_prefix, protocol_error, style_program_values};

impl Engine {
    /// Reserve one generation-checked handle for an owner-thread mutation
    /// transaction.
    ///
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.state.reserve_host_handle(session)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    ///
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        self.state.abandon_host_handles(session, handles)
    }
}

impl EngineState {
    /// [`Self::replace_style_state_evidence`] from a shared list, skipped when the map holds
    /// exactly what it last took from that list.
    pub(super) fn replace_shared_style_state_evidence(
        &mut self,
        evidence: &std::sync::Arc<Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>>,
    ) -> EngineResult<()> {
        if self
            .style_state_source
            .as_ref()
            .is_some_and(|source| std::sync::Arc::ptr_eq(source, evidence))
        {
            return Ok(());
        }
        self.replace_style_state_evidence(evidence)?;
        self.style_state_source = Some(std::sync::Arc::clone(evidence));
        Ok(())
    }

    pub(super) fn replace_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        self.style_state_source = None;
        let maximum = usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX);
        if evidence.len() > maximum {
            return Err(EngineError::invalid_input(
                "style state evidence exceeds the retained node limit",
            ));
        }
        // Only entries that differ are written, so a commit that repeats the evidence of the last
        // one copies none of it and the retained map stays shared with the engine it forked from.
        let mut seen = std::collections::HashSet::with_capacity(evidence.len());
        let mut ids = Vec::with_capacity(evidence.len());
        for (identity, _) in evidence {
            let id = NodeId::new(identity.id)
                .ok()
                .filter(|_| identity.generation != 0)
                .ok_or_else(|| {
                    EngineError::invalid_input("style state evidence identities must be non-zero")
                })?;
            if !seen.insert(identity.id) {
                return Err(EngineError::invalid_input(
                    "style state evidence contains duplicate node identities",
                ));
            }
            ids.push(id);
        }
        let mut changed = false;
        for ((identity, context), id) in evidence.iter().zip(ids) {
            let same = self.style_state_evidence.get(&id).is_some_and(|(generation, known)| {
                *generation == identity.generation && known == context
            });
            if !same {
                self.style_state_evidence.insert(id, (identity.generation, context.clone()));
                self.style_evidence_touched.push(id);
                changed = true;
            }
        }
        if seen.len() != self.style_state_evidence.len() {
            let gone: Vec<NodeId> = self
                .style_state_evidence
                .iter()
                .map(|(id, _)| *id)
                .filter(|id| !seen.contains(&id.get()))
                .collect();
            for id in gone {
                self.style_state_evidence.remove(&id);
            }
            changed = true;
        }
        self.style_state_changed |= changed;
        Ok(())
    }

    /// Compile one node's class source, keeping the style capture in step when it is selected.
    fn compile_class_styles(
        &mut self,
        handle: HostHandle,
        authored: &str,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> EngineResult<BTreeMap<String, PropertyValue>> {
        let context = self.style_context_for_node(handle.node())?;
        let source = self.style_source_for_node(handle.node(), authored)?;
        let selected = self.style_capture_selects(handle);
        if selected && source.is_empty() {
            self.replace_style_capture(handle, None);
        }
        let selected = selected && !source.is_empty();
        let variants = if selected {
            Some(self.style_token_variants(handle.node(), authored, context)?)
        } else {
            None
        };
        let compiler = self
            .style_compiler
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("canonical style catalog is unavailable"))?;
        let styles = if selected {
            let values = super::style_rich::compile_values_captured(
                compiler,
                &self.style_theme,
                &source,
                context,
                budget,
            )?;
            // Replace before the equal-value `continue` in the update loop.
            self.replace_style_capture(
                handle,
                variants.map(|variants| super::style_capture::CapturedClass {
                    program: values.program,
                    assignments: values.assignments,
                    variants,
                }),
            );
            values.styles
        } else {
            super::style_rich::compile_values(
                compiler,
                &self.style_theme,
                &source,
                context,
                budget,
            )?
        };
        Ok(styles)
    }

    pub(super) fn refresh_style_classes(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> EngineResult<()> {
        self.prune_style_state_evidence();
        let sources = self
            .nodes
            .values()
            .filter(|node| !node.class_source.is_empty())
            .map(|node| (node.handle, node.class_source.clone()))
            .collect::<Vec<_>>();
        let mut updates = Vec::with_capacity(sources.len());
        let mut updates_charge = 0;
        let mut updates_rich = false;
        for (handle, authored) in sources {
            let styles = self.compile_class_styles(handle, &authored, budget)?;
            let rich = budget.is_some()
                && super::rich_residency::rich_map_bytes(
                    &styles,
                    crate::RichStyleMeasure::Resident,
                )? != 0;
            if rich || updates_rich {
                if let Some(owner) = budget.as_mut() {
                    crate::reserve_rich_vector(&mut updates, 1, &mut updates_charge, *owner)?;
                }
                updates_rich = true;
            }
            updates.push((handle, styles));
        }

        for (handle, styles) in updates {
            let Some(node) = self.node_mut(handle.node()) else {
                return Err(EngineError::internal("validated style node disappeared"));
            };
            if node.class_styles == styles {
                let bytes = if budget.is_some() {
                    super::rich_residency::rich_map_bytes(
                        &styles,
                        crate::RichStyleMeasure::Resident,
                    )?
                } else {
                    0
                };
                drop(styles);
                crate::release_rich(budget, bytes)?;
                continue;
            }
            let previous = if budget.is_some() {
                super::rich_residency::rich_map_bytes(
                    &node.class_styles,
                    crate::RichStyleMeasure::Resident,
                )?
            } else {
                0
            };
            node.class_styles = styles;
            crate::release_rich(budget, previous)?;
            rebuild_styles(node, budget)?;
            pending_dirty
                .entry((handle.node(), handle.generation()))
                .and_modify(|flags| *flags |= STYLE_CLASS_DIRTY_FLAGS)
                .or_insert(STYLE_CLASS_DIRTY_FLAGS);
        }
        crate::release_rich(budget, updates_charge)?;
        self.style_context_changed = false;
        self.style_state_changed = false;
        Ok(())
    }

    /// Drop evidence for nodes the tree does not hold. The host derives its
    /// evidence from the last frame it was shown, so a batch that removes a
    /// hovered, pressed or focused node still arrives with that node named;
    /// a node that is gone has no style to resolve.
    pub(super) fn prune_style_state_evidence(&mut self) {
        // Evidence goes stale only when the tree's structure or the evidence itself changed; a
        // batch that touched neither leaves the whole map as the last prune found it.
        if !(self.style_context_changed || self.style_state_changed) {
            return;
        }
        let is_stale = |node_id: &NodeId, generation: u64| {
            self.nodes.get(node_id).is_none_or(|node| node.handle.generation().get() != generation)
        };
        let stale: Vec<NodeId> = self
            .style_evidence_touched
            .iter()
            .filter(|node_id| {
                self.style_state_evidence
                    .get(node_id)
                    .is_some_and(|(generation, _)| is_stale(node_id, *generation))
            })
            .copied()
            .collect();
        self.style_evidence_touched.clear();
        if !stale.is_empty() {
            self.style_state_source = None;
        }
        for node_id in stale {
            self.style_state_evidence.remove(&node_id);
        }
    }

    pub(super) fn style_context_for_node(
        &self,
        node_id: NodeId,
    ) -> EngineResult<StyleCacheContext> {
        let node = self
            .nodes
            .get(&node_id)
            .ok_or_else(|| EngineError::invalid_input("style state target node is absent"))?;
        let generation = node.handle.generation().get();
        let identity = StyleCacheNodeIdentity::new(node_id.get(), generation);
        let relationship = RelationshipNode::new(node_id, node.handle.generation());
        let mut context = self
            .style_cache_context
            .with_state(identity, generation)
            .with_relationship(relationship, generation)
            .without_relationship_states();
        if let Some((evidence_generation, evidence)) = self.style_state_evidence.get(&node_id) {
            if *evidence_generation != generation {
                return Err(EngineError::invalid_input(
                    "style state evidence references a stale node generation",
                ));
            }
            for state in StyleLocalStateKey::ALL {
                if let Some(value) = evidence.state(state) {
                    context = context.with_local_variant_state(state, value);
                }
            }
        }

        let ancestors = self.relationship_states(
            core::iter::successors(node.parent, |id| {
                self.nodes.get(id).and_then(|node| node.parent)
            })
            .take(self.nodes.len()),
        );
        let peers = self
            .nodes
            .get(&node_id)
            .and_then(|entry| entry.parent)
            .and_then(|parent| self.nodes.get(&parent))
            .and_then(|parent| {
                parent
                    .children
                    .iter()
                    .position(|child| *child == node_id)
                    .map(|index| &parent.children[..index])
            })
            .unwrap_or(&[]);
        let peers = self.relationship_states(peers.iter().copied());
        for (index, state) in StyleLocalStateKey::ALL.into_iter().enumerate() {
            if let Some(value) = ancestors[index] {
                context = context.with_relationship_variant_state(
                    StyleRelationshipKind::Group,
                    state,
                    value,
                );
            }
            if let Some(value) = peers[index] {
                context = context.with_relationship_variant_state(
                    StyleRelationshipKind::Peer,
                    state,
                    value,
                );
            }
        }
        Ok(context)
    }

    fn relationship_states(
        &self,
        sources: impl Iterator<Item = NodeId>,
    ) -> [Option<bool>; StyleLocalStateKey::ALL.len()] {
        let mut states = [Some(false); StyleLocalStateKey::ALL.len()];
        let mut present = false;
        for source in sources {
            present = true;
            let evidence = self.style_state_evidence.get(&source).map(|(_, value)| value);
            for (index, state) in StyleLocalStateKey::ALL.into_iter().enumerate() {
                let observed = evidence.and_then(|value| {
                    if state == StyleLocalStateKey::Hover
                        && value.mouse != Some(true)
                        && self.style_cache_context.local_mouse() != Some(true)
                    {
                        None
                    } else {
                        value.state(state)
                    }
                });
                states[index] = match (states[index], observed) {
                    (Some(true), _) | (_, Some(true)) => Some(true),
                    (Some(false), Some(false)) => Some(false),
                    _ => None,
                };
            }
        }
        if present { states } else { [None; StyleLocalStateKey::ALL.len()] }
    }

    pub(super) fn state_active(&self, node_id: NodeId, state: StyleLocalStateKey) -> bool {
        let Some((_, evidence)) = self.style_state_evidence.get(&node_id) else {
            return false;
        };
        evidence.state(state) == Some(true)
            && (!matches!(state, StyleLocalStateKey::Hover)
                || evidence.mouse == Some(true)
                || self.style_cache_context.local_mouse() == Some(true))
    }

    pub(super) fn style_source_for_node(
        &self,
        node_id: NodeId,
        source: &str,
    ) -> EngineResult<String> {
        let classes = crate::tokenize_utility_list(source).map_err(|error| {
            EngineError::invalid_input(format!("style class compilation failed: {error}"))
        })?;
        let relationship_program =
            crate::compile_style_relationship_variants(&classes).map_err(|error| {
                EngineError::invalid_input(format!(
                    "style relationship compilation failed: {error}"
                ))
            })?;
        let mut active_tokens = Vec::with_capacity(classes.len());
        for (index, token) in classes.iter().enumerate() {
            let variant = relationship_program.variants().get(index).ok_or_else(|| {
                EngineError::internal("style relationship program lost token provenance")
            })?;
            if !variant
                .predicates()
                .iter()
                .all(|predicate| self.relationship_predicate_active(node_id, predicate))
            {
                continue;
            }
            if token
                .prefixes()
                .iter()
                .filter_map(parse_local_data_prefix)
                .any(|(key, value)| !self.local_data_predicate_active(node_id, &key, &value))
            {
                continue;
            }
            let prefixes = token
                .prefixes()
                .iter()
                .filter(|prefix| {
                    let name = prefix.unescaped();
                    !name.starts_with("group-")
                        && !name.starts_with("peer-")
                        && parse_local_data_prefix(prefix).is_none()
                })
                .map(crate::UtilityVariantPrefix::as_str)
                .collect::<Vec<_>>();
            if prefixes.is_empty() {
                active_tokens.push(token.body().to_owned());
            } else {
                active_tokens.push(format!("{}:{}", prefixes.join(":"), token.body()));
            }
        }
        Ok(active_tokens.join(" "))
    }
}

pub(super) fn style_program_values_inner(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    color_depth: crate::StyleColorDepth,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    mut recorder: Option<&mut crate::StyleAssignmentRecorder>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    let mut properties = BTreeSet::new();
    for declaration in program.declarations() {
        let entry = catalog.get(declaration.property()).ok_or_else(|| {
            EngineError::internal("style program property is absent from its catalog")
        })?;
        if !entry.is_supported() || StyleIR::retained_property_name(entry.name()).is_none() {
            return Err(EngineError::invalid_input(format!(
                "style property {} cannot be represented by the retained renderer",
                entry.name()
            )));
        }
        super::style_rich::reserve_selection(
            &properties,
            declaration.property(),
            entry.name(),
            budget,
        )?;
        properties.insert(declaration.property());
    }
    super::style_rich::reserve_ir(catalog, program, budget)?;
    let style =
        StyleIR::try_from_theme_observed(catalog, program.computed(), recorder.as_deref_mut())
            .map_err(|error| {
                EngineError::invalid_input(format!("style class lowering failed: {error}"))
            })?;
    super::style_rich::reserve_projection(catalog, &properties, &style, budget)?;
    let mut styles = style
        .retained_styles_observed(
            catalog,
            |property| {
                let computed = program.computed();
                let value = computed.get(property)?;
                // A resolver-selected fallback is not an authored semantic token.
                if matches!(
                    value,
                    crate::StyleValue::SemanticColor(crate::StyleSemanticColor::Token(_))
                ) && computed
                    .provenance(property)
                    .is_some_and(crate::StyleValueProvenance::is_fallback)
                {
                    None
                } else {
                    Some(value)
                }
            },
            properties.iter().copied(),
            color_depth,
            recorder.as_deref_mut(),
        )
        .map_err(|error| {
            EngineError::invalid_input(format!("style class lowering failed: {error}"))
        })?;
    for (name, property, length) in program.retained_contextual_lengths(catalog) {
        let value = PropertyValue::Text(retained_style_length(length)?);
        if let Some(recorder) = recorder.as_deref_mut() {
            recorder.record(name, crate::StyleAssignmentCause::Context, &value, &[property], true);
        }
        styles.insert(name.to_owned(), value);
    }
    Ok(styles)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn retained_style_length(
    value: &crate::StyleLength,
) -> EngineResult<sytui_protocol::BoundedText> {
    let value = retained_style_length_string(value)?;
    sytui_protocol::BoundedText::try_from_str(&value, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(|_| EngineError::invalid_input("style length exceeds its text limit"))
}

pub(super) fn retained_style_length_string(value: &crate::StyleLength) -> EngineResult<String> {
    let value = match value {
        crate::StyleLength::Layout(value) => return Ok(retained_layout_length(*value)),
        crate::StyleLength::PixelLogical(value) => format!("pixels:{value}"),
        crate::StyleLength::Viewport { axis, basis_points } => {
            format!("viewport-{}:{basis_points}", retained_style_axis(*axis))
        }
        crate::StyleLength::Container { axis, basis_points } => {
            format!("container-{}:{basis_points}", retained_style_axis(*axis))
        }
        crate::StyleLength::MinMax { minimum, maximum } => {
            let minimum = retained_style_length_string(minimum)?;
            let maximum = retained_style_length_string(maximum)?;
            format!("minmax({minimum},{maximum})")
        }
    };
    Ok(value)
}

pub(super) fn retained_style_axis(axis: crate::StyleUnitAxis) -> &'static str {
    match axis {
        crate::StyleUnitAxis::Width => "width",
        crate::StyleUnitAxis::Height => "height",
    }
}

pub(super) fn retained_layout_length(value: crate::LayoutLength) -> String {
    match value {
        crate::LayoutLength::Auto => "auto".to_owned(),
        crate::LayoutLength::Fixed(value) => format!("cells:{value}"),
        crate::LayoutLength::Percent(value) => format!("percent:{value}"),
        crate::LayoutLength::Flex { grow, .. } => format!("fraction:{grow}"),
    }
}

#[cfg(test)]
mod tests;
