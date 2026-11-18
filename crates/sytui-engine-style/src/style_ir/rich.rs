//! Canonical and retained forms of gradients, shadows and colors.

use super::StyleError;
use crate::{PaintColor, StyleColorDepth, StyleSemanticColor};
use sytui_protocol::{StyleGradientStop, StyleGradientValue, StylePaintColor, StyleShadowValue};

pub(super) fn canonical_gradient(
    value: Option<&crate::StyleGradient>,
) -> Result<Option<StyleGradientValue>, StyleError> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.stops().iter().any(|stop| {
        matches!(stop.color(), crate::StylePaintColor::Semantic(StyleSemanticColor::Token(_)))
    }) {
        return Err(StyleError::invalid("rich paint contains an unresolved theme color"));
    }
    let mut stops = Vec::with_capacity(value.stops().len());
    for stop in value.stops() {
        stops.push(
            StyleGradientStop::new(stop.position(), canonical_color(stop.color())?)
                .map_err(|error| StyleError::invalid(error.to_string()))?,
        );
    }
    StyleGradientValue::new(stops).map(Some).map_err(|error| StyleError::invalid(error.to_string()))
}

pub(super) fn canonical_shadow(
    value: Option<&crate::StyleShadow>,
) -> Result<Option<StyleShadowValue>, StyleError> {
    value
        .map(|value| {
            StyleShadowValue::new(
                value.offset().x,
                value.offset().y,
                value.blur_radius(),
                value.spread(),
                canonical_color(value.color())?,
            )
            .map_err(|error| StyleError::invalid(error.to_string()))
        })
        .transpose()
}

fn canonical_color(value: &crate::StylePaintColor) -> Result<StylePaintColor, StyleError> {
    Ok(match value {
        crate::StylePaintColor::Rgba(value) => (*value).into(),
        crate::StylePaintColor::Semantic(StyleSemanticColor::TerminalDefault) => {
            StylePaintColor::TerminalDefault
        }
        crate::StylePaintColor::Semantic(StyleSemanticColor::Ansi16(index)) => {
            StylePaintColor::Ansi16(*index)
        }
        crate::StylePaintColor::Semantic(StyleSemanticColor::Ansi256(index)) => {
            StylePaintColor::Ansi256(*index)
        }
        crate::StylePaintColor::Semantic(StyleSemanticColor::Token(_)) => {
            return Err(StyleError::invalid("rich paint contains an unresolved theme color"));
        }
    })
}

pub(super) fn retained_gradient(
    value: Option<&StyleGradientValue>,
    depth: StyleColorDepth,
) -> Result<Option<StyleGradientValue>, StyleError> {
    let Some(value) = value else {
        return Ok(None);
    };
    if matches!(depth, StyleColorDepth::Unknown | StyleColorDepth::TrueColor) {
        return Ok(Some(value.clone()));
    }
    let mut stops = Vec::with_capacity(value.stops().len());
    for stop in value.stops() {
        stops.push(
            StyleGradientStop::new(stop.position(), lower_color(stop.color(), depth))
                .map_err(|error| StyleError::invalid(error.to_string()))?,
        );
    }
    StyleGradientValue::new(stops).map(Some).map_err(|error| StyleError::invalid(error.to_string()))
}

pub(super) fn retained_shadow(
    value: Option<StyleShadowValue>,
    depth: StyleColorDepth,
) -> Result<Option<StyleShadowValue>, StyleError> {
    value
        .map(|value| {
            StyleShadowValue::new(
                value.offset_x(),
                value.offset_y(),
                value.blur_radius(),
                value.spread(),
                lower_color(value.color(), depth),
            )
            .map_err(|error| StyleError::invalid(error.to_string()))
        })
        .transpose()
}

