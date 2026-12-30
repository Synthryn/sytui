//! Admission of protocol custom paint values into retained nodes.

use sytui_protocol::{
    CustomPaintCapability as ProtocolCustomPaintCapability,
    CustomPaintCellFallback as ProtocolCustomPaintCellFallback,
    CustomPaintFallback as ProtocolCustomPaintFallback,
    CustomPaintNodeValue as ProtocolCustomPaintNodeValue,
    CustomPaintPathCommand as ProtocolCustomPaintPathCommand,
    CustomPaintPayload as ProtocolCustomPaintPayload,
    CustomPaintSemanticRole as ProtocolCustomPaintSemanticRole,
};

use super::super::{EngineError, EngineResult, EngineState};

impl EngineState {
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
