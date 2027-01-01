//! The projection of gradients, filters and shadows, which write several retained keys each.
use sytui_protocol::{
    PropertyValue, StyleGradientStop, StyleGradientValue, StylePaintColor, StyleShadowValue,
};

use super::{Projection, Projector, Retention, SHADOW_KEYS, limits, paint_color, rgba_text, text};
use crate::style_css::{
    Color, Gradient, GradientKind, LinearDirection, LoweredDeclaration, LoweredValue, RadialRadius,
    RadialShape, Rgba, Shadow,
};

/// Whether a radial or conic gradient is placed away from the centre of its box.
fn off_centre(kind: GradientKind) -> bool {
    match kind {
        GradientKind::Radial(shape) => shape.at != (50.0, 50.0),
        GradientKind::Conic(shape) => shape.at != (50.0, 50.0),
        GradientKind::Linear(_) => false,
    }
}

/// Typed gradient plus its retained shape and direction text (a linear gradient's direction, a
/// conic gradient's `from` angle, none for a radial one).
fn gradient(gradient: &Gradient) -> Option<(StyleGradientValue, &'static str, Option<String>)> {
    let (shape, direction) = match gradient.kind {
        GradientKind::Linear(LinearDirection::Angle(degrees)) =>
        {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "an angle normalized to [0, 360) rounds to a small integer"
            )]
            ("linear", Some(format!("{}deg", (degrees.round() as i64).rem_euclid(360))))
        }
        GradientKind::Linear(LinearDirection::Corner(corner)) => {
            ("linear", Some(format!("to {}", corner.replace('-', " "))))
        }
        GradientKind::Radial(_) => ("radial", None),
        GradientKind::Conic(shape) =>
        {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "an angle normalized to [0, 360) rounds to a small integer"
            )]
            ("conic", Some(format!("{}deg", (shape.from.round() as i64).rem_euclid(360))))
        }
    };
    // Exact capacity: spare backing would be resident in a node but absent from a clone's reservation.
    let mut stops = Vec::with_capacity(gradient.stops.len());
    for stop in &gradient.stops {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "stop positions are clamped to the retained 0..=10000 range"
        )]
        let position = (stop.position * 100.0).round().clamp(0.0, 10_000.0) as u16;
        stops.push(StyleGradientStop::new(position, paint_color(stop.color)?).ok()?);
    }
    Some((StyleGradientValue::new(stops).ok()?, shape, direction))
}

/// One retained shadow layer. `currentcolor` is the terminal default colour, which the paint lowering
/// resolves to the node's own text colour.
fn retained_shadow(shadow: &Shadow) -> Option<(StyleShadowValue, bool)> {
    let color = match shadow.color {
        Color::CurrentColor { alpha: u8::MAX } => StylePaintColor::TerminalDefault,
        color @ (Color::Rgba(_) | Color::CurrentColor { .. }) => paint_color(color)?,
    };
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "lowered shadow lengths are bounded finite CSS pixels"
    )]
    let value = StyleShadowValue::new(
        shadow.x.round() as i32,
        shadow.y.round() as i32,
        shadow.blur.max(0.0).round() as u32,
        shadow.spread.round() as i32,
        color,
    )
    .ok()?;
    Some((value, shadow.inset))
}

/// Appends `drop-shadow()` layers after the `box-shadow` layers: both are one blurred, offset
/// copy under the box, so a drop shadow takes the next free layer. A layer past the last slot
/// is not retained.
pub(super) fn append_drop_shadows(out: &mut Projection, drop_shadows: &[&Shadow]) {
    let free: Vec<_> = SHADOW_KEYS
        .iter()
        .filter(|(key, _)| !matches!(out.styles.get(*key), Some(PropertyValue::Shadow(Some(_)))))
        .collect();
    for (shadow, (key, inset_key)) in drop_shadows.iter().zip(free) {
        let Some((value, inset)) = retained_shadow(shadow) else { continue };
        out.styles.insert((*key).to_owned(), PropertyValue::Shadow(Some(value)));
        out.styles.insert((*inset_key).to_owned(), PropertyValue::Bool(inset));
    }
}

