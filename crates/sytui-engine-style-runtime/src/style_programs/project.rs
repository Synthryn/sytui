//! Projection of cascade-winning lowered declarations onto the retained host style keys.
//!
//! Lengths keep their unquantized `sum()/min()/max()` text for the layout-time resolver. A winner
//! with no retained representation is reported, never dropped silently.
use std::collections::BTreeMap;

use sytui_protocol::{BoundedText, PropertyValue, StylePaintColor};

use super::limits::{self, Limit};
use crate::MAX_STYLE_RADIUS;
use crate::style_css::{Color, Length, LengthExpr, LoweredDeclaration, LoweredValue, Rgba, Shadow};

mod painted;
use painted::append_drop_shadows;

const MAX_RETAINED_TEXT_BYTES: u32 = 4096;

/// Retained styles of one node plus the lowered keys that could not be retained.
#[derive(Debug, Default)]
pub struct Projection {
    /// Retained style values by property name.
    pub styles: BTreeMap<String, PropertyValue>,
    /// Declarations lowered but not retained: `(program, property, value)`.
    pub unretained: Vec<(u32, &'static str, String)>,
    /// Declarations that are kept but cannot change the output as written, or were dropped for a
    /// documented limitation: `(program, property, limit)`.
    pub limits: Vec<(u32, &'static str, &'static Limit)>,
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

pub(super) fn rgba_text(color: Rgba) -> String {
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
const NO_CELL_EFFECT: [&str; 6] = [
    "line-height",
    "letter-spacing",
    "fill",
    "accent-color",
    // The container marker: the host publishes container evidence for every node, so there
    // is nothing to retain; `@md:` conditions read that evidence.
    "container-type",
    "container-name",
];
const ZERO_WIDTH: &str = "sum(0,0,0,0,0,0)";
/// Retained keys of the shadow layers (value, inset flag).
///
/// The first is the one the style IR holds; the others are the extra layers of a multi-layer
/// `box-shadow`, such as a ring plus a drop shadow (Tailwind composes at most five).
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

/// A radius the retained paint can hold: whole logical pixels, where `full` clamps to the style
/// maximum (the rasterizer shrinks it to fit the box), or a percentage of the box such as `50%`.
/// Viewport terms, sums of a percentage and a length, and `min`/`max` need geometry the
/// projection does not have.
fn radius(value: &LoweredValue) -> Option<PropertyValue> {
    let maximum = i64::from(MAX_STYLE_RADIUS);
    let LoweredValue::Length(Length::Expr(LengthExpr::Sum(sum))) = value else {
        return matches!(value, LoweredValue::Length(Length::Full))
            .then_some(PropertyValue::Integer(maximum));
    };
    if sum.vw != 0.0 || sum.vh != 0.0 || sum.ch != 0.0 {
        return None;
    }
    if sum.percent != 0.0 {
        return (sum.px == 0.0 && sum.em == 0.0 && sum.percent > 0.0)
            .then(|| text(format!("{}%", number(sum.percent))))?;
    }
    let px = (sum.px + sum.em * 16.0).clamp(0.0, 32_768.0).round();
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped to the style radius range before the cast"
    )]
    Some(PropertyValue::Integer((px as i64).min(maximum)))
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

/// CSS pixels of a `font-size` the projection can resolve without geometry; `%`, viewport and
/// `ch` terms need the parent size, the viewport or the cell size and are dropped, and so is a
/// `min()`/`max()`/`clamp()` with one of them.
fn font_size_px(value: &LoweredValue) -> Option<f64> {
    fn resolve(expr: &LengthExpr) -> Option<f64> {
        match expr {
            LengthExpr::Sum(sum)
                if sum.percent != 0.0 || sum.vw != 0.0 || sum.vh != 0.0 || sum.ch != 0.0 =>
            {
                None
            }
            LengthExpr::Sum(sum) => Some(sum.px + sum.em * 16.0),
            LengthExpr::Min(terms) => {
                terms.iter().map(resolve).try_fold(f64::INFINITY, |a, t| Some(a.min(t?)))
            }
            LengthExpr::Max(terms) => {
                terms.iter().map(resolve).try_fold(f64::NEG_INFINITY, |a, t| Some(a.max(t?)))
            }
        }
    }
    let LoweredValue::Length(Length::Expr(expr)) = value else { return None };
    resolve(expr).filter(|px| px.is_finite())
}

/// Display size in whole cells of a font size: a row holds 16 CSS pixels, and the retained text
/// reserves that many rows and columns per character.
fn font_size_cells(px: f64) -> i64 {
    #[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
    let cells = (px.round() / 16.0).ceil().clamp(1.0, 9.0) as i64;
    cells
}

/// Whole pixels of a font size, the glyph size the pixel route scales from the cell.
fn font_px(px: f64) -> i64 {
    #[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
    let whole = px.clamp(1.0, 512.0).round() as i64;
    whole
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
        ("outline-color", LoweredValue::Color(color)) => color_text(*color),
        _ => None,
    }
}

const fn paint_color(color: Color) -> Option<StylePaintColor> {
    match color {
        Color::Rgba(Rgba { r, g, b, a }) => {
            Some(StylePaintColor::Rgba { red: r, green: g, blue: b, alpha: a })
        }
        Color::Ansi16(index) => Some(StylePaintColor::Ansi16(index)),
        Color::Ansi256(index) => Some(StylePaintColor::Ansi256(index)),
        Color::CurrentColor { .. } => None,
    }
}

/// The retained text of a colour; `currentColor` has none.
fn color_text(color: Color) -> Option<PropertyValue> {
    match color {
        Color::Rgba(rgba) => text(rgba_text(rgba)),
        Color::Ansi16(index) => text(format!("ansi16:{index}")),
        Color::Ansi256(index) => text(format!("ansi256:{index}")),
        Color::CurrentColor { .. } => None,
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
        b"scroll-margin-top" => "scroll-margin-top",
        b"scroll-margin-right" => "scroll-margin-right",
        b"scroll-margin-bottom" => "scroll-margin-bottom",
        b"scroll-margin-left" => "scroll-margin-left",
        b"scroll-padding-top" => "scroll-padding-top",
        b"scroll-padding-right" => "scroll-padding-right",
        b"scroll-padding-bottom" => "scroll-padding-bottom",
        b"scroll-padding-left" => "scroll-padding-left",
        b"border-top-width" => "border-top-width",
        b"border-right-width" => "border-right-width",
        b"border-bottom-width" => "border-bottom-width",
        b"border-left-width" => "border-left-width",
        _ => return None,
    })
}

