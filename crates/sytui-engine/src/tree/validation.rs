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

impl Engine {
    /// Reserve one generation-checked handle for an owner-thread mutation
    /// transaction.
    pub(crate) fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.state.reserve_host_handle(session)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    pub(crate) fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        self.state.abandon_host_handles(session, handles)
    }
}

impl EngineState {
    pub(super) fn replace_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        let maximum = usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX);
        if evidence.len() > maximum {
            return Err(EngineError::invalid_input(
                "style state evidence exceeds the retained node limit",
            ));
        }
        let mut next = BTreeMap::new();
        for (identity, context) in evidence {
            if identity.id == 0 || identity.generation == 0 {
                return Err(EngineError::invalid_input(
                    "style state evidence identities must be non-zero",
                ));
            }
            if next.insert(identity.id, (identity.generation, context.clone())).is_some() {
                return Err(EngineError::invalid_input(
                    "style state evidence contains duplicate node identities",
                ));
            }
        }
        self.style_state_changed |= self.style_state_evidence != next;
        self.style_state_evidence = next;
        Ok(())
    }

    pub(super) fn refresh_style_classes(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> EngineResult<()> {
        self.validate_style_state_evidence()?;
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
            let context = self.style_context_for_node(handle.node())?;
            let source = self.style_source_for_node(handle.node(), &authored)?;
            let selected = self.style_capture_selects(handle);
            if selected && source.is_empty() {
                self.replace_style_capture(handle, None);
            }
            let selected = selected && !source.is_empty();
            let variants = if selected {
                Some(self.style_token_variants(handle.node(), &authored, context)?)
            } else {
                None
            };
            let compiler = self.style_compiler.as_mut().ok_or_else(|| {
                EngineError::invalid_state("canonical style catalog is unavailable")
            })?;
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
            let rich = budget.is_some()
                && super::rich_residency::rich_map_bytes(
                    &styles,
                    crate::rich_style_budget::RichStyleMeasure::Resident,
                )? != 0;
            if rich || updates_rich {
                if let Some(owner) = budget.as_mut() {
                    crate::rich_style_budget::reserve_rich_vector(
                        &mut updates,
                        1,
                        &mut updates_charge,
                        *owner,
                    )?;
                }
                updates_rich = true;
            }
            updates.push((handle, styles));
        }

        for (handle, styles) in updates {
            let Some(node) = self.node_mut(&handle.node()) else {
                return Err(EngineError::internal("validated style node disappeared"));
            };
            if node.class_styles == styles {
                let bytes = if budget.is_some() {
                    super::rich_residency::rich_map_bytes(
                        &styles,
                        crate::rich_style_budget::RichStyleMeasure::Resident,
                    )?
                } else {
                    0
                };
                drop(styles);
                crate::rich_style_budget::release_rich(budget, bytes)?;
                continue;
            }
            let previous = if budget.is_some() {
                super::rich_residency::rich_map_bytes(
                    &node.class_styles,
                    crate::rich_style_budget::RichStyleMeasure::Resident,
                )?
            } else {
                0
            };
            node.class_styles = styles;
            crate::rich_style_budget::release_rich(budget, previous)?;
            rebuild_styles(node, budget)?;
            pending_dirty
                .entry((handle.node(), handle.generation()))
                .and_modify(|flags| *flags |= STYLE_CLASS_DIRTY_FLAGS)
                .or_insert(STYLE_CLASS_DIRTY_FLAGS);
        }
        crate::rich_style_budget::release_rich(budget, updates_charge)?;
        self.style_context_changed = false;
        self.style_state_changed = false;
        Ok(())
    }

    pub(super) fn validate_style_state_evidence(&self) -> EngineResult<()> {
        for (node_id, (generation, _)) in &self.style_state_evidence {
            let Some(node) = self.nodes.get(&NodeId::new(*node_id).map_err(|_| {
                EngineError::invalid_input("style state evidence node ID is invalid")
            })?) else {
                return Err(EngineError::invalid_input(
                    "style state evidence references an absent node",
                ));
            };
            if node.handle.generation().get() != *generation {
                return Err(EngineError::invalid_input(
                    "style state evidence references a stale node generation",
                ));
            }
        }
        Ok(())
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
        if let Some((evidence_generation, evidence)) = self.style_state_evidence.get(&node_id.get())
        {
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
            let evidence = self.style_state_evidence.get(&source.get()).map(|(_, value)| value);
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
        let Some((_, evidence)) = self.style_state_evidence.get(&node_id.get()) else {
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
                .map(crate::UtilityVariantPrefix::raw)
                .collect::<Vec<_>>();
            if prefixes.is_empty() {
                active_tokens.push(token.body().to_owned());
            } else {
                active_tokens.push(format!("{}:{}", prefixes.join(":"), token.body()));
            }
        }
        Ok(active_tokens.join(" "))
    }

    pub(super) fn relationship_predicate_active(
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

    pub(super) fn local_predicate_active(
        &self,
        node: NodeId,
        predicate: &crate::StyleLocalVariantPredicate,
    ) -> bool {
        match predicate {
            crate::StyleLocalVariantPredicate::State(state) => self.state_active(node, *state),
            crate::StyleLocalVariantPredicate::Data { key, value } => {
                self.style_state_evidence
                    .get(&node.get())
                    .and_then(|(_, evidence)| evidence.data_state(key))
                    == Some(value.as_str())
            }
        }
    }

    pub(super) fn local_data_predicate_active(&self, node: NodeId, key: &str, value: &str) -> bool {
        self.style_state_evidence
            .get(&node.get())
            .and_then(|(_, evidence)| evidence.data_state(key))
            == Some(value)
    }

    pub(super) fn validate_overlay_owners(
        &self,
        overlays: &[LayoutOverlay],
    ) -> Result<(), LayoutError> {
        for overlay in overlays {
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
            let Some(owner) = self.nodes.get(&owner_id) else {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} does not exist", overlay.owner_id),
                ));
            };
            if owner.handle.node() != owner_id || owner.handle.generation().get() == 0 {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!(
                        "overlay owner {} has an invalid retained generation",
                        overlay.owner_id
                    ),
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

    pub(super) fn admit_custom_paint(
        &mut self,
        value: &ProtocolCustomPaintNodeValue,
    ) -> EngineResult<crate::CustomPaintNode> {
        let fallback = value.fallback.as_ref().ok_or_else(|| {
            EngineError::invalid_input("custom paint mutation requires an explicit fallback")
        })?;
        let registration = crate::CustomPaintRegistration::new(
            value.id.as_str(),
            value.revision,
            protocol_payload_kind(&value.payload),
            protocol_fallback(fallback),
        )
        .map_err(|error| EngineError::invalid_input(error.message()))?;
        if let Some(existing) = self.custom_paint_registry.get(value.id.as_str()) {
            if existing != &registration {
                return Err(EngineError::invalid_input(
                    "custom paint identity has a conflicting registration",
                ));
            }
        } else {
            self.custom_paint_registry
                .register(registration)
                .map_err(|error| EngineError::invalid_input(error.message()))?;
        }
        self.custom_paint_registry
            .instantiate(
                value.id.as_str(),
                value.revision,
                protocol_payload(&value.payload),
                crate::CustomPaintGeometry::new(
                    protocol_rect(value.bounds),
                    value.clip.map(protocol_rect),
                    protocol_rect(value.damage),
                ),
                protocol_semantics(&value.semantics)?,
            )
            .map_err(|error| EngineError::invalid_input(error.message()))
    }

    pub(super) fn ensure_property_limit(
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

    pub(super) fn ensure_text_limit(&self, text: &str) -> EngineResult<()> {
        if text.len() > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        Ok(())
    }

    pub(super) fn validate_invariants(&self) -> EngineResult<()> {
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

    pub(super) fn validate_depth(&self, id: NodeId, depth: usize) -> EngineResult<()> {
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

pub(super) fn parse_local_data_prefix(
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

pub(super) fn protocol_error(error: sytui_protocol::RevisionError) -> EngineError {
    EngineError::invalid_input(ProtocolError::from(error).to_string())
}

pub(super) fn protocol_payload_kind(
    payload: &ProtocolCustomPaintPayload,
) -> crate::CustomPaintPayloadKind {
    match payload {
        ProtocolCustomPaintPayload::Solid { .. } => crate::CustomPaintPayloadKind::Solid,
        ProtocolCustomPaintPayload::Text { .. } => crate::CustomPaintPayloadKind::Text,
        ProtocolCustomPaintPayload::Path { .. } => crate::CustomPaintPayloadKind::Path,
    }
}

pub(super) fn protocol_payload(payload: &ProtocolCustomPaintPayload) -> crate::CustomPaintPayload {
    match payload {
        ProtocolCustomPaintPayload::Solid { color } => {
            crate::CustomPaintPayload::Solid { color: protocol_color(*color) }
        }
        ProtocolCustomPaintPayload::Text { text } => {
            crate::CustomPaintPayload::Text { text: text.as_str().to_owned() }
        }
        ProtocolCustomPaintPayload::Path { commands, fill } => crate::CustomPaintPayload::Path {
            commands: commands.iter().copied().map(protocol_path_command).collect(),
            fill: protocol_color(*fill),
        },
    }
}

pub(super) fn protocol_path_command(
    command: ProtocolCustomPaintPathCommand,
) -> crate::CustomPaintPathCommand {
    match command {
        ProtocolCustomPaintPathCommand::MoveTo(point) => {
            crate::CustomPaintPathCommand::MoveTo(protocol_point(point))
        }
        ProtocolCustomPaintPathCommand::LineTo(point) => {
            crate::CustomPaintPathCommand::LineTo(protocol_point(point))
        }
        ProtocolCustomPaintPathCommand::QuadTo { control, to } => {
            crate::CustomPaintPathCommand::QuadTo {
                control: protocol_point(control),
                to: protocol_point(to),
            }
        }
        ProtocolCustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            crate::CustomPaintPathCommand::CubicTo {
                control_a: protocol_point(control_a),
                control_b: protocol_point(control_b),
                to: protocol_point(to),
            }
        }
        ProtocolCustomPaintPathCommand::Close => crate::CustomPaintPathCommand::Close,
    }
}

pub(super) fn protocol_color(color: sytui_protocol::CustomPaintColor) -> crate::PaintColor {
    crate::PaintColor::rgba(color.red, color.green, color.blue, color.alpha)
}

pub(super) fn protocol_point(point: sytui_protocol::CustomPaintPoint) -> crate::PaintPoint {
    crate::PaintPoint::new(point.x, point.y)
}

pub(super) fn protocol_rect(rect: sytui_protocol::ClipRect) -> crate::PaintRect {
    crate::PaintRect::new(rect.x, rect.y, rect.width, rect.height)
}

pub(super) fn protocol_fallback(
    fallback: &ProtocolCustomPaintFallback,
) -> crate::CustomPaintFallback {
    match fallback {
        ProtocolCustomPaintFallback::Cell(value) => crate::CustomPaintFallback::Cell(match value {
            ProtocolCustomPaintCellFallback::Solid { color } => {
                crate::CustomPaintCellFallback::Solid { color: protocol_color(*color) }
            }
            ProtocolCustomPaintCellFallback::Text { text, foreground, background } => {
                crate::CustomPaintCellFallback::Text {
                    text: text.as_str().to_owned(),
                    foreground: protocol_color(*foreground),
                    background: protocol_color(*background),
                }
            }
        }),
        ProtocolCustomPaintFallback::Unsupported { capability } => {
            crate::CustomPaintFallback::Unsupported {
                capability: match capability {
                    ProtocolCustomPaintCapability::KittyGraphics => {
                        crate::CustomPaintCapability::KittyGraphics
                    }
                },
            }
        }
    }
}

pub(super) fn protocol_semantics(
    semantics: &sytui_protocol::CustomPaintSemantics,
) -> EngineResult<crate::CustomPaintSemantics> {
    let role = match semantics.role {
        ProtocolCustomPaintSemanticRole::Graphic => crate::CustomPaintSemanticRole::Graphic,
        ProtocolCustomPaintSemanticRole::Text => crate::CustomPaintSemanticRole::Text,
        ProtocolCustomPaintSemanticRole::Status => crate::CustomPaintSemanticRole::Status,
        ProtocolCustomPaintSemanticRole::Image => crate::CustomPaintSemanticRole::Image,
    };
    let mut converted = crate::CustomPaintSemantics::with_role(role, semantics.label.as_str())
        .map_err(|error| EngineError::invalid_input(error.message()))?;
    if let Some(value) = &semantics.value {
        converted = converted
            .with_value(value.as_str())
            .map_err(|error| EngineError::invalid_input(error.message()))?;
    }
    if let Some(description) = &semantics.description {
        converted = converted
            .with_description(description.as_str())
            .map_err(|error| EngineError::invalid_input(error.message()))?;
    }
    Ok(converted)
}

pub(super) fn style_program_values(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    color_depth: crate::StyleColorDepth,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    super::style_rich::project_values(catalog, program, color_depth, budget, None)
}

pub(super) fn style_program_values_inner(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    color_depth: crate::StyleColorDepth,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    mut recorder: Option<&mut crate::inspection::StyleAssignmentRecorder>,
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
                let value = computed.value(property)?;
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
mod tests {
    use super::*;

    fn retained_values(source: &str, capture: bool) -> BTreeMap<String, PropertyValue> {
        let catalog = crate::canonical_style_catalog().expect("canonical catalog");
        let compilation = crate::compile_style_source(catalog, source).expect("style source");
        let theme = crate::StyleTheme::new();
        let program = if capture {
            crate::compile_style_program_with_inspection(catalog, &theme, &compilation)
                .expect("captured style program")
        } else {
            crate::compile_style_program(catalog, &theme, &compilation)
                .expect("ordinary style program")
        };
        style_program_values(catalog, &program, crate::StyleColorDepth::TrueColor, &mut None)
            .expect("retained style values")
    }

    #[test]
    fn style_program_retained_contextual_order_matches_with_or_without_capture() {
        for source in [
            "w-[12vw]",
            "w-4 w-[12vw]",
            "w-[12vw] w-4",
            "w-[12vw] w-(--width)",
            "min-w-[12vw]",
            "min-w-4 min-w-[12vw]",
        ] {
            assert_eq!(
                retained_values(source, false),
                retained_values(source, true),
                "inspection capture changed retained output for {source}"
            );
        }

        assert_eq!(retained_values("w-4 w-[12vw]", false), retained_values("w-[12vw]", false));
        assert_eq!(retained_values("w-[12vw] w-4", false), retained_values("w-4", false));
        assert_eq!(
            retained_values("w-[12vw] w-(--width)", false),
            retained_values("w-(--width)", false)
        );
        assert_eq!(
            retained_values("min-w-4 min-w-[12vw]", false),
            retained_values("min-w-4", false)
        );
    }
}
