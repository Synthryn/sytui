use super::{
    BindingError, BindingResult, BoundedText, ClipRect, CustomPaintCapability,
    CustomPaintCellFallback, CustomPaintError, CustomPaintFallback, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintSemanticRole,
    CustomPaintSemantics, NativeCustomPaintCellFallback, NativeCustomPaintColor,
    NativeCustomPaintFallback, NativeCustomPaintNodeValue, NativeCustomPaintPathCommand,
    NativeCustomPaintPayload, NativeCustomPaintPoint, NativeCustomPaintRect,
    NativeCustomPaintRegistrationInput, NativeCustomPaintSemantics, PROTOCOL_CUSTOM_PAINT_ID_BYTES,
    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES, PaintColor, PaintPoint, PaintRect,
    ProtocolCustomPaintCellFallback, ProtocolCustomPaintColor, ProtocolCustomPaintFallback,
    ProtocolCustomPaintNodeValue, ProtocolCustomPaintPathCommand, ProtocolCustomPaintPayload,
    ProtocolCustomPaintSemanticRole, ProtocolCustomPaintSemantics, RawNumber, RawString, Revision,
};

pub(super) fn cast_string(value: &RawString<'_>, label: &str) -> BindingResult<String> {
    String::try_from(value.value.into_utf8().map_err(|_| raw_error(label))?)
        .map_err(|_| raw_error(label))
}

pub(super) fn parse_identifier_value(value: RawString<'_>, label: &str) -> BindingResult<u64> {
    parse_identifier(&cast_string(&value, label)?, label)
}

pub(super) fn raw_u32(value: RawNumber<'_>, label: &str) -> BindingResult<u32> {
    value.value.get_uint32().map_err(|_| raw_error(label))
}

pub(super) fn raw_i32(value: RawNumber<'_>, label: &str) -> BindingResult<i32> {
    value.value.get_int32().map_err(|_| raw_error(label))
}

pub(super) fn fits_i32(value: f64) -> bool {
    value >= f64::from(i32::MIN) && value <= f64::from(i32::MAX)
}

pub(super) fn fits_u32(value: f64) -> bool {
    (0.0..=f64::from(u32::MAX)).contains(&value)
}

pub(super) fn raw_error(label: &str) -> BindingError {
    BindingError::invalid_input(format!("custom paint {label} is malformed"))
}

pub(super) fn limit_error(label: &str, value: usize, maximum: usize) -> BindingError {
    BindingError::invalid_input(format!("{label} {value} exceeds maximum {maximum}"))
}

impl NativeCustomPaintRegistrationInput {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintRegistration> {
        let revision = parse_revision(&self.revision)?;
        let payload = parse_payload_kind(&self.payload)?;
        let fallback = self.fallback.map(NativeCustomPaintFallback::into_engine).transpose()?;
        CustomPaintRegistration::try_new(self.id, revision, payload, fallback)
            .map_err(custom_paint_binding_error)
    }
}

impl NativeCustomPaintNodeValue {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintNodeValue> {
        let id =
            bounded_protocol_text(&self.id, PROTOCOL_CUSTOM_PAINT_ID_BYTES, "custom paint id")?;
        let revision = parse_revision(&self.revision)?;
        let payload = self.payload.into_protocol()?;
        let bounds = protocol_rect(self.bounds);
        let clip = self.clip.map(protocol_rect);
        let damage = protocol_rect(self.damage);
        let semantics = self.semantics.into_protocol()?;
        let fallback = Some(self.fallback.into_protocol()?);
        ProtocolCustomPaintNodeValue::new(
            id, revision, payload, bounds, clip, damage, semantics, fallback,
        )
        .map_err(protocol_custom_paint_error)
    }
}

