use super::validation::{cast_string, custom_paint_binding_error, raw_error, raw_i32, raw_u32};
use super::{
    BindingError, BindingResult, CustomPaintCellFallback, CustomPaintFallback, CustomPaintNode,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintRegistration, CustomPaintSemantics,
    HostHandle, NativeCustomPaintCellFallback, NativeCustomPaintColor, NativeCustomPaintFallback,
    NativeCustomPaintMutation, NativeCustomPaintNode, NativeCustomPaintNodeRequest,
    NativeCustomPaintNodeValue, NativeCustomPaintPathCommand, NativeCustomPaintPayload,
    NativeCustomPaintPoint, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintSemantics, NativeCustomPaintUsage,
    NodeGeneration, NodeId, PaintColor, PaintPoint, PaintRect, RawCellFallback, RawColor,
    RawFallback, RawMutation, RawNode, RawPathCommand, RawPayload, RawPoint, RawRect,
    RawRegistration, RawSemantics, RawString, SessionId, TransactionId,
};

/// Materialize one preflighted raw mutation into the protocol value model.
pub fn materialize_mutation(raw: RawMutation<'_>) -> BindingResult<NativeCustomPaintMutation> {
    let value = raw
        .value
        .map(materialize_node_value)
        .transpose()?
        .map(NativeCustomPaintNodeValue::into_protocol)
        .transpose()?;
    let session = SessionId::new(raw.session)
        .map_err(|error| BindingError::invalid_input(format!("custom paint session: {error}")))?;
    let node = NodeId::new(raw.node)
        .map_err(|error| BindingError::invalid_input(format!("custom paint node: {error}")))?;
    let generation = NodeGeneration::new(raw.generation).map_err(|error| {
        BindingError::invalid_input(format!("custom paint generation: {error}"))
    })?;
    let transaction = TransactionId::new(raw.transaction).map_err(|error| {
        BindingError::invalid_input(format!("custom paint transaction: {error}"))
    })?;
    Ok(NativeCustomPaintMutation {
        handle: HostHandle::new(session, node, generation),
        transaction,
        value,
    })
}

pub(super) fn materialize_registration(
    raw: RawRegistration<'_>,
) -> BindingResult<NativeCustomPaintRegistrationInput> {
    Ok(NativeCustomPaintRegistrationInput {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: cast_string(&raw.payload, "custom paint payload kind")?,
        fallback: raw.fallback.map(RawFallback::into_native).transpose()?,
    })
}

pub(super) fn materialize_node(raw: RawNode<'_>) -> BindingResult<NativeCustomPaintNodeRequest> {
    Ok(NativeCustomPaintNodeRequest {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: raw.payload.into_native()?,
        bounds: raw.bounds.into_native()?,
        clip: raw.clip.map(RawRect::into_native).transpose()?,
        damage: raw.damage.into_native()?,
        semantics: raw.semantics.into_native()?,
    })
}

pub(super) fn materialize_node_value(
    raw: RawNode<'_>,
) -> BindingResult<NativeCustomPaintNodeValue> {
    Ok(NativeCustomPaintNodeValue {
        id: cast_string(&raw.id, "custom paint id")?,
        revision: cast_string(&raw.revision, "custom paint revision")?,
        payload: raw.payload.into_native()?,
        bounds: raw.bounds.into_native()?,
        clip: raw.clip.map(RawRect::into_native).transpose()?,
        damage: raw.damage.into_native()?,
        semantics: raw.semantics.into_native()?,
        fallback: raw.fallback.ok_or_else(|| raw_error("custom paint fallback"))?.into_native()?,
    })
}

