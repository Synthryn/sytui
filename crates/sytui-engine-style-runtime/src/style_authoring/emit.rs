use super::{
    AuthoringError, AuthoringResult,
    colors::{Colors, Mode},
    fields::{self, Fields},
    layer::{Layer, enumeration},
    patch::{self, Patch},
};
use crate::RichStyleScope;
use crate::{
    LayoutLength, PaintColor, PaintPoint, RichStyleBudget, StyleCascadeLayer, StyleGradient,
    StyleGradientStop, StylePaintColor, StyleSemanticColor, StyleShadow, StyleValue,
};
use sytui_protocol::StyleAuthoringValue;

pub(super) fn apply(
    mut patch: Patch<'_>,
    layer: &mut Layer<'_>,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<()> {
    let mut inline_overflow = [None; 3];
    if let Some(mut layout) = patch.layout.take() {
        for index in 0..21 {
            let Some(value) = layout.take(index) else {
                continue;
            };
            if layer.kind == StyleCascadeLayer::Inline && (12..=14).contains(&index) {
                inline_overflow[index - 12] = Some(fields::text(value.clone(), "inline overflow")?);
            }
            layout_value(index, value, layer, budget)?;
        }
    }
    if let Some(mut paint) = patch.paint.take() {
        for index in 0..14 {
            if let Some(value) = paint.take(index) {
                paint_value(index, value, layer, colors, budget)?;
            }
        }
    }
    for (index, (name, value)) in
        ["overflow", "overflow-x", "overflow-y"].into_iter().zip(inline_overflow).enumerate()
    {
        if let Some(value) = value {
            if index == 0 {
                overflow(value, layer, budget)?;
            } else {
                layer.set(name, enumeration(value, budget)?, budget)?;
            }
        }
    }
    if let Some(mut interaction) = patch.interaction.take() {
        for (index, name) in ["disabled", "focusable", "pointer-events"].into_iter().enumerate() {
            if let Some(value) = interaction.take(index) {
                let value = if index == 2 {
                    enumeration(fields::text(value, "pointerEvents")?, budget)?
                } else {
                    StyleValue::Boolean(fields::boolean(value, "interaction")?)
                };
                layer.set(name, value, budget)?;
            }
        }
    }
    if let Some(value) = patch.glyph_profile {
        layer.set("glyph-profile", enumeration(value, budget)?, budget)?;
    }
    Ok(())
}

