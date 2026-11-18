//! Projection of cascade-winning lowered declarations onto the retained host style keys.
//!
//! Lengths keep their unquantized `sum()/min()/max()` text so the layout-time D-05 resolver
//! converts them once geometry is known; colours use the `truecolor:` text the paint paths
//! parse. A winner with no retained representation is reported, never dropped silently.
use std::collections::BTreeMap;

use sytui_protocol::{
    BoundedText, PropertyValue, StyleGradientStop, StyleGradientValue, StylePaintColor,
    StyleShadowValue,
};

use crate::MAX_STYLE_RADIUS;
use crate::style_css::{
    Color, Gradient, GradientKind, Length, LengthExpr, LinearDirection, LoweredDeclaration,
    LoweredValue, Rgba, Shadow,
};

const MAX_RETAINED_TEXT_BYTES: u32 = 4096;

/// Retained styles of one node plus the lowered keys that could not be retained.
#[derive(Debug, Default)]
pub struct Projection {
    pub styles: BTreeMap<String, PropertyValue>,
    pub unretained: Vec<(u32, &'static str, String)>,
    /// Transition and animation declarations; the motion evaluator owns them.
    pub motion: Vec<(&'static str, LoweredValue)>,
}

fn text(value: impl AsRef<str>) -> Option<PropertyValue> {
    BoundedText::try_from_str(value.as_ref(), MAX_RETAINED_TEXT_BYTES).ok().map(PropertyValue::Text)
}

fn number(value: f64) -> String {
    value.to_string()
}

fn expr_text(expr: &LengthExpr) -> String {
    match expr {
        LengthExpr::Sum(sum) => format!(
            "sum({},{},{},{},{},{})",
            number(sum.px),
            number(sum.percent),
            number(sum.vw),
            number(sum.vh),
            number(sum.em),
            number(sum.ch)
        ),
        LengthExpr::Min(parts) => {
            format!("min({})", parts.iter().map(expr_text).collect::<Vec<_>>().join(","))
        }
        LengthExpr::Max(parts) => {
            format!("max({})", parts.iter().map(expr_text).collect::<Vec<_>>().join(","))
        }
    }
}

fn length_text(length: &Length) -> String {
    match length {
        Length::Auto => "auto".to_owned(),
        Length::MinContent => "min-content".to_owned(),
        Length::MaxContent => "max-content".to_owned(),
        Length::FitContent => "fit-content".to_owned(),
        Length::None => "none".to_owned(),
        Length::Full => "full".to_owned(),
        Length::Expr(expr) => expr_text(expr),
    }
}

fn rgba_text(color: Rgba) -> String {
    match color.a {
        0 => "transparent".to_owned(),
        u8::MAX => format!("truecolor:{:02x}{:02x}{:02x}", color.r, color.g, color.b),
        alpha => format!("truecolor:{:02x}{:02x}{:02x}{alpha:02x}", color.r, color.g, color.b),
    }
}

const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
const CORNER_KEYS: [&str; 4] = [
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
];
const RADIUS_KEYS: [&str; 4] =
    ["radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"];
const NO_CELL_EFFECT: [&str; 5] = [
    "line-height",
    "letter-spacing",
    "fill",
    "accent-color",
    // The container marker: the host publishes container evidence for every node, so there
    // is nothing to retain; `@md:` conditions read that evidence.
    "container-type",
];
const ZERO_WIDTH: &str = "sum(0,0,0,0,0,0)";
/// Retained keys of the shadow layers (value, inset flag).
///
/// The first is the one the style IR holds, the rest are the extra layers of a multi-layer `box-shadow` such as a ring plus a
/// drop shadow (Tailwind composes at most five).
pub const SHADOW_KEYS: [(&str, &str); 5] = [
    ("shadow", "shadowInset"),
    ("shadow-layer-1", "shadow-layer-1-inset"),
    ("shadow-layer-2", "shadow-layer-2-inset"),
    ("shadow-layer-3", "shadow-layer-3-inset"),
    ("shadow-layer-4", "shadow-layer-4-inset"),
];

/// Index (top, right, bottom, left) of a `border-<side><property>` key.
fn border_side(key: &str, property: &str) -> Option<usize> {
    let side = key.strip_prefix("border-")?.strip_suffix(property)?;
    SIDES.iter().position(|name| *name == side)
}

/// Whole logical pixels of a radius the retained paint can hold: `full` clamps to the style
/// maximum (the rasterizer shrinks it to half the shorter side), `%`/viewport terms and
/// `min`/`max` need geometry the projection does not have.
fn radius_px(value: &LoweredValue) -> Option<i64> {
    let maximum = i64::from(MAX_STYLE_RADIUS);
    match value {
        LoweredValue::Length(Length::Full) => Some(maximum),
        LoweredValue::Length(Length::Expr(LengthExpr::Sum(sum)))
            if sum.percent == 0.0 && sum.vw == 0.0 && sum.vh == 0.0 =>
        {
            let px = (sum.px + sum.em * 16.0).clamp(0.0, 32_768.0).round();
            #[expect(
                clippy::cast_possible_truncation,
                reason = "clamped to the style radius range before the cast"
            )]
            Some((px as i64).min(maximum))
        }
        _ => None,
    }
}