/// Retained key of the CSS `direction` property.
pub const WRITING_DIRECTION: &str = "writing-direction";

/// Retained key of a lowered keyword retained as canonical text.
const fn keyword_key(key: &str) -> Option<&'static str> {
    Some(match key.as_bytes() {
        b"display" => "display",
        b"box-sizing" => "box-sizing",
        // `direction` is the retained name of the flex axis.
        b"direction" => WRITING_DIRECTION,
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
        b"overflow-anchor" => "overflow-anchor",
        b"overscroll-behavior-x" => "overscroll-behavior-x",
        b"overscroll-behavior-y" => "overscroll-behavior-y",
        b"visibility" => "visibility",
        b"pointer-events" => "pointer-events",
        b"cursor" => "cursor",
        // The retained key the glyph-profile inheritance reads.
        b"glyph-profile" => "glyphProfile",
        b"isolation" => "isolation",
        b"white-space" => "white-space",
        b"text-wrap" => "text-wrap",
        b"overflow-wrap" => "overflow-wrap",
        b"word-break" => "word-break",
        b"text-align" => "textAlign",
        b"font-variant-numeric" => "fontVariantNumeric",
        b"text-transform" => "text-transform",
        _ => return None,
    })
}

/// Project winners (one declaration per lowered key) onto retained keys.
pub fn project_winners<'a>(winners: impl Iterator<Item = &'a LoweredDeclaration>) -> Projection {
    let mut projector = Projector::default();
    for declaration in winners {
        projector.add(declaration);
    }
    projector.finish()
}

