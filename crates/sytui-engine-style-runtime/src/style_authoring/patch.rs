//! The style patch authored for one node, with validation of its layout and paint fields.

use sytui_protocol::{StyleAuthoringRecord, StyleAuthoringValue};

use super::{
    AuthoringError, AuthoringResult, color,
    fields::{self, Fields},
};
use crate::LayoutLength;

pub(super) const LAYOUT: [&str; 21] = [
    "direction",
    "width",
    "height",
    "gap",
    "justify",
    "align",
    "textAlign",
    "padding",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "overflow",
    "overflowX",
    "overflowY",
    "scrollbarWidth",
    "minWidth",
    "minHeight",
    "flexGrow",
    "flexShrink",
    "flexBasis",
];
pub(super) const PAINT: [&str; 14] = [
    "foreground",
    "background",
    "emphasis",
    "border",
    "borderWidth",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "truncate",
    "radius",
    "gradient",
    "shadow",
    "opacity",
];
pub(super) const INTERACTION: [&str; 3] = ["disabled", "focusable", "pointerEvents"];
const OVERFLOW: [&str; 4] = ["clip", "hidden", "scroll", "visible"];

pub(super) struct Patch<'a> {
    pub(super) layout: Option<Fields<'a, 21>>,
    pub(super) paint: Option<Fields<'a, 14>>,
    pub(super) interaction: Option<Fields<'a, 3>>,
    pub(super) glyph_profile: Option<&'a str>,
}

impl<'a> Patch<'a> {
    pub(super) fn read(record: StyleAuthoringRecord<'a>) -> AuthoringResult<Self> {
        let mut fields =
            Fields::read(record, ["layout", "paint", "interaction", "glyphProfile"], "patch")?;
        let layout = fields
            .take(0)
            .map(|value| -> AuthoringResult<_> {
                let fields = Fields::read(fields::record(value, "layout")?, LAYOUT, "layout")?;
                for (index, value) in fields.iter() {
                    validate_layout(index, value.clone())?;
                }
                Ok(fields)
            })
            .transpose()?;
        let paint = fields
            .take(1)
            .map(|value| -> AuthoringResult<_> {
                let fields = Fields::read(fields::record(value, "paint")?, PAINT, "paint")?;
                for (index, value) in fields.iter() {
                    validate_paint(index, value.clone())?;
                }
                Ok(fields)
            })
            .transpose()?;
        let interaction = fields
            .take(2)
            .map(|value| -> AuthoringResult<_> {
                let fields = Fields::read(
                    fields::record(value, "interaction")?,
                    INTERACTION,
                    "interaction",
                )?;
                for (index, value) in fields.iter() {
                    if index == 2 {
                        fields::keyword(value.clone(), &["auto", "none"], "pointerEvents")?;
                    } else {
                        fields::boolean(value.clone(), "interaction flag")?;
                    }
                }
                Ok(fields)
            })
            .transpose()?;
        let glyph_profile = fields
            .take(3)
            .map(|value| fields::keyword(value, &["unicode", "ascii"], "glyphProfile"))
            .transpose()?;
        Ok(Self { layout, paint, interaction, glyph_profile })
    }
}

fn validate_layout(index: usize, value: StyleAuthoringValue<'_>) -> AuthoringResult<()> {
    match index {
        0 => {
            fields::keyword(value, &["column", "row"], "direction")?;
        }
        1 | 2 => {
            length(value)?;
        }
        20 => {
            flex_basis(value)?;
        }
        4 => {
            fields::keyword(
                value,
                &["start", "center", "end", "space-between", "space-around", "space-evenly"],
                "justify",
            )?;
        }
        5 => {
            fields::keyword(value, &["start", "center", "end", "stretch"], "align")?;
        }
        6 => {
            fields::keyword(value, &["start", "center", "end"], "textAlign")?;
        }
        12..=14 => {
            fields::keyword(value, &OVERFLOW, "overflow")?;
        }
        _ => {
            dimension(value, "layout dimension")?;
        }
    }
    Ok(())
}

fn validate_paint(index: usize, value: StyleAuthoringValue<'_>) -> AuthoringResult<()> {
    match index {
        0 | 1 | 3 => color::validate(fields::text(value, "paint color")?)?,
        2 => {
            emphasis(value)?;
        }
        9 => {
            fields::boolean(value, "truncate")?;
        }
        11 => gradient(value)?,
        12 => shadow(value)?,
        13 => {
            opacity(value)?;
        }
        _ => {
            dimension(value, "paint dimension")?;
        }
    }
    Ok(())
}