/// Whole logical pixels of an outline length, which needs no geometry: `percent`/viewport
/// terms and `min`/`max` have no outline meaning.
fn outline_px(value: &LoweredValue) -> Option<i64> {
    let LoweredValue::Length(Length::Expr(LengthExpr::Sum(sum))) = value else { return None };
    if sum.percent != 0.0 || sum.vw != 0.0 || sum.vh != 0.0 {
        return None;
    }
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped to a small pixel range before the cast"
    )]
    Some((sum.px + sum.em * 16.0).clamp(-32_768.0, 32_768.0).round() as i64)
}

/// CSS pixels at which a `font-size` becomes two, three, ... nine cells: Tailwind's
/// `text-2xl` through `text-9xl`.
const DISPLAY_SIZE_STEPS: [f64; 8] = [24.0, 30.0, 36.0, 48.0, 60.0, 72.0, 96.0, 128.0];

/// CSS pixels of a `font-size` the projection can resolve without geometry; `%` and viewport
/// terms need the parent size or the viewport and are dropped.
fn font_size_px(value: &LoweredValue) -> Option<f64> {
    let LoweredValue::Length(Length::Expr(LengthExpr::Sum(sum))) = value else { return None };
    if sum.percent != 0.0 || sum.vw != 0.0 || sum.vh != 0.0 {
        return None;
    }
    Some(sum.px + sum.em * 16.0)
}

/// Display size in whole cells of a font size: the retained text is drawn that many rows
/// tall, and anything below `text-2xl` stays in one cell (its glyph size is `fontPx`).
fn font_size_cells(px: f64) -> i64 {
    let steps = (2..).zip(DISPLAY_SIZE_STEPS).take_while(|(_, step)| px >= *step);
    steps.last().map_or(1, |(cells, _)| cells)
}

/// Whole pixels of a one-row font size that is not the base size, the glyph size the pixel
/// route scales from the cell; `None` for base and display sizes.
fn one_row_font_px(px: f64) -> Option<i64> {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped to the one-row pixel range before the cast"
    )]
    let whole = px.clamp(1.0, 23.0).round() as i64;
    (font_size_cells(px) == 1 && whole != 16).then_some(whole)
}

/// The bundled face a `font-family` list names: its first generic family decides, since the
/// engine draws with its own sans and monospace faces. A list without one is kept as written.
fn font_family(list: &str) -> &str {
    list.split(',')
        .find_map(|name| match name.trim() {
            "mono" | "monospace" | "ui-monospace" => Some("mono"),
            "sans" | "sans-serif" | "ui-sans-serif" | "system-ui" => Some("sans"),
            _ => None,
        })
        .unwrap_or(list)
}

/// Retained form of an `outline-*` declaration; `None` is not retainable.
fn outline(key: &str, value: &LoweredValue) -> Option<PropertyValue> {
    match (key, value) {
        ("outline-style", LoweredValue::Keyword(word)) => text(word),
        ("outline-width", _) => outline_px(value).filter(|px| *px >= 0).map(PropertyValue::Integer),
        ("outline-offset", _) => outline_px(value).map(PropertyValue::Integer),
        ("outline-color", LoweredValue::Color(Color::Rgba(rgba))) => text(rgba_text(*rgba)),
        _ => None,
    }
}

const fn paint_color(color: Color) -> Option<StylePaintColor> {
    match color {
        Color::Rgba(Rgba { r, g, b, a }) => {
            Some(StylePaintColor::Rgba { red: r, green: g, blue: b, alpha: a })
        }
        Color::CurrentColor { .. } => None,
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
        // Only a centred radial gradient has a retained shape.
        GradientKind::Radial(shape) if shape.at == (50.0, 50.0) => ("radial", None),
        GradientKind::Conic(shape) if shape.at == (50.0, 50.0) =>
        {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "an angle normalized to [0, 360) rounds to a small integer"
            )]
            ("conic", Some(format!("{}deg", (shape.from.round() as i64).rem_euclid(360))))
        }
        GradientKind::Radial(_) | GradientKind::Conic(_) => return None,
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