impl RawPayload<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPayload> {
        let kind = cast_string(&self.kind, "custom paint payload kind")?;
        Ok(match kind.as_str() {
            "solid" => NativeCustomPaintPayload {
                kind,
                color: Some(self.color.ok_or_else(|| raw_error("solid color"))?.into_native()?),
                text: None,
                commands: None,
                fill: None,
            },
            "text" => NativeCustomPaintPayload {
                kind,
                color: None,
                text: Some(
                    self.text
                        .ok_or_else(|| raw_error("text payload"))?
                        .into_native("custom paint text payload")?,
                ),
                commands: None,
                fill: None,
            },
            "path" => NativeCustomPaintPayload {
                kind,
                color: None,
                text: None,
                commands: Some(
                    self.commands
                        .ok_or_else(|| raw_error("path commands"))?
                        .into_iter()
                        .map(RawPathCommand::into_native)
                        .collect::<BindingResult<Vec<_>>>()?,
                ),
                fill: Some(self.fill.ok_or_else(|| raw_error("path fill color"))?.into_native()?),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint payload kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawPathCommand<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPathCommand> {
        let kind = cast_string(&self.kind, "custom paint path command kind")?;
        Ok(match kind.as_str() {
            "move-to" | "line-to" => NativeCustomPaintPathCommand {
                kind,
                point: Some(self.point.ok_or_else(|| raw_error("path point"))?.into_native()?),
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
            "quad-to" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: Some(
                    self.control
                        .ok_or_else(|| raw_error("quad-to control point"))?
                        .into_native()?,
                ),
                control_a: None,
                control_b: None,
                to: Some(self.to.ok_or_else(|| raw_error("quad-to endpoint"))?.into_native()?),
            },
            "cubic-to" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: None,
                control_a: Some(
                    self.control_a
                        .or(self.control)
                        .ok_or_else(|| raw_error("cubic-to first control point"))?
                        .into_native()?,
                ),
                control_b: Some(
                    self.control_b
                        .ok_or_else(|| raw_error("cubic-to second control point"))?
                        .into_native()?,
                ),
                to: Some(self.to.ok_or_else(|| raw_error("cubic-to endpoint"))?.into_native()?),
            },
            "close" => NativeCustomPaintPathCommand {
                kind,
                point: None,
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint path command kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawFallback<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintFallback> {
        let kind = cast_string(&self.kind, "custom paint fallback kind")?;
        Ok(match kind.as_str() {
            "cell" => NativeCustomPaintFallback {
                kind,
                cell: Some(self.cell.ok_or_else(|| raw_error("cell fallback"))?.into_native()?),
                capability: None,
            },
            "unsupported" => NativeCustomPaintFallback {
                kind,
                cell: None,
                capability: Some(
                    self.capability
                        .ok_or_else(|| raw_error("fallback capability"))?
                        .into_native("custom paint capability")?,
                ),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint fallback kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawCellFallback<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintCellFallback> {
        let kind = cast_string(&self.kind, "custom paint cell fallback kind")?;
        Ok(match kind.as_str() {
            "solid" => NativeCustomPaintCellFallback {
                kind,
                color: Some(
                    self.color
                        .ok_or_else(|| raw_error("solid cell fallback color"))?
                        .into_native()?,
                ),
                text: None,
                foreground: None,
                background: None,
            },
            "text" => NativeCustomPaintCellFallback {
                kind,
                color: None,
                text: Some(
                    self.text
                        .ok_or_else(|| raw_error("text cell fallback"))?
                        .into_native("custom paint fallback text")?,
                ),
                foreground: Some(
                    self.foreground
                        .ok_or_else(|| raw_error("text fallback foreground"))?
                        .into_native()?,
                ),
                background: Some(
                    self.background
                        .ok_or_else(|| raw_error("text fallback background"))?
                        .into_native()?,
                ),
            },
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint cell fallback kind {kind} is unsupported"
                )));
            }
        })
    }
}

impl RawSemantics<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintSemantics> {
        Ok(NativeCustomPaintSemantics {
            role: self.role.into_native("custom paint semantic role")?,
            label: self.label.into_native("custom paint semantic label")?,
            value: self
                .value
                .map(|value| value.into_native("custom paint semantic value"))
                .transpose()?,
            description: self
                .description
                .map(|value| value.into_native("custom paint semantic description"))
                .transpose()?,
        })
    }
}

impl RawColor<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintColor> {
        Ok(NativeCustomPaintColor {
            red: raw_u32(self.red, "custom paint red channel")?,
            green: raw_u32(self.green, "custom paint green channel")?,
            blue: raw_u32(self.blue, "custom paint blue channel")?,
            alpha: self
                .alpha
                .map(|value| raw_u32(value, "custom paint alpha channel"))
                .transpose()?,
        })
    }
}

impl RawPoint<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintPoint> {
        Ok(NativeCustomPaintPoint {
            x: raw_i32(self.x, "custom paint point x")?,
            y: raw_i32(self.y, "custom paint point y")?,
        })
    }
}

impl RawRect<'_> {
    fn into_native(self) -> BindingResult<NativeCustomPaintRect> {
        Ok(NativeCustomPaintRect {
            x: raw_i32(self.x, "custom paint rectangle x")?,
            y: raw_i32(self.y, "custom paint rectangle y")?,
            width: raw_u32(self.width, "custom paint rectangle width")?,
            height: raw_u32(self.height, "custom paint rectangle height")?,
        })
    }
}

impl RawString<'_> {
    fn into_native(self, label: &str) -> BindingResult<String> {
        cast_string(&self, label)
    }
}

pub(super) fn native_registration(
    registration: &CustomPaintRegistration,
) -> NativeCustomPaintRegistration {
    NativeCustomPaintRegistration {
        contract_id: registration.contract_id().to_owned(),
        id: registration.id().as_str().to_owned(),
        revision: registration.revision().to_string(),
        payload: registration.payload_kind().as_str().to_owned(),
        fallback: registration.fallback().map(native_fallback),
    }
}

pub(super) fn native_node(node: &CustomPaintNode) -> BindingResult<NativeCustomPaintNode> {
    let usage = node.usage().map_err(custom_paint_binding_error)?;
    Ok(NativeCustomPaintNode {
        contract_id: node.registration().contract_id().to_owned(),
        id: node.id().as_str().to_owned(),
        revision: node.revision().to_string(),
        payload_kind: node.payload_kind().as_str().to_owned(),
        payload: native_payload(node.payload()),
        bounds: native_rect(node.bounds()),
        clip: node.clip().map(native_rect),
        damage: native_rect(node.damage()),
        visible_bounds: node.visible_bounds().map(native_rect),
        semantics: native_semantics(node.semantics()),
        fallback: node.fallback().map(native_fallback),
        required_capability: node
            .required_capability()
            .map(|capability| capability.as_str().to_owned()),
        registered: node.is_registered(),
        usage: native_usage(usage)?,
    })
}

fn native_payload(payload: &CustomPaintPayload) -> NativeCustomPaintPayload {
    match payload {
        CustomPaintPayload::Solid { color } => NativeCustomPaintPayload {
            kind: String::from("solid"),
            color: Some(native_color(*color)),
            text: None,
            commands: None,
            fill: None,
        },
        CustomPaintPayload::Text { text } => NativeCustomPaintPayload {
            kind: String::from("text"),
            color: None,
            text: Some(text.clone()),
            commands: None,
            fill: None,
        },
        CustomPaintPayload::Path { commands, fill } => NativeCustomPaintPayload {
            kind: String::from("path"),
            color: None,
            text: None,
            commands: Some(commands.iter().map(native_path_command).collect()),
            fill: Some(native_color(*fill)),
        },
    }
}

fn native_path_command(command: &CustomPaintPathCommand) -> NativeCustomPaintPathCommand {
    match command {
        CustomPaintPathCommand::MoveTo(point) => NativeCustomPaintPathCommand {
            kind: String::from("move-to"),
            point: Some(native_point(*point)),
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
        CustomPaintPathCommand::LineTo(point) => NativeCustomPaintPathCommand {
            kind: String::from("line-to"),
            point: Some(native_point(*point)),
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
        CustomPaintPathCommand::QuadTo { control, to } => NativeCustomPaintPathCommand {
            kind: String::from("quad-to"),
            point: None,
            control: Some(native_point(*control)),
            control_a: None,
            control_b: None,
            to: Some(native_point(*to)),
        },
        CustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            NativeCustomPaintPathCommand {
                kind: String::from("cubic-to"),
                point: None,
                control: None,
                control_a: Some(native_point(*control_a)),
                control_b: Some(native_point(*control_b)),
                to: Some(native_point(*to)),
            }
        }
        CustomPaintPathCommand::Close => NativeCustomPaintPathCommand {
            kind: String::from("close"),
            point: None,
            control: None,
            control_a: None,
            control_b: None,
            to: None,
        },
    }
}

fn native_fallback(fallback: &CustomPaintFallback) -> NativeCustomPaintFallback {
    match fallback {
        CustomPaintFallback::Cell(cell) => NativeCustomPaintFallback {
            kind: String::from("cell"),
            cell: Some(native_cell_fallback(cell)),
            capability: None,
        },
        CustomPaintFallback::Unsupported { capability } => NativeCustomPaintFallback {
            kind: String::from("unsupported"),
            cell: None,
            capability: Some(capability.as_str().to_owned()),
        },
    }
}

fn native_cell_fallback(fallback: &CustomPaintCellFallback) -> NativeCustomPaintCellFallback {
    match fallback {
        CustomPaintCellFallback::Solid { color } => NativeCustomPaintCellFallback {
            kind: String::from("solid"),
            color: Some(native_color(*color)),
            text: None,
            foreground: None,
            background: None,
        },
        CustomPaintCellFallback::Text { text, foreground, background } => {
            NativeCustomPaintCellFallback {
                kind: String::from("text"),
                color: None,
                text: Some(text.clone()),
                foreground: Some(native_color(*foreground)),
                background: Some(native_color(*background)),
            }
        }
    }
}

fn native_semantics(semantics: &CustomPaintSemantics) -> NativeCustomPaintSemantics {
    NativeCustomPaintSemantics {
        role: semantics.role().as_str().to_owned(),
        label: semantics.label().to_owned(),
        value: semantics.value().map(ToOwned::to_owned),
        description: semantics.description().map(ToOwned::to_owned),
    }
}

fn native_color(color: PaintColor) -> NativeCustomPaintColor {
    NativeCustomPaintColor {
        red: u32::from(color.red),
        green: u32::from(color.green),
        blue: u32::from(color.blue),
        alpha: Some(u32::from(color.alpha)),
    }
}

const fn native_point(point: PaintPoint) -> NativeCustomPaintPoint {
    NativeCustomPaintPoint { x: point.x, y: point.y }
}

const fn native_rect(rect: PaintRect) -> NativeCustomPaintRect {
    NativeCustomPaintRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

fn native_usage(usage: sytui_engine::CustomPaintUsage) -> BindingResult<NativeCustomPaintUsage> {
    Ok(NativeCustomPaintUsage {
        payload_bytes: u32::try_from(usage.payload_bytes()).map_err(|_| {
            BindingError::internal("custom paint payload usage exceeds Node-API range")
        })?,
        path_commands: u32::try_from(usage.path_commands()).map_err(|_| {
            BindingError::internal("custom paint path usage exceeds Node-API range")
        })?,
        text_bytes: u32::try_from(usage.text_bytes()).map_err(|_| {
            BindingError::internal("custom paint text usage exceeds Node-API range")
        })?,
        semantic_bytes: u32::try_from(usage.semantic_bytes()).map_err(|_| {
            BindingError::internal("custom paint semantic usage exceeds Node-API range")
        })?,
    })
}