pub(super) fn dimension(
    value: StyleAuthoringValue<'_>,
    label: &'static str,
) -> AuthoringResult<u32> {
    Ok(fields::integer(value, 0, 32_768, label)?.unsigned_abs())
}

/// A flex basis is a length that is never a fraction token.
pub(super) fn flex_basis(value: StyleAuthoringValue<'_>) -> AuthoringResult<LayoutLength> {
    match length(value)? {
        LayoutLength::Flex { .. } => Err(AuthoringError::invalid("flex basis fraction")),
        length => Ok(length),
    }
}

pub(super) fn length(value: StyleAuthoringValue<'_>) -> AuthoringResult<LayoutLength> {
    let mut fields = Fields::read(
        fields::record(value, "length")?,
        ["kind", "value", "basisPoints", "weight"],
        "length",
    )?;
    let kind = fields::text(fields.require(0)?, "length kind")?;
    let length = match kind {
        "auto" => LayoutLength::Auto,
        "cells" => LayoutLength::Fixed(dimension(fields.require(1)?, "length cells")?),
        "percent" => LayoutLength::Percent(
            fields::integer(fields.require(2)?, 0, 100_000, "length percent")?.unsigned_abs(),
        ),
        "fraction" => LayoutLength::Flex {
            grow: fields::integer(fields.require(3)?, 1, 1_000_000, "length fraction")?
                .unsigned_abs(),
            shrink: 1,
        },
        _ => return Err(AuthoringError::invalid("length kind")),
    };
    if !fields.is_empty() {
        return Err(AuthoringError::invalid("length fields"));
    }
    Ok(length)
}

pub(super) fn emphasis(value: StyleAuthoringValue<'_>) -> AuthoringResult<u8> {
    let StyleAuthoringValue::List(values) = value else {
        return Err(AuthoringError::invalid("emphasis"));
    };
    if values.len() > 5 {
        return Err(AuthoringError::invalid("emphasis"));
    }
    let mut flags = 0_u8;
    for value in values {
        let bit = match fields::text(value?, "emphasis attribute")? {
            "bold" => 1,
            "dim" => 2,
            "inverse" => 4,
            "italic" => 8,
            "underline" => 16,
            _ => return Err(AuthoringError::invalid("emphasis attribute")),
        };
        if flags & bit != 0 {
            return Err(AuthoringError::invalid("duplicate emphasis"));
        }
        flags |= bit;
    }
    Ok(flags)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "decoded values are consumed once at each call site, like the other field readers"
)]
pub(super) fn opacity(value: StyleAuthoringValue<'_>) -> AuthoringResult<i64> {
    let StyleAuthoringValue::Number(value) = value else {
        return Err(AuthoringError::invalid("opacity"));
    };
    let thousandths = value * 1000.0;
    if !thousandths.is_finite()
        || !(0.0..=1000.0).contains(&thousandths)
        || thousandths.fract() != 0.0
    {
        return Err(AuthoringError::invalid("opacity"));
    }
    #[expect(clippy::cast_possible_truncation, reason = "finite integral 0..=1000 checked above")]
    let result = thousandths as i64;
    Ok(result)
}

fn gradient(value: StyleAuthoringValue<'_>) -> AuthoringResult<()> {
    let mut fields = Fields::read(fields::record(value, "gradient")?, ["stops"], "gradient")?;
    let StyleAuthoringValue::List(stops) = fields.require(0)? else {
        return Err(AuthoringError::invalid("gradient stops"));
    };
    if stops.len() == 0 || stops.len() > 256 {
        return Err(AuthoringError::invalid("gradient stop count"));
    }
    let mut previous = 0;
    for stop in stops {
        let mut fields = Fields::read(
            fields::record(stop?, "gradient stop")?,
            ["position", "color"],
            "gradient stop",
        )?;
        let position = fields::integer(fields.require(0)?, 0, 10_000, "gradient position")?;
        if position < previous {
            return Err(AuthoringError::invalid("gradient order"));
        }
        color::validate(fields::text(fields.require(1)?, "gradient color")?)?;
        previous = position;
    }
    Ok(())
}

fn shadow(value: StyleAuthoringValue<'_>) -> AuthoringResult<()> {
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
    fields::integer(offset.require(0)?, -32_768, 32_768, "shadow x")?;
    fields::integer(offset.require(1)?, -32_768, 32_768, "shadow y")?;
    dimension(fields.require(1)?, "shadow blur")?;
    dimension(fields.require(2)?, "shadow spread")?;
    color::validate(fields::text(fields.require(3)?, "shadow color")?)
}