/// One retained shadow layer, with a negative spread clamped to zero because the retained
/// spread is unsigned. `currentcolor` is the terminal default colour, which the paint lowering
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
        shadow.spread.max(0.0).round() as u32,
        color,
    )
    .ok()?;
    Some((value, shadow.inset))
}

/// Appends `drop-shadow()` layers after the `box-shadow` layers: both are one blurred, offset
/// copy under the box, so a drop shadow takes the next free layer. A layer past the last slot
/// is not retained.
fn append_drop_shadows(out: &mut Projection, drop_shadows: &[&Shadow]) {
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

/// Retained key of a lowered key whose value is retained as lowered length text.
const fn length_key(key: &str) -> Option<&'static str> {
    Some(match key.as_bytes() {
        b"width" => "width",
        b"height" => "height",
        b"min-width" => "min-width",
        b"min-height" => "min-height",
        b"max-width" => "max-width",
        b"max-height" => "max-height",
        b"flex-basis" => "flex-basis",
        b"row-gap" => "row-gap",
        b"column-gap" => "column-gap",
        b"margin-top" => "margin-top",
        b"margin-right" => "margin-right",
        b"margin-bottom" => "margin-bottom",
        b"margin-left" => "margin-left",
        b"padding-top" => "padding-top",
        b"padding-right" => "padding-right",
        b"padding-bottom" => "padding-bottom",
        b"padding-left" => "padding-left",
        b"top" => "top",
        b"right" => "right",
        b"bottom" => "bottom",
        b"left" => "left",
        b"border-top-width" => "border-top-width",
        b"border-right-width" => "border-right-width",
        b"border-bottom-width" => "border-bottom-width",
        b"border-left-width" => "border-left-width",
        _ => return None,
    })
}

/// Retained key of a lowered keyword retained as canonical text.
const fn keyword_key(key: &str) -> Option<&'static str> {
    Some(match key.as_bytes() {
        b"display" => "display",
        b"box-sizing" => "box-sizing",
        b"flex-direction" => "flex-direction",
        b"flex-wrap" => "flex-wrap",
        b"justify-content" => "justify-content",
        b"align-items" => "align-items",
        b"align-content" => "align-content",
        b"align-self" => "align-self",
        b"justify-items" => "justify-items",
        b"justify-self" => "justify-self",
        b"position" => "position",
        b"overflow-x" => "overflow-x",
        b"overflow-y" => "overflow-y",
        b"visibility" => "visibility",
        b"pointer-events" => "pointer-events",
        // Forms a stacking context for the paint order.
        b"isolation" => "isolation",
        b"white-space" => "white-space",
        b"text-wrap" => "text-wrap",
        b"overflow-wrap" => "overflow-wrap",
        b"word-break" => "word-break",
        b"text-align" => "textAlign",
        b"text-transform" => "text-transform",
        _ => return None,
    })
}

