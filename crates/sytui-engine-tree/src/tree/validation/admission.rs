//! Admission of protocol values into retained values: payloads, paths, colors and fallbacks.

use super::{
    BTreeMap, BTreeSet, EngineError, EngineResult, EngineState, LayoutError, LayoutOverlay, NodeId,
    NodeKind, PropertyValue, ProtocolCustomPaintCapability, ProtocolCustomPaintCellFallback,
    ProtocolCustomPaintFallback, ProtocolCustomPaintNodeValue, ProtocolCustomPaintPathCommand,
    ProtocolCustomPaintPayload, ProtocolCustomPaintSemanticRole, ProtocolError,
    SYNTHETIC_LAYOUT_ROOT_ID, StyleCatalog, StyleProgram, StyleRelationshipKind,
    StyleRelationshipPredicate,
};

impl EngineState {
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
                self.style_state_evidence
                    .get(&node.get())
                    .and_then(|(_, evidence)| evidence.data_state(key))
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
        self.style_state_evidence
            .get(&node.get())
            .and_then(|(_, evidence)| evidence.data_state(key))
            == Some(value)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(in super::super) fn validate_overlay_owners(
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

    pub(in super::super) fn admit_custom_paint(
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

pub(in super::super) fn protocol_error(error: sytui_protocol::RevisionError) -> EngineError {
    EngineError::invalid_input(ProtocolError::from(error).to_string())
}

pub(in super::super) fn protocol_payload_kind(
    payload: &ProtocolCustomPaintPayload,
) -> crate::CustomPaintPayloadKind {
    match payload {
        ProtocolCustomPaintPayload::Solid { .. } => crate::CustomPaintPayloadKind::Solid,
        ProtocolCustomPaintPayload::Text { .. } => crate::CustomPaintPayloadKind::Text,
        ProtocolCustomPaintPayload::Path { .. } => crate::CustomPaintPayloadKind::Path,
    }
}

pub(in super::super) fn protocol_payload(
    payload: &ProtocolCustomPaintPayload,
) -> crate::CustomPaintPayload {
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

pub(in super::super) fn protocol_path_command(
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

pub(in super::super) fn protocol_color(
    color: sytui_protocol::CustomPaintColor,
) -> crate::PaintColor {
    crate::PaintColor::rgba(color.red, color.green, color.blue, color.alpha)
}

pub(in super::super) fn protocol_point(
    point: sytui_protocol::CustomPaintPoint,
) -> crate::PaintPoint {
    crate::PaintPoint::new(point.x, point.y)
}

pub(in super::super) fn protocol_rect(rect: sytui_protocol::ClipRect) -> crate::PaintRect {
    crate::PaintRect::new(rect.x, rect.y, rect.width, rect.height)
}

pub(in super::super) fn protocol_fallback(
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

pub(in super::super) fn protocol_semantics(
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

pub(in super::super) fn style_program_values(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    color_depth: crate::StyleColorDepth,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    super::super::style_rich::project_values(catalog, program, color_depth, budget, None)
}