/// Lower a paint color to what the given color depth can show.
#[must_use]
pub fn lower_color(value: StylePaintColor, depth: StyleColorDepth) -> StylePaintColor {
    if depth == StyleColorDepth::Monochrome {
        return StylePaintColor::TerminalDefault;
    }
    match (value, depth) {
        (StylePaintColor::Ansi256(index), StyleColorDepth::Ansi16) => {
            StylePaintColor::Ansi16(nearest(quantization_color(index), 0, 15))
        }
        (
            StylePaintColor::Rgba { red, green, blue, alpha },
            StyleColorDepth::Ansi16 | StyleColorDepth::Ansi256,
        ) => {
            let color = PaintColor::rgba(red, green, blue, alpha);
            let palette = if depth == StyleColorDepth::Ansi16 {
                StylePaintColor::Ansi16(nearest(color, 0, 15))
            } else {
                StylePaintColor::Ansi256(nearest(color, 16, 255))
            };
            if alpha == u8::MAX {
                return palette;
            }
            // Palette identities have no alpha channel. Keep fractional alpha in
            // RGBA using the same paint palette that an opaque identity projects to.
            let projected = crate::style_color::resolved_paint_color(palette);
            StylePaintColor::Rgba {
                red: projected.red,
                green: projected.green,
                blue: projected.blue,
                alpha,
            }
        }
        _ => value,
    }
}

fn nearest(color: PaintColor, first: u8, last: u8) -> u8 {
    let mut closest = first;
    let mut distance = u32::MAX;
    for index in first..=last {
        let candidate = quantization_color(index);
        let red = i32::from(color.red) - i32::from(candidate.red);
        let green = i32::from(color.green) - i32::from(candidate.green);
        let blue = i32::from(color.blue) - i32::from(candidate.blue);
        let next =
            red.unsigned_abs().pow(2) + green.unsigned_abs().pow(2) + blue.unsigned_abs().pow(2);
        if next < distance {
            closest = index;
            distance = next;
        }
    }
    closest
}

fn quantization_color(index: u8) -> PaintColor {
    // Authoring's bright-blue quantization anchor differs from renderer RGB.
    if index == 12 {
        PaintColor::rgb(92, 92, 255)
    } else {
        crate::style_value_compiler::xterm_color(index)
    }
}

impl super::StyleIR {
    /// Compose `gradient-{from,via,to}-color` and the direction into the retained
    /// gradient, as Tailwind's `--tw-gradient-*` variables compose. A direction or
    /// radial shape without stops draws nothing; stops without either are inert.
    pub(super) fn compose_stop_gradient<'value>(
        catalog: &crate::StyleCatalog,
        computed: &impl Fn(crate::StylePropertyId) -> Option<&'value crate::StyleValue>,
        properties: &(impl Clone + Iterator<Item = crate::StylePropertyId>),
        depth: StyleColorDepth,
        styles: &mut super::lowering::Lowering<'_>,
    ) -> Result<(), StyleError> {
        use crate::{StyleGradient, StyleGradientStop, StyleValue};
        let mut stops = Vec::with_capacity(3);
        let mut contributors = Vec::with_capacity(3);
        for (name, position) in [
            ("gradient-from-color", 0),
            ("gradient-via-color", 5_000),
            ("gradient-to-color", 10_000),
        ] {
            let Some(id) = catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                .map(crate::StyleCatalogEntry::id)
            else {
                continue;
            };
            if !properties.clone().any(|property| property == id) {
                continue;
            }
            let color = match computed(id) {
                Some(StyleValue::Color(color)) => (*color).into(),
                Some(StyleValue::SemanticColor(crate::StyleSemanticColor::Token(_))) => {
                    return Err(StyleError::invalid(
                        "rich paint contains an unresolved theme color",
                    ));
                }
                Some(StyleValue::SemanticColor(color)) => color.clone().into(),
                _ => {
                    return Err(StyleError::invalid(format!(
                        "style property {name} expects a color"
                    )));
                }
            };
            stops.push(
                StyleGradientStop::try_new(position, color)
                    .map_err(|error| StyleError::invalid(error.to_string()))?,
            );
            contributors.push(id);
        }
        if stops.is_empty() {
            styles.remove("gradientDirection");
            styles.remove("gradientShape");
            return Ok(());
        }
        // A radial gradient has no direction; the shape selects it instead.
        if styles.contains_key("gradientShape") {
            styles.remove("gradientDirection");
        } else if !styles.contains_key("gradientDirection") {
            return Ok(());
        }
        let gradient = StyleGradient::try_new(stops)
            .map_err(|error| StyleError::invalid(error.to_string()))?;
        let gradient = canonical_gradient(Some(&gradient))?;
        styles.insert(
            "gradient",
            sytui_protocol::PropertyValue::Gradient(retained_gradient(gradient.as_ref(), depth)?),
            &super::lowering::composed(contributors),
        );
        Ok(())
    }
}