impl<'a> Projector<'a> {
    /// Gradients, filters and shadows write their own styles.
    pub(super) fn retain_painted(&mut self, declaration: &'a LoweredDeclaration) -> Retention {
        let out = &mut self.out;
        match &declaration.value {
            LoweredValue::Gradient(None) => {
                out.styles.insert("gradient".to_owned(), PropertyValue::Gradient(None));
                Retention::Handled
            }
            LoweredValue::Gradient(Some(lowered)) => match gradient(lowered) {
                Some((value, shape, direction)) => {
                    if off_centre(lowered.kind) {
                        out.limits.push((
                            declaration.program_id,
                            declaration.key,
                            &limits::GRADIENT_CENTER,
                        ));
                    }
                    if let GradientKind::Radial(radial) = lowered.kind {
                        out.styles.extend(
                            radial_size(radial)
                                .and_then(text)
                                .map(|v| ("gradientRadius".to_owned(), v)),
                        );
                    }
                    if let Some(lengths) = lowered.lengths.as_ref() {
                        let Some(lengths) = text(lengths) else { return Retention::Pair(None) };
                        out.styles.insert("gradientLengths".to_owned(), lengths);
                    }
                    out.styles.insert("gradient".to_owned(), PropertyValue::Gradient(Some(value)));
                    out.styles.extend(text(shape).map(|v| ("gradientShape".to_owned(), v)));
                    if let Some(direction) = direction {
                        out.styles
                            .extend(text(direction).map(|v| ("gradientDirection".to_owned(), v)));
                    }
                    Retention::Handled
                }
                None => Retention::Pair(None),
            },
            LoweredValue::Filter(list) => {
                if !list.drop_shadows.is_empty() {
                    out.limits.push((
                        declaration.program_id,
                        declaration.key,
                        &limits::SHADOW_DROP,
                    ));
                }
                self.drop_shadows.extend(&list.drop_shadows);
                if !list.functions.is_empty() {
                    out.styles.extend(text(list.to_text()).map(|v| ("filter".to_owned(), v)));
                }
                Retention::Handled
            }
            // A glyph shadow keeps its first drawable layer; the pixel route draws it, cells do not.
            LoweredValue::Shadows(shadows) if declaration.key == "text-shadow" => {
                if !shadows.is_empty() {
                    out.limits.push((
                        declaration.program_id,
                        declaration.key,
                        &limits::SHADOW_TEXT,
                    ));
                }
                let layer = shadows.iter().filter(|shadow| !shadow.inset).find_map(retained_shadow);
                let value = layer.map(|(value, _)| value);
                out.styles.insert("textShadow".to_owned(), PropertyValue::Shadow(value));
                if value.is_none() && !shadows.is_empty() {
                    self.unretained(declaration);
                }
                Retention::Handled
            }
            LoweredValue::Shadows(shadows) if shadows.is_empty() => {
                out.styles.insert("shadow".to_owned(), PropertyValue::Shadow(None));
                Retention::Handled
            }
            LoweredValue::Shadows(shadows) => {
                // CSS paints the first layer on top; every visible layer is retained in order.
                let mut slots = SHADOW_KEYS.iter();
                let mut lost = shadows.len() > SHADOW_KEYS.len();
                for shadow in shadows {
                    let (Some((value, inset)), Some((shadow_key, inset_key))) =
                        (retained_shadow(shadow), slots.next())
                    else {
                        lost = true;
                        continue;
                    };
                    out.styles.insert((*shadow_key).to_owned(), PropertyValue::Shadow(Some(value)));
                    out.styles.insert((*inset_key).to_owned(), PropertyValue::Bool(inset));
                }
                if lost {
                    self.unretained(declaration);
                }
                Retention::Handled
            }
            _ => Retention::Pair(None),
        }
    }

    /// `background-clip: text` cannot cut a background to glyphs: the gradient and the colour
    /// behind it are dropped, and transparent text takes the first visible one so it stays
    /// readable.
    pub(super) fn clip_to_text(&mut self) {
        let Some((program_id, key)) = self.clip_text else { return };
        let out = &mut self.out;
        let gradient = match out.styles.get("gradient") {
            Some(PropertyValue::Gradient(Some(_))) => out.styles.remove("gradient"),
            _ => None,
        };
        if gradient.is_some() {
            out.styles.remove("gradientShape");
            out.styles.remove("gradientDirection");
            out.styles.remove("gradientRadius");
            out.styles.remove("gradientLengths");
        }
        let background = out.styles.remove("background");
        if gradient.is_none() && background.is_none() {
            return;
        }
        if out.styles.get("foreground") == text("transparent").as_ref() {
            let stop = match &gradient {
                Some(PropertyValue::Gradient(Some(value))) => {
                    value.stops().iter().find_map(|stop| match stop.color() {
                        StylePaintColor::Rgba { red: r, green: g, blue: b, alpha } if alpha > 0 => {
                            text(rgba_text(Rgba { r, g, b, a: u8::MAX }))
                        }
                        _ => None,
                    })
                }
                _ => None,
            };
            if let Some(value) =
                stop.or_else(|| background.filter(|v| Some(v) != text("transparent").as_ref()))
            {
                out.styles.insert("foreground".to_owned(), value);
            }
        }
        out.limits.push((program_id, key, &limits::CLIP_TEXT));
    }
}

/// The retained size of a radial gradient: two explicit radii, or its shape and extent keyword.
/// Nothing for the default ellipse to the corners, which a centred closest-corner also is.
fn radial_size(radial: RadialShape) -> Option<String> {
    if let Some(size) = radial.size {
        let [across, down] = size.map(|radius| match radius {
            RadialRadius::Px(px) => format!("{px}px"),
            RadialRadius::Percent(percent) => format!("{percent}%"),
        });
        return Some(format!("{across} {down}"));
    }
    if radial.circle {
        return Some(format!("circle {}", radial.extent));
    }
    radial.extent.ends_with("-side").then(|| format!("ellipse {}", radial.extent))
}