fn layout_value(
    index: usize,
    value: StyleAuthoringValue<'_>,
    layer: &mut Layer<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<()> {
    match index {
        0 | 4 | 5 | 6 | 13 | 14 => {
            let name = match index {
                0 => "direction",
                4 => "justify-content",
                5 => "align-items",
                6 => "text-align",
                13 => "overflow-x",
                _ => "overflow-y",
            };
            layer.set(
                name,
                enumeration(fields::text(value, "layout keyword")?, budget)?,
                budget,
            )?;
        }
        1 | 2 => layer.set(
            if index == 1 { "width" } else { "height" },
            StyleValue::Length(patch::length(value)?),
            budget,
        )?,
        7 => {
            let value = patch::dimension(value, "padding")?;
            for name in
                ["padding", "padding-top", "padding-right", "padding-bottom", "padding-left"]
            {
                layer.set(name, StyleValue::Length(LayoutLength::Fixed(value)), budget)?;
            }
        }
        18 | 19 => layer.set(
            if index == 18 { "flex-grow" } else { "flex-shrink" },
            StyleValue::Integer(i64::from(patch::dimension(value, "flex weight")?)),
            budget,
        )?,
        20 => layer.set("flex-basis", StyleValue::Length(patch::flex_basis(value)?), budget)?,
        12 => overflow(fields::text(value, "overflow")?, layer, budget)?,
        15 => layer.set(
            "scrollbar-width",
            StyleValue::Integer(i64::from(patch::dimension(value, "scrollbarWidth")?)),
            budget,
        )?,
        _ => {
            let name = match index {
                3 => "gap",
                8 => "padding-top",
                9 => "padding-right",
                10 => "padding-bottom",
                11 => "padding-left",
                16 => "min-width",
                17 => "min-height",
                _ => return Err(AuthoringError::invalid("layout field")),
            };
            layer.set(
                name,
                StyleValue::Length(LayoutLength::Fixed(patch::dimension(
                    value,
                    "layout dimension",
                )?)),
                budget,
            )?;
        }
    }
    Ok(())
}

fn paint_value(
    index: usize,
    value: StyleAuthoringValue<'_>,
    layer: &mut Layer<'_>,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<()> {
    match index {
        0 | 1 | 3 => {
            let name = match index {
                0 => "color",
                1 => "background-color",
                _ => "border-color",
            };
            let source = fields::text(value, "paint color")?;
            let value = if index == 1 && source == "transparent" {
                StyleValue::Color(PaintColor::default())
            } else if index == 1 && source == "inherit" {
                budget.reserve(source.len())?;
                StyleValue::SemanticColor(StyleSemanticColor::Token(source.to_owned()))
            } else {
                colors.resolve(source, Mode::Scalar, budget)?
            };
            layer.set(name, value, budget)?;
        }
        2 => {
            let flags = patch::emphasis(value)?;
            layer.set(
                "font-weight",
                StyleValue::Integer(if flags & 1 != 0 { 700 } else { 400 }),
                budget,
            )?;
            for (name, bit, present, absent) in [
                ("text-intensity", 2, "dim", "normal"),
                ("text-inverse", 4, "inverse", "normal"),
                ("font-style", 8, "italic", "normal"),
                ("text-decoration", 16, "underline", "none"),
            ] {
                layer.set(
                    name,
                    enumeration(if flags & bit != 0 { present } else { absent }, budget)?,
                    budget,
                )?;
            }
        }
        4 => {
            let value = patch::dimension(value, "borderWidth")?;
            for name in [
                "border-width",
                "border-top-width",
                "border-right-width",
                "border-bottom-width",
                "border-left-width",
            ] {
                layer.set(name, StyleValue::Length(LayoutLength::Fixed(value)), budget)?;
            }
        }
        5..=8 => {
            let name = [
                "border-top-width",
                "border-right-width",
                "border-bottom-width",
                "border-left-width",
            ][index - 5];
            layer.set(
                name,
                StyleValue::Length(LayoutLength::Fixed(patch::dimension(value, "border width")?)),
                budget,
            )?;
        }
        9 => {
            let truncate = fields::boolean(value, "truncate")?;
            layer.set(
                "text-overflow",
                enumeration(if truncate { "ellipsis" } else { "clip" }, budget)?,
                budget,
            )?;
            if truncate {
                overflow("clip", layer, budget)?;
            }
        }
        10 => layer.set(
            "border-radius",
            StyleValue::Integer(i64::from(patch::dimension(value, "radius")?)),
            budget,
        )?,
        11 => layer.set("background-gradient", gradient(value, colors, budget)?, budget)?,
        12 => layer.set("box-shadow", shadow(value, colors, budget)?, budget)?,
        13 => layer.set("opacity", StyleValue::fixed_point(patch::opacity(value)?, 3), budget)?,
        _ => return Err(AuthoringError::invalid("paint field")),
    }
    Ok(())
}

fn overflow(
    value: &str,
    layer: &mut Layer<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<()> {
    for name in ["overflow", "overflow-x", "overflow-y"] {
        layer.set(name, enumeration(value, budget)?, budget)?;
    }
    Ok(())
}

fn paint_color(value: StyleValue) -> AuthoringResult<StylePaintColor> {
    match value {
        StyleValue::Color(value) => Ok(value.into()),
        StyleValue::SemanticColor(
            value @ (StyleSemanticColor::TerminalDefault
            | StyleSemanticColor::Ansi16(_)
            | StyleSemanticColor::Ansi256(_)),
        ) => Ok(value.into()),
        _ => Err(AuthoringError::invalid("resolved rich color")),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn gradient(
    value: StyleAuthoringValue<'_>,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<StyleValue> {
    let mut fields = Fields::read(fields::record(value, "gradient")?, ["stops"], "gradient")?;
    let StyleAuthoringValue::List(source) = fields.require(0)? else {
        return Err(AuthoringError::invalid("gradient stops"));
    };
    let bytes =
        source.len().checked_mul(core::mem::size_of::<StyleGradientStop>()).ok_or_else(|| {
            crate::EngineError::invalid_input("authoring gradient storage overflowed")
        })?;
    budget.reserve(bytes)?;
    let mut stops = Vec::with_capacity(source.len());
    for value in source {
        let mut stop = Fields::read(
            fields::record(value?, "gradient stop")?,
            ["position", "color"],
            "gradient stop",
        )?;
        let position = fields::integer(stop.require(0)?, 0, 10_000, "gradient position")?;
        let position =
            u16::try_from(position).map_err(|_| AuthoringError::invalid("gradient position"))?;
        let color = colors.resolve(
            fields::text(stop.require(1)?, "gradient color")?,
            Mode::Rich,
            budget,
        )?;
        stops.push(
            StyleGradientStop::try_new(position, paint_color(color)?)
                .map_err(|_| AuthoringError::invalid("gradient stop"))?,
        );
    }
    Ok(StyleValue::Gradient(Some(
        StyleGradient::try_new(stops).map_err(|_| AuthoringError::invalid("gradient"))?,
    )))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn shadow(
    value: StyleAuthoringValue<'_>,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<StyleValue> {
    let mut fields = Fields::read(
        fields::record(value, "shadow")?,
        ["offset", "blurRadius", "spread", "color"],
        "shadow",
    )?;
    let mut offset = Fields::read(
        fields::record(fields.require(0)?, "shadow offset")?,
        ["x", "y"],
        "shadow offset",
    )?;
    let x = fields::integer(offset.require(0)?, -32_768, 32_768, "shadow x")?;
    let y = fields::integer(offset.require(1)?, -32_768, 32_768, "shadow y")?;
    let blur = patch::dimension(fields.require(1)?, "shadow blur")?;
    let spread = patch::dimension(fields.require(2)?, "shadow spread")?;
    let color =
        colors.resolve(fields::text(fields.require(3)?, "shadow color")?, Mode::Rich, budget)?;
    Ok(StyleValue::Shadow(Some(
        StyleShadow::try_new(PaintPoint::new(x, y), blur, spread, paint_color(color)?)
            .map_err(|_| AuthoringError::invalid("shadow"))?,
    )))
}
