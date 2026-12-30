//! Class sources and style authoring against the retained tree: each node's style context,
//! relationship predicates and the lowering of a compiled program into retained styles.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{NodeGeneration, NodeId, PropertyValue};

use super::super::mutation::rebuild_styles;
use super::super::{
    DirtyFlags, EngineError, EngineResult, EngineState, HostHandle, RelationshipNode,
    STYLE_CLASS_DIRTY_FLAGS, StyleCacheContext, StyleCacheNodeIdentity, StyleCatalog, StyleIR,
    StyleLocalStateKey, StyleProgram, StyleRelationshipKind, StyleRelationshipPredicate,
};

impl EngineState {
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
            let values = super::super::style_rich::compile_values_captured(
                compiler,
                &self.style_theme,
                &source,
                context,
                budget,
            )?;
            // Replace before the equal-value `continue` in the update loop.
            self.replace_style_capture(
                handle,
                variants.map(|variants| super::super::style_capture::CapturedClass {
                    program: values.program,
                    assignments: values.assignments,
                    variants,
                }),
            );
            values.styles
        } else {
            super::super::style_rich::compile_values(
                compiler,
                &self.style_theme,
                &source,
                context,
                budget,
            )?
        };
        Ok(styles)
    }

    pub(in super::super) fn refresh_style_classes(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> EngineResult<()> {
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
                && super::super::rich_residency::rich_map_bytes(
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
                    super::super::rich_residency::rich_map_bytes(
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
                super::super::rich_residency::rich_map_bytes(
                    &node.class_styles,
                    crate::RichStyleMeasure::Resident,
                )?
            } else {
                0
            };
            node.class_styles = styles;
            crate::release_rich(budget, previous)?;
            self.hit_style_revision += u64::from(rebuild_styles(node, budget)?);
            pending_dirty
                .entry((handle.node(), handle.generation()))
                .and_modify(|flags| *flags |= STYLE_CLASS_DIRTY_FLAGS)
                .or_insert(STYLE_CLASS_DIRTY_FLAGS);
        }
        crate::release_rich(budget, updates_charge)?;
        Ok(())
    }

    pub(in super::super) fn style_context_for_node(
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
        if let Some((evidence_generation, evidence)) = self.style_evidence.get(node_id) {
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
            let evidence = self.style_evidence.get(source).map(|(_, value)| value);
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

    pub(in super::super) fn state_active(
        &self,
        node_id: NodeId,
        state: StyleLocalStateKey,
    ) -> bool {
        let Some((_, evidence)) = self.style_evidence.get(node_id) else {
            return false;
        };
        evidence.state(state) == Some(true)
            && (!matches!(state, StyleLocalStateKey::Hover)
                || evidence.mouse == Some(true)
                || self.style_cache_context.local_mouse() == Some(true))
    }

    pub(in super::super) fn style_source_for_node(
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
    pub(in super::super) fn relationship_predicate_active(
        &self,
        target: NodeId,
        predicate: &StyleRelationshipPredicate,
    ) -> bool {
        let sources = match predicate.kind() {
            StyleRelationshipKind::Group => {
                self.ancestor_ids(self.nodes.get(&target).and_then(|node| node.parent))
            }
            StyleRelationshipKind::Peer => self.preceding_sibling_ids(target),
        };
        sources.iter().any(|source| self.local_predicate_active(*source, predicate.local()))
    }

    pub(in super::super) fn local_predicate_active(
        &self,
        node: NodeId,
        predicate: &crate::StyleLocalVariantPredicate,
    ) -> bool {
        match predicate {
            crate::StyleLocalVariantPredicate::State(state) => self.state_active(node, *state),
            crate::StyleLocalVariantPredicate::Data { key, value } => {
                self.style_evidence.get(node).and_then(|(_, evidence)| evidence.data_state(key))
                    == Some(value.as_str())
            }
        }
    }

    pub(in super::super) fn local_data_predicate_active(
        &self,
        node: NodeId,
        key: &str,
        value: &str,
    ) -> bool {
        self.style_evidence.get(node).and_then(|(_, evidence)| evidence.data_state(key))
            == Some(value)
    }
}

pub(in super::super) fn style_program_values(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    color_depth: crate::StyleColorDepth,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    super::super::style_rich::project_values(catalog, program, color_depth, budget, None)
}

pub(in super::super) fn style_program_values_inner(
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
        super::super::style_rich::reserve_selection(
            &properties,
            declaration.property(),
            entry.name(),
            budget,
        )?;
        properties.insert(declaration.property());
    }
    super::super::style_rich::reserve_ir(catalog, program, budget)?;
    let style =
        StyleIR::try_from_theme_observed(catalog, program.computed(), recorder.as_deref_mut())
            .map_err(|error| {
                EngineError::invalid_input(format!("style class lowering failed: {error}"))
            })?;
    super::super::style_rich::reserve_projection(catalog, &properties, &style, budget)?;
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

pub(in super::super) fn retained_style_length(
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

pub(in super::super) fn parse_local_data_prefix(
    prefix: &crate::UtilityVariantPrefix,
) -> Option<(String, String)> {
    let name = prefix.unescaped();
    let inner = name.strip_prefix("data-[")?.strip_suffix(']')?;
    let (key, value) = inner.split_once('=')?;
    if key.is_empty() || value.is_empty() || value.contains('=') {
        return None;
    }
    Some((key.to_owned(), value.to_owned()))
}