/// How one declaration's value is retained.
enum Retention {
    /// The declaration already wrote its styles (or deliberately retains nothing).
    Handled,
    /// One retained key and value, or `None` when the value cannot be retained.
    Pair(Option<(&'static str, PropertyValue)>),
}

/// Per-node state that spans declarations: corners, border sides and emphasis words merge into
/// single retained keys once every winner has been seen.
#[derive(Default)]
struct Projector<'a> {
    out: Projection,
    /// `drop-shadow()` layers, appended after the `box-shadow` layers once every winner is seen.
    drop_shadows: Vec<&'a Shadow>,
    emphasis: [bool; 6],
    has_emphasis: bool,
    /// The emphasis word of an underline that is not straight.
    underline: Option<&'static str>,
    /// `font-style: normal` was authored, which switches an inherited italic off.
    upright: bool,
    corners: [Option<PropertyValue>; 4],
    border_colors: [Option<(u32, &'static str, String)>; 4],
    hidden_sides: [bool; 4],
    line_styles: [Option<&'static str>; 4],
    /// The declaration that asked for `background-clip: text`.
    clip_text: Option<(u32, &'static str)>,
}

impl<'a> Projector<'a> {
    fn unretained(&mut self, declaration: &LoweredDeclaration) {
        self.out.unretained.push((
            declaration.program_id,
            declaration.key,
            format!("{:?}", declaration.value),
        ));
    }

    fn add(&mut self, declaration: &'a LoweredDeclaration) {
        if self.add_grouped(declaration) {
            return;
        }
        match self.retain(declaration) {
            Retention::Handled => {}
            Retention::Pair(Some((retained_key, value))) => {
                self.out.styles.insert(retained_key.to_owned(), value);
            }
            Retention::Pair(None) if declaration.key == "font-size" => {
                self.out.limits.push((
                    declaration.program_id,
                    declaration.key,
                    &limits::FONT_SIZE_UNIT,
                ));
            }
            Retention::Pair(None) => self.unretained(declaration),
        }
    }

    /// Declarations that feed a merged key (corners, border sides) or retain nothing on cells.
    /// Returns whether the declaration was consumed.
    fn add_grouped(&mut self, declaration: &LoweredDeclaration) -> bool {
        let key = declaration.key;
        if key == "background-clip" {
            match declaration.value {
                LoweredValue::Keyword("text") => {
                    self.clip_text = Some((declaration.program_id, key));
                }
                // `border-box` is what an unset key paints.
                LoweredValue::Keyword(word @ ("padding-box" | "content-box")) => {
                    self.out.styles.extend(text(word).map(|value| (key.to_owned(), value)));
                }
                _ => {}
            }
            return true;
        }
        if key.starts_with("transition-") || key.starts_with("animation") {
            if let LoweredValue::Text(animation) = &declaration.value
                && !super::motion::plays_from_a_class(animation)
            {
                self.out.limits.push((declaration.program_id, key, &limits::CUSTOM_KEYFRAMES));
            }
            self.out.motion.push((key, declaration.value.clone()));
            return true;
        }
        if let Some(slot) = CORNER_KEYS.iter().position(|corner| *corner == key) {
            match radius(&declaration.value) {
                Some(radius) => self.corners[slot] = Some(radius),
                None => self.unretained(declaration),
            }
            return true;
        }
        if let Some(slot) = border_side(key, "-color") {
            let retained = match &declaration.value {
                LoweredValue::Color(color) => color_text(*color),
                _ => None,
            };
            match retained {
                Some(PropertyValue::Text(color)) => {
                    self.border_colors[slot] =
                        Some((declaration.program_id, key, color.as_str().to_owned()));
                }
                _ => self.unretained(declaration),
            }
            return true;
        }
        if let Some(slot) = border_side(key, "-style") {
            self.add_border_style(slot, declaration);
            return true;
        }
        if key.starts_with("outline-") {
            // `currentcolor` is the default outline colour: it retains nothing.
            let current = matches!(
                declaration.value,
                LoweredValue::Color(Color::CurrentColor { alpha: u8::MAX })
            );
            match outline(key, &declaration.value) {
                Some(value) => {
                    self.out.styles.insert(key.to_owned(), value);
                }
                None if key == "outline-color" && current => {}
                None => self.unretained(declaration),
            }
            return true;
        }
        // The caret is the terminal's own cursor: its colour is retained for the frame encoder,
        // which sets it on routes that honour it. `auto` and `currentcolor` retain nothing.
        if key == "caret-color" {
            if let LoweredValue::Color(Color::Rgba(rgba)) = &declaration.value {
                self.out.styles.extend(text(rgba_text(*rgba)).map(|v| (key.to_owned(), v)));
            }
            return true;
        }
        if key == "caret-shape" {
            if let LoweredValue::Keyword(shape) = &declaration.value {
                self.out.styles.extend(text(*shape).map(|v| (key.to_owned(), v)));
            }
            return true;
        }
        // These resolve but change nothing on cells: no glyph metrics, SVG fill or widget accent.
        if !NO_CELL_EFFECT.contains(&key) {
            return false;
        }
        let limit = match key {
            "line-height" | "letter-spacing" => Some(&limits::TEXT_METRICS),
            "fill" | "accent-color" => Some(&limits::COLOR_UTILITY),
            _ => None,
        };
        if let Some(limit) = limit {
            self.out.limits.push((declaration.program_id, key, limit));
        }
        true
    }

    fn add_border_style(&mut self, slot: usize, declaration: &LoweredDeclaration) {
        match &declaration.value {
            LoweredValue::Keyword("none" | "hidden") => {
                self.hidden_sides[slot] = true;
                self.line_styles[slot] = None;
            }
            // CSS: a border is drawn only once its style is not none; the colour then
            // defaults to currentcolor. Solid is the retained line default.
            LoweredValue::Keyword("solid") => {
                self.line_styles[slot] = None;
                self.out.styles.extend(text("solid").map(|v| ("border-style".to_owned(), v)));
            }
            LoweredValue::Keyword(word @ ("dashed" | "dotted" | "double")) => {
                self.line_styles[slot] = Some(*word);
                self.out.styles.extend(text("solid").map(|v| ("border-style".to_owned(), v)));
            }
            _ => self.unretained(declaration),
        }
    }

    fn retain(&mut self, declaration: &'a LoweredDeclaration) -> Retention {
        let key = declaration.key;
        match &declaration.value {
            LoweredValue::Keyword(word) => self.retain_keyword(key, word),
            LoweredValue::Text(value) => {
                if key == "scale" {
                    self.out.limits.push((declaration.program_id, key, &limits::CELL_TRANSFORM));
                }
                Retention::Pair(match key {
                "font-family" => text(font_family(value)).map(|value| ("fontFamily", value)),
                "aspect-ratio"
                | "grid-template-columns"
                | "grid-template-rows"
                | "grid-template-areas"
                | "grid-auto-columns"
                | "grid-auto-rows"
                | "grid-auto-flow"
                | "grid-column-start"
                | "grid-column-end"
                | "grid-row-start"
                | "grid-row-end"
                | "scroll-snap-type"
                | "scroll-snap-align"
                // `translate` moves whole cells on the cell route; `scale` is the pixel route's.
                | "translate"
                | "scale" => text(value).map(|retained| (key, retained)),
                _ => None,
                })
            }
            LoweredValue::Integer(value) => Retention::Pair(match key {
                "order" | "z-index" | "line-clamp" => Some((key, PropertyValue::Integer(*value))),
                "font-weight" => {
                    self.has_emphasis = true;
                    self.emphasis[0] = *value >= 600;
                    Some(("fontWeight", PropertyValue::Integer(*value)))
                }
                _ => None,
            }),
            LoweredValue::Number(value) => Retention::Pair(match key {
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
            }),
            LoweredValue::Length(_) if key == "font-size" => {
                let px = font_size_px(&declaration.value);
                if let Some(whole) = px.map(font_px) {
                    self.out.styles.insert("fontPx".to_owned(), PropertyValue::Integer(whole));
                }
                Retention::Pair(
                    px.map(|px| ("fontSize", PropertyValue::Integer(font_size_cells(px)))),
                )
            }
            LoweredValue::Length(length) => {
                Retention::Pair(length_key(key).zip(text(length_text(length))))
            }
            LoweredValue::Color(color) => Retention::Pair(match (key, color) {
                ("color", Color::CurrentColor { alpha: u8::MAX }) => {
                    text("inherit").map(|v| ("foreground", v))
                }
                ("color", color) => color_text(*color).map(|v| ("foreground", v)),
                ("background-color", color) => color_text(*color).map(|v| ("background", v)),
                _ => None,
            }),
            LoweredValue::Gradient(_) | LoweredValue::Filter(_) | LoweredValue::Shadows(_) => {
                self.retain_painted(declaration)
            }
        }
    }

    fn retain_keyword(&mut self, key: &'static str, word: &'static str) -> Retention {
        let pair = match key {
            "text-overflow" => {
                self.out
                    .styles
                    .insert("truncate".to_owned(), PropertyValue::Bool(word == "ellipsis"));
                return Retention::Handled;
            }
            "font-style" => {
                self.has_emphasis = true;
                self.emphasis[1] = matches!(word, "italic" | "oblique");
                self.upright = !self.emphasis[1];
                return Retention::Handled;
            }
            "text-intensity" => {
                self.has_emphasis = true;
                self.emphasis[4] = word == "dim";
                return Retention::Handled;
            }
            "text-inverse" => {
                self.has_emphasis = true;
                self.emphasis[5] = word == "inverse";
                return Retention::Handled;
            }
            "text-decoration" => {
                self.has_emphasis = true;
                self.emphasis[2] = word.split(' ').any(|part| part == "underline");
                self.emphasis[3] = word.split(' ').any(|part| part == "line-through");
                // The cell attributes carry no overline, so the declaration stays for the pixel route.
                if word.split(' ').any(|part| part == "overline") {
                    return Retention::Pair(None);
                }
                return Retention::Handled;
            }
            "text-decoration-style" => {
                self.underline = match word {
                    "double" => Some("underline-double"),
                    "wavy" => Some("underline-wavy"),
                    "dotted" => Some("underline-dotted"),
                    "dashed" => Some("underline-dashed"),
                    _ => None,
                };
                return Retention::Handled;
            }
            "z-index" => text(word).map(|value| ("z-index", value)),
            "line-clamp" => Some(("line-clamp", PropertyValue::Integer(0))),
            _ => keyword_key(key).zip(text(word)),
        };
        Retention::Pair(pair)
    }

    fn finish(mut self) -> Projection {
        self.clip_to_text();
        append_drop_shadows(&mut self.out, &self.drop_shadows);
        let out = &mut self.out;
        let corners = std::mem::take(&mut self.corners);
        if corners.iter().all(|corner| corner.is_some() && *corner == corners[0]) {
            let [corner, ..] = corners;
            out.styles.extend(corner.map(|radius| ("radius".to_owned(), radius)));
        } else {
            for (key, corner) in RADIUS_KEYS.into_iter().zip(corners) {
                out.styles.extend(corner.map(|radius| (key.to_owned(), radius)));
            }
        }
        // Cells draw one border colour, the first side's, with differing sides reported.
        // Pixels draw each side in its own.
        if let Some((_, _, first)) = self.border_colors.iter().flatten().next().cloned() {
            let mut reported = None;
            for (program_id, key, color) in self.border_colors.iter().flatten() {
                if *color != first && reported.replace(*program_id) != Some(*program_id) {
                    out.limits.push((*program_id, key, &limits::BORDER_COLOR));
                }
            }
            if reported.is_some() {
                for (side, color) in SIDES.into_iter().zip(&self.border_colors) {
                    if let Some((_, _, color)) = color {
                        let key = format!("border-{side}-color");
                        out.styles.extend(text(color).map(|v| (key, v)));
                    }
                }
            }
            out.styles.extend(text(first).map(|v| ("border".to_owned(), v)));
        }
        for (side, hidden) in SIDES.into_iter().zip(self.hidden_sides) {
            if hidden {
                out.styles.extend(text(ZERO_WIDTH).map(|v| (format!("border-{side}-width"), v)));
            }
        }
        for (side, style) in SIDES.into_iter().zip(self.line_styles) {
            if let Some(style) = style {
                out.styles.extend(text(style).map(|v| (format!("border-{side}-style"), v)));
            }
        }
        if self.has_emphasis {
            let words: Vec<&str> = [
                "bold",
                "italic",
                self.underline.unwrap_or("underline"),
                "strikethrough",
                "dim",
                "inverse",
            ]
            .into_iter()
            .zip(self.emphasis)
            .filter_map(|(w, on)| on.then_some(w))
            .chain(self.upright.then_some("not-italic"))
            .collect();
            if !words.is_empty()
                && let Some(value) = text(words.join(" "))
            {
                out.styles.insert("emphasis".to_owned(), value);
            }
        }
        self.out
    }
}