impl NativeCustomPaintPayload {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintPayload> {
        match self.kind.as_str() {
            "solid" => Ok(CustomPaintPayload::Solid {
                color: required(self.color, "solid color")?.into_engine()?,
            }),
            "text" => Ok(CustomPaintPayload::Text { text: required(self.text, "text payload")? }),
            "path" => {
                let commands = required(self.commands, "path commands")?
                    .into_iter()
                    .map(NativeCustomPaintPathCommand::into_engine)
                    .collect::<BindingResult<Vec<_>>>()?;
                Ok(CustomPaintPayload::Path {
                    commands,
                    fill: required(self.fill, "path fill color")?.into_engine()?,
                })
            }
            _ => Err(BindingError::invalid_input(format!(
                "custom paint payload kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPayload {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintPayload> {
        match self.kind.as_str() {
            "solid" => Ok(ProtocolCustomPaintPayload::Solid {
                color: required(self.color, "solid color")?.into_protocol()?,
            }),
            "text" => Ok(ProtocolCustomPaintPayload::Text {
                text: bounded_protocol_text(
                    &required(self.text, "text payload")?,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint text payload",
                )?,
            }),
            "path" => {
                let commands = required(self.commands, "path commands")?
                    .into_iter()
                    .map(NativeCustomPaintPathCommand::into_protocol)
                    .collect::<BindingResult<Vec<_>>>()?;
                Ok(ProtocolCustomPaintPayload::Path {
                    commands,
                    fill: required(self.fill, "path fill color")?.into_protocol()?,
                })
            }
            _ => Err(BindingError::invalid_input(format!(
                "custom paint payload kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPathCommand {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintPathCommand> {
        match self.kind.as_str() {
            "move-to" | "moveTo" | "move" => Ok(CustomPaintPathCommand::MoveTo(
                required(self.point, "move-to point")?.into_engine(),
            )),
            "line-to" | "lineTo" | "line" => Ok(CustomPaintPathCommand::LineTo(
                required(self.point, "line-to point")?.into_engine(),
            )),
            "quad-to" | "quadTo" | "quad" => Ok(CustomPaintPathCommand::QuadTo {
                control: required(self.control, "quad-to control point")?.into_engine(),
                to: required(self.to, "quad-to endpoint")?.into_engine(),
            }),
            "cubic-to" | "cubicTo" | "cubic" => Ok(CustomPaintPathCommand::CubicTo {
                control_a: required(
                    self.control_a.or(self.control),
                    "cubic-to first control point",
                )?
                .into_engine(),
                control_b: required(self.control_b, "cubic-to second control point")?.into_engine(),
                to: required(self.to, "cubic-to endpoint")?.into_engine(),
            }),
            "close" => Ok(CustomPaintPathCommand::Close),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint path command kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintPathCommand {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintPathCommand> {
        match self.kind.as_str() {
            "move-to" | "moveTo" | "move" => Ok(ProtocolCustomPaintPathCommand::MoveTo(
                required(self.point, "move-to point")?.into_protocol(),
            )),
            "line-to" | "lineTo" | "line" => Ok(ProtocolCustomPaintPathCommand::LineTo(
                required(self.point, "line-to point")?.into_protocol(),
            )),
            "quad-to" | "quadTo" | "quad" => Ok(ProtocolCustomPaintPathCommand::QuadTo {
                control: required(self.control, "quad-to control point")?.into_protocol(),
                to: required(self.to, "quad-to endpoint")?.into_protocol(),
            }),
            "cubic-to" | "cubicTo" | "cubic" => Ok(ProtocolCustomPaintPathCommand::CubicTo {
                control_a: required(
                    self.control_a.or(self.control),
                    "cubic-to first control point",
                )?
                .into_protocol(),
                control_b: required(self.control_b, "cubic-to second control point")?
                    .into_protocol(),
                to: required(self.to, "cubic-to endpoint")?.into_protocol(),
            }),
            "close" => Ok(ProtocolCustomPaintPathCommand::Close),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint path command kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintFallback {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintFallback> {
        match self.kind.as_str() {
            "cell" => {
                Ok(CustomPaintFallback::cell(required(self.cell, "cell fallback")?.into_engine()?))
            }
            "unsupported" => Ok(CustomPaintFallback::unsupported(parse_capability(&required(
                self.capability,
                "fallback capability",
            )?)?)),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintFallback {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintFallback> {
        match self.kind.as_str() {
            "cell" => Ok(ProtocolCustomPaintFallback::Cell(
                required(self.cell, "cell fallback")?.into_protocol()?,
            )),
            "unsupported" => Ok(ProtocolCustomPaintFallback::Unsupported {
                capability: parse_protocol_capability(&required(
                    self.capability,
                    "fallback capability",
                )?)?,
            }),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintCellFallback {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintCellFallback> {
        match self.kind.as_str() {
            "solid" => Ok(CustomPaintCellFallback::solid(
                required(self.color, "solid cell fallback color")?.into_engine()?,
            )),
            "text" => Ok(CustomPaintCellFallback::text(
                required(self.text, "text cell fallback")?,
                required(self.foreground, "text fallback foreground")?.into_engine()?,
                required(self.background, "text fallback background")?.into_engine()?,
            )
            .map_err(custom_paint_binding_error)?),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint cell fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintCellFallback {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintCellFallback> {
        match self.kind.as_str() {
            "solid" => Ok(ProtocolCustomPaintCellFallback::Solid {
                color: required(self.color, "solid cell fallback color")?.into_protocol()?,
            }),
            "text" => Ok(ProtocolCustomPaintCellFallback::Text {
                text: bounded_protocol_text(
                    &required(self.text, "text cell fallback")?,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint fallback text",
                )?,
                foreground: required(self.foreground, "text fallback foreground")?
                    .into_protocol()?,
                background: required(self.background, "text fallback background")?
                    .into_protocol()?,
            }),
            _ => Err(BindingError::invalid_input(format!(
                "custom paint cell fallback kind {} is unsupported",
                self.kind
            ))),
        }
    }
}

impl NativeCustomPaintSemantics {
    pub(super) fn into_engine(self) -> BindingResult<CustomPaintSemantics> {
        let role = match self.role.as_str() {
            "graphic" => CustomPaintSemanticRole::Graphic,
            "text" => CustomPaintSemanticRole::Text,
            "status" => CustomPaintSemanticRole::Status,
            "image" => CustomPaintSemanticRole::Image,
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint semantic role {} is unsupported",
                    self.role
                )));
            }
        };
        let semantics = CustomPaintSemantics::with_role(role, self.label)
            .map_err(custom_paint_binding_error)?;
        let semantics = match self.value {
            Some(value) => semantics.with_value(value).map_err(custom_paint_binding_error)?,
            None => semantics,
        };
        match self.description {
            Some(description) => {
                semantics.with_description(description).map_err(custom_paint_binding_error)
            }
            None => Ok(semantics),
        }
    }
}

impl NativeCustomPaintSemantics {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintSemantics> {
        let role = match self.role.as_str() {
            "graphic" => ProtocolCustomPaintSemanticRole::Graphic,
            "text" => ProtocolCustomPaintSemanticRole::Text,
            "status" => ProtocolCustomPaintSemanticRole::Status,
            "image" => ProtocolCustomPaintSemanticRole::Image,
            _ => {
                return Err(BindingError::invalid_input(format!(
                    "custom paint semantic role {} is unsupported",
                    self.role
                )));
            }
        };
        let label = bounded_protocol_text(
            &self.label,
            PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
            "custom paint semantic label",
        )?;
        let semantics = ProtocolCustomPaintSemantics::with_role(role, label)
            .map_err(protocol_custom_paint_error)?;
        let semantics = match self.value {
            Some(value) => semantics
                .with_value(bounded_protocol_text(
                    &value,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint semantic value",
                )?)
                .map_err(protocol_custom_paint_error)?,
            None => semantics,
        };
        match self.description {
            Some(description) => semantics
                .with_description(bounded_protocol_text(
                    &description,
                    PROTOCOL_CUSTOM_PAINT_TEXT_BYTES,
                    "custom paint semantic description",
                )?)
                .map_err(protocol_custom_paint_error),
            None => Ok(semantics),
        }
    }
}

impl NativeCustomPaintColor {
    pub(super) fn into_engine(self) -> BindingResult<PaintColor> {
        Ok(PaintColor::rgba(
            channel(self.red, "red")?,
            channel(self.green, "green")?,
            channel(self.blue, "blue")?,
            channel(self.alpha.unwrap_or(u32::from(u8::MAX)), "alpha")?,
        ))
    }
}

impl NativeCustomPaintColor {
    pub(super) fn into_protocol(self) -> BindingResult<ProtocolCustomPaintColor> {
        Ok(ProtocolCustomPaintColor::rgba(
            channel(self.red, "red")?,
            channel(self.green, "green")?,
            channel(self.blue, "blue")?,
            channel(self.alpha.unwrap_or(u32::from(u8::MAX)), "alpha")?,
        ))
    }
}

impl NativeCustomPaintPoint {
    const fn into_engine(self) -> PaintPoint {
        PaintPoint::new(self.x, self.y)
    }
}

impl NativeCustomPaintPoint {
    const fn into_protocol(self) -> sytui_protocol::CustomPaintPoint {
        sytui_protocol::CustomPaintPoint::new(self.x, self.y)
    }
}

impl NativeCustomPaintRect {
    pub(super) const fn into_engine(self) -> PaintRect {
        PaintRect::new(self.x, self.y, self.width, self.height)
    }
}

pub(super) const fn protocol_rect(rect: NativeCustomPaintRect) -> ClipRect {
    ClipRect::new(rect.x, rect.y, rect.width, rect.height)
}

fn bounded_protocol_text(value: &str, maximum: u32, label: &str) -> BindingResult<BoundedText> {
    BoundedText::try_from_str(value, maximum)
        .map_err(|error| BindingError::invalid_input(format!("{label}: {error}")))
}

fn parse_identifier(value: &str, label: &str) -> BindingResult<u64> {
    value.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!(
            "custom paint {label} must be an unsigned 64-bit integer"
        ))
    })
}

fn parse_protocol_capability(value: &str) -> BindingResult<sytui_protocol::CustomPaintCapability> {
    match value {
        "kitty" => Ok(sytui_protocol::CustomPaintCapability::KittyGraphics),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint capability {value} is unsupported"
        ))),
    }
}

fn protocol_custom_paint_error(error: sytui_protocol::ProtocolError) -> BindingError {
    BindingError::invalid_input(format!("custom paint admission failed: {error}"))
}

pub(super) fn parse_revision(value: &str) -> BindingResult<Revision> {
    value
        .parse()
        .map_err(|_| BindingError::invalid_input("custom paint revision must be major.minor"))
}

fn parse_payload_kind(value: &str) -> BindingResult<CustomPaintPayloadKind> {
    match value {
        "solid" => Ok(CustomPaintPayloadKind::Solid),
        "text" => Ok(CustomPaintPayloadKind::Text),
        "path" => Ok(CustomPaintPayloadKind::Path),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint payload kind {value} is unsupported"
        ))),
    }
}

fn parse_capability(value: &str) -> BindingResult<CustomPaintCapability> {
    match value {
        "kitty" => Ok(CustomPaintCapability::KittyGraphics),
        _ => Err(BindingError::invalid_input(format!(
            "custom paint capability {value} is unsupported"
        ))),
    }
}

fn channel(value: u32, label: &str) -> BindingResult<u8> {
    u8::try_from(value).map_err(|_| {
        BindingError::invalid_input(format!("custom paint {label} channel is out of range"))
    })
}

fn required<Value>(value: Option<Value>, label: &str) -> BindingResult<Value> {
    value.ok_or_else(|| BindingError::invalid_input(format!("custom paint {label} is required")))
}

pub(super) fn custom_paint_error(error: CustomPaintError) -> napi::Error {
    napi::Error::from(custom_paint_binding_error(error))
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Result conversion consumes the engine error at the binding boundary."
)]
pub(super) fn custom_paint_binding_error(error: CustomPaintError) -> BindingError {
    BindingError::invalid_input(format!("custom paint admission failed: {}", error.message()))
}