/// Project winners (one declaration per lowered key) onto retained keys.
pub fn project_winners<'a>(winners: impl Iterator<Item = &'a LoweredDeclaration>) -> Projection {
    let mut out = Projection::default();
    let mut drop_shadows: Vec<&Shadow> = Vec::new();
    let mut emphasis = [false; 6];
    let mut has_emphasis = false;
    let mut corners = [None::<i64>; 4];
    let mut border_colors: [Option<(u32, &'static str, String)>; 4] = [None, None, None, None];
    let mut hidden_sides = [false; 4];
    let mut line_styles = [None::<&'static str>; 4];
    for declaration in winners {
        let key = declaration.key;
        if key.starts_with("transition-") || key == "animation" {
            out.motion.push((key, declaration.value.clone()));
            continue;
        }
        if let Some(slot) = CORNER_KEYS.iter().position(|corner| *corner == key) {
            match radius_px(&declaration.value) {
                Some(px) => corners[slot] = Some(px),
                None => out.unretained.push((
                    declaration.program_id,
                    key,
                    format!("{:?}", declaration.value),
                )),
            }
            continue;
        }
        if let Some(slot) = border_side(key, "-color") {
            match &declaration.value {
                LoweredValue::Color(Color::Rgba(rgba)) => {
                    border_colors[slot] = Some((declaration.program_id, key, rgba_text(*rgba)));
                }
                other => out.unretained.push((declaration.program_id, key, format!("{other:?}"))),
            }
            continue;
        }
        if let Some(slot) = border_side(key, "-style") {
            match &declaration.value {
                LoweredValue::Keyword("none" | "hidden") => {
                    hidden_sides[slot] = true;
                    line_styles[slot] = None;
                }
                // CSS: a border is drawn only once its style is not none; the colour then
                // defaults to currentcolor. Solid is the retained line default.
                LoweredValue::Keyword("solid") => {
                    line_styles[slot] = None;
                    out.styles.extend(text("solid").map(|v| ("border-style".to_owned(), v)));
                }
                LoweredValue::Keyword(word @ ("dashed" | "dotted" | "double")) => {
                    line_styles[slot] = Some(*word);
                    out.styles.extend(text("solid").map(|v| ("border-style".to_owned(), v)));
                }
                other => out.unretained.push((declaration.program_id, key, format!("{other:?}"))),
            }
            continue;
        }
        if key.starts_with("outline-") {
            // `currentcolor` is the default outline colour: it retains nothing.
            let current = matches!(
                declaration.value,
                LoweredValue::Color(Color::CurrentColor { alpha: u8::MAX })
            );
            match outline(key, &declaration.value) {
                Some(value) => {
                    out.styles.insert(key.to_owned(), value);
                }
                None if key == "outline-color" && current => {}
                None => out.unretained.push((
                    declaration.program_id,
                    key,
                    format!("{:?}", declaration.value),
                )),
            }
            continue;
        }
        // The caret is the terminal's own cursor: its colour is retained for the frame encoder,
        // which sets it on routes that honour it. `auto` and `currentcolor` retain nothing.
        if key == "caret-color" {
            if let LoweredValue::Color(Color::Rgba(rgba)) = &declaration.value {
                out.styles.extend(text(rgba_text(*rgba)).map(|v| (key.to_owned(), v)));
            }
            continue;
        }
        // D-30: these resolve but change nothing on cells (no glyph metrics, no SVG fill, no
        // widget accent).
        if NO_CELL_EFFECT.contains(&key) {
            continue;
        }
        let retained = match &declaration.value {
            LoweredValue::Keyword(word) => match key {
                "text-overflow" => {
                    out.styles
                        .insert("truncate".to_owned(), PropertyValue::Bool(*word == "ellipsis"));
                    continue;
                }
                "font-style" => {
                    has_emphasis = true;
                    emphasis[1] = matches!(*word, "italic" | "oblique");
                    continue;
                }
                "text-intensity" => {
                    has_emphasis = true;
                    emphasis[4] = *word == "dim";
                    continue;
                }
                "text-inverse" => {
                    has_emphasis = true;
                    emphasis[5] = *word == "inverse";
                    continue;
                }
                "text-decoration" => {
                    has_emphasis = true;
                    emphasis[2] = word.split(' ').any(|part| part == "underline");
                    emphasis[3] = word.split(' ').any(|part| part == "line-through");
                    continue;
                }
                "z-index" => text(word).map(|value| ("z-index", value)),
                "line-clamp" => Some(("line-clamp", PropertyValue::Integer(0))),
                _ => keyword_key(key).zip(text(word)),
            },
            LoweredValue::Text(value) => match key {
                "font-family" => text(font_family(value)).map(|value| ("fontFamily", value)),
                "aspect-ratio"
                | "grid-template-columns"
                | "grid-template-rows"
                | "grid-auto-columns"
                | "grid-auto-rows"
                | "grid-auto-flow"
                | "grid-column-start"
                | "grid-column-end"
                | "grid-row-start"
                | "grid-row-end"
                // Moved and scaled by the pixel route only; cells ignore them.
                | "translate"
                | "scale" => text(value).map(|retained| (key, retained)),
                _ => None,
            },
            LoweredValue::Integer(value) => match key {
                "order" | "z-index" | "line-clamp" => Some((key, PropertyValue::Integer(*value))),
                "font-weight" => {
                    has_emphasis = true;
                    emphasis[0] = *value >= 600;
                    Some(("fontWeight", PropertyValue::Integer(*value)))
                }
                _ => None,
            },
            LoweredValue::Number(value) => match key {
                // The layout mapper accepts integral weights only.
                "flex-grow" | "flex-shrink" if value.fract() == 0.0 => {
                    text(number(*value)).map(|retained| (key, retained))
                }
                "opacity" => {
                    #[expect(
                        clippy::cast_possible_truncation,
                        reason = "opacity is clamped to 0..=1 before scaling to 0..=255"
                    )]
                    let alpha = (value.clamp(0.0, 1.0) * 255.0).round() as i64;
                    Some(("opacity", PropertyValue::Integer(alpha)))
                }
                _ => None,
            },
            LoweredValue::Length(_) if key == "font-size" => {
                let px = font_size_px(&declaration.value);
                if let Some(whole) = px.and_then(one_row_font_px) {
                    out.styles.insert("fontPx".to_owned(), PropertyValue::Integer(whole));
                }
                px.map(|px| ("fontSize", PropertyValue::Integer(font_size_cells(px))))
            }
            LoweredValue::Length(length) => length_key(key).zip(text(length_text(length))),
            LoweredValue::Color(color) => match (key, color) {
                ("color", Color::Rgba(rgba)) => text(rgba_text(*rgba)).map(|v| ("foreground", v)),
                ("color", Color::CurrentColor { alpha: u8::MAX }) => {
                    text("inherit").map(|v| ("foreground", v))
                }
                ("background-color", Color::Rgba(rgba)) => {
                    text(rgba_text(*rgba)).map(|v| ("background", v))
                }
                _ => None,
            },
            LoweredValue::Gradient(None) => {
                out.styles.insert("gradient".to_owned(), PropertyValue::Gradient(None));
                continue;
            }
            LoweredValue::Gradient(Some(lowered)) => match gradient(lowered) {
                Some((value, shape, direction)) => {
                    out.styles.insert("gradient".to_owned(), PropertyValue::Gradient(Some(value)));
                    out.styles.extend(text(shape).map(|v| ("gradientShape".to_owned(), v)));
                    if let Some(direction) = direction {
                        out.styles
                            .extend(text(direction).map(|v| ("gradientDirection".to_owned(), v)));
                    }
                    continue;
                }
                None => None,
            },
            LoweredValue::Filter(list) => {
                drop_shadows.extend(&list.drop_shadows);
                if !list.functions.is_empty() {
                    out.styles.extend(text(list.to_text()).map(|v| ("filter".to_owned(), v)));
                }
                continue;
            }
            // A glyph shadow keeps its first drawable layer; the pixel route draws it, cells do not.
            LoweredValue::Shadows(shadows) if key == "text-shadow" => {
                let layer = shadows.iter().filter(|shadow| !shadow.inset).find_map(retained_shadow);
                let value = layer.map(|(value, _)| value);
                if value.is_none() && !shadows.is_empty() {
                    out.unretained.push((
                        declaration.program_id,
                        key,
                        format!("{:?}", declaration.value),
                    ));
                }
                out.styles.insert("textShadow".to_owned(), PropertyValue::Shadow(value));
                continue;
            }
            LoweredValue::Shadows(shadows) if shadows.is_empty() => {
                out.styles.insert("shadow".to_owned(), PropertyValue::Shadow(None));
                continue;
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
                    out.unretained.push((
                        declaration.program_id,
                        key,
                        format!("{:?}", declaration.value),
                    ));
                }
                continue;
            }
        };
        match retained {
            Some((retained_key, value)) => {
                out.styles.insert(retained_key.to_owned(), value);
            }
            None => out.unretained.push((
                declaration.program_id,
                key,
                format!("{:?}", declaration.value),
            )),
        }
    }
    append_drop_shadows(&mut out, &drop_shadows);
    if corners.iter().all(|corner| corner.is_some() && *corner == corners[0]) {
        out.styles.extend(corners[0].map(|px| ("radius".to_owned(), PropertyValue::Integer(px))));
    } else {
        for (key, corner) in RADIUS_KEYS.into_iter().zip(corners) {
            out.styles.extend(corner.map(|px| (key.to_owned(), PropertyValue::Integer(px))));
        }
    }
    // The retained border has one colour: the first side's, with differing sides reported.
    if let Some((_, _, first)) = border_colors.iter().flatten().next().cloned() {
        for (program_id, key, color) in border_colors.iter().flatten() {
            if *color != first {
                out.unretained.push((*program_id, key, color.clone()));
            }
        }
        out.styles.extend(text(first).map(|v| ("border".to_owned(), v)));
    }
    for (side, hidden) in SIDES.into_iter().zip(hidden_sides) {
        if hidden {
            out.styles.extend(text(ZERO_WIDTH).map(|v| (format!("border-{side}-width"), v)));
        }
    }
    for (side, style) in SIDES.into_iter().zip(line_styles) {
        if let Some(style) = style {
            out.styles.extend(text(style).map(|v| (format!("border-{side}-style"), v)));
        }
    }
    if has_emphasis {
        let words: Vec<&str> = ["bold", "italic", "underline", "strikethrough", "dim", "inverse"]
            .into_iter()
            .zip(emphasis)
            .filter_map(|(w, on)| on.then_some(w))
            .collect();
        if !words.is_empty() {
            if let Some(value) = text(words.join(" ")) {
                out.styles.insert("emphasis".to_owned(), value);
            }
        }
    }
    out
}
