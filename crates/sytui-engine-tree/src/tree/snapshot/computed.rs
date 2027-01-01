//! Reads the computed style values of one retained node from what the last layout left behind.

use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::{Engine, EngineResult, HostHandle};
use crate::node::RetainedNode;
use crate::{
    CellMetrics, CompactColor, LayoutAxis, LayoutCalcProperty, LayoutDisplay, LayoutGridBound,
    LayoutGridTrack, LayoutNode, LayoutUnits, LayoutUsedBox, LayoutUsedLength, LayoutWhiteSpace,
    PERCENT_BASIS_POINTS_PER_HUNDRED, StyleUnitAxis, compact_color, property_text, truecolor_rgba,
};

/// A used length, to two decimals.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ComputedLength {
    /// Terminal cells along the axis of the property; `None` for a length layout never uses.
    pub cells: Option<f64>,
    /// CSS pixels.
    pub pixels: f64,
}

/// One computed style value.
#[derive(Clone, Debug, PartialEq)]
pub enum ComputedValue {
    /// Red, green, blue and alpha, before anything is blended.
    Color([u8; 4]),
    /// A used length.
    Length(ComputedLength),
    /// A plain number.
    Number(f64),
    /// A CSS keyword.
    Keyword(String),
    /// Values in order; empty where the parts are not plain values.
    List(Vec<Self>),
}

type Styles = BTreeMap<String, PropertyValue>;

const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];

/// Keyword properties with the retained keys that set them, where the last one present wins as in
/// layout, and the keyword a box without any of them behaves as.
const KEYWORDS: [(&str, &[&str], &str); 8] = [
    ("position", &["position"], "static"),
    ("overflow-x", &["overflow", "overflow-x", "overflowX"], "visible"),
    ("overflow-y", &["overflow", "overflow-y", "overflowY"], "visible"),
    ("flex-wrap", &["flex-wrap", "flexWrap"], "nowrap"),
    ("justify-content", &["justify", "justify-content", "justifyContent"], "normal"),
    ("align-items", &["align", "align-items", "alignItems"], "normal"),
    ("align-self", &["align-self", "alignSelf"], "auto"),
    ("align-content", &["align-content", "alignContent"], "normal"),
];

/// Length properties, and whether they run along the columns.
const LENGTHS: [(&str, LayoutCalcProperty, bool); 21] = {
    use LayoutCalcProperty as P;
    [
        ("width", P::Width, true),
        ("height", P::Height, false),
        ("min-width", P::MinWidth, true),
        ("min-height", P::MinHeight, false),
        ("max-width", P::MaxWidth, true),
        ("max-height", P::MaxHeight, false),
        ("padding-top", P::PaddingTop, false),
        ("padding-right", P::PaddingRight, true),
        ("padding-bottom", P::PaddingBottom, false),
        ("padding-left", P::PaddingLeft, true),
        ("margin-top", P::MarginTop, false),
        ("margin-right", P::MarginRight, true),
        ("margin-bottom", P::MarginBottom, false),
        ("margin-left", P::MarginLeft, true),
        ("row-gap", P::RowGap, false),
        ("column-gap", P::ColumnGap, true),
        ("top", P::Top, false),
        ("right", P::Right, true),
        ("bottom", P::Bottom, false),
        ("left", P::Left, true),
        ("flex-basis", P::FlexBasis, true),
    ]
};

/// The other properties only a laid-out node has a value for.
const LAID_OUT: [&str; 9] = [
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-style",
    "flex-direction",
    "flex-grow",
    "flex-shrink",
    "grid-template-columns",
];

impl Engine {
    /// The computed style values of `handle` where it stands: inheritance, theme scope, state
    /// variants and a running transition included, lengths as the last layout used them. A value
    /// the engine does not know on this node is `None`.
    ///
    /// Nothing is kept for this read and nothing is laid out by it.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale or unknown.
    pub fn computed_values(
        &self,
        handle: HostHandle,
    ) -> EngineResult<Vec<(String, Option<ComputedValue>)>> {
        let id = self.state.require_handle(handle)?;
        let Some(node) = self.state.nodes.get(&id) else { return Ok(Vec::new()) };
        let laid_out = self.state.layout_cache.used_box(id.get(), handle.generation().get());
        let laid_out = laid_out.as_ref();
        let mut values = Vec::with_capacity(64);
        self.push_paint(node, &mut values);
        push_flow(node, laid_out, &mut values);
        if let Some(laid_out) = laid_out {
            let cell = self.state.layout_cell();
            let cell = cell.map_or(CellMetrics::FALLBACK, CellMetrics::proportioned);
            let scale = Scale { units: laid_out.units(), cell };
            push_layout(laid_out, scale, &mut values);
        } else {
            let lengths = LENGTHS.iter().map(|(name, ..)| *name);
            values.extend(lengths.chain(LAID_OUT).map(|name| (name, None)));
        }
        push_borders(node, laid_out, &mut values);
        push_text(node, laid_out, &mut values);
        Ok(values.into_iter().map(|(name, value)| (name.to_owned(), value)).collect())
    }

    fn push_paint(&self, node: &RetainedNode, values: &mut Values) {
        let foreground = node.resolved_foreground.as_deref().and_then(color);
        values.push(("color", foreground.clone()));
        let mut background = node;
        while word(&background.styles, &["background"]) == Some("inherit")
            && let Some(parent) = background.parent.and_then(|id| self.state.nodes.get(&id))
        {
            background = parent;
        }
        values.push((
            "background-color",
            match word(&background.styles, &["background"]) {
                None | Some("inherit") => Some(ComputedValue::Color([0; 4])),
                Some(text) => color(text),
            },
        ));
        for (side, name) in SIDES.iter().zip([
            "border-top-color",
            "border-right-color",
            "border-bottom-color",
            "border-left-color",
        ]) {
            let own = word(&node.styles, &["border", &format!("border-{side}-color")]);
            values.push((name, own.map_or_else(|| foreground.clone(), color)));
        }
        let opacity = match node.styles.get("opacity") {
            Some(PropertyValue::Integer(alpha)) => {
                u8::try_from(*alpha).map_or(1.0, |alpha| hundredths(f64::from(alpha) / 255.0))
            }
            _ => 1.0,
        };
        values.push(("opacity", Some(ComputedValue::Number(opacity))));
        let hidden = crate::retained_render::is_hidden(&self.state.nodes, node);
        values.push(("visibility", keyword(if hidden { "hidden" } else { "visible" })));
    }
}

type Values = Vec<(&'static str, Option<ComputedValue>)>;

/// How lengths of the solve are told in cells and CSS pixels.
#[derive(Clone, Copy)]
struct Scale {
    units: LayoutUnits,
    cell: CellMetrics,
}

impl Scale {
    #[expect(clippy::cast_precision_loss, reason = "admitted lengths are far below 2^53")]
    fn length(self, units: i64, columns: bool) -> ComputedValue {
        let (per_cell, axis) = if columns {
            (self.units.columns, StyleUnitAxis::Width)
        } else {
            (self.units.rows, StyleUnitAxis::Height)
        };
        let cells = units as f64 / f64::from(per_cell);
        let pixels = cells * f64::from(self.cell.along(axis)) / f64::from(self.cell.per_pixel());
        let (cells, pixels) = (Some(hundredths(cells)), hundredths(pixels));
        ComputedValue::Length(ComputedLength { cells, pixels })
    }
}

fn push_flow(node: &RetainedNode, laid_out: Option<&LayoutUsedBox<'_>>, values: &mut Values) {
    let styles = &node.styles;
    let display = laid_out.map(LayoutUsedBox::node).map(display_word);
    values.push(("display", display.and_then(keyword)));
    values.push((
        "z-index",
        match styles.get("z-index") {
            Some(PropertyValue::Integer(level)) => Some(integer(*level)),
            _ => keyword("auto"),
        },
    ));
    for (name, keys, initial) in KEYWORDS {
        values.push((name, keyword(word(styles, keys).unwrap_or(initial))));
    }
}

fn push_layout(laid_out: &LayoutUsedBox<'_>, scale: Scale, values: &mut Values) {
    let node = laid_out.node();
    let in_row = laid_out.in_row();
    for (name, property, columns) in LENGTHS {
        let columns = if property == LayoutCalcProperty::FlexBasis { in_row } else { columns };
        let value = laid_out.length(property).map(|length| match length {
            LayoutUsedLength::Units(units) => scale.length(units, columns),
            LayoutUsedLength::Keyword(word) => ComputedValue::Keyword(word.to_owned()),
        });
        values.push((name, value));
    }
    for (name, width, columns) in [
        ("border-top-width", node.border.top, false),
        ("border-right-width", node.border.right, true),
        ("border-bottom-width", node.border.bottom, false),
        ("border-left-width", node.border.left, true),
    ] {
        values.push((name, Some(scale.length(i64::from(width), columns))));
    }
    let row = node.display != LayoutDisplay::Flex || node.direction == LayoutAxis::Row;
    values.push((
        "flex-direction",
        keyword(match (row, node.reverse) {
            (true, false) => "row",
            (true, true) => "row-reverse",
            (false, false) => "column",
            (false, true) => "column-reverse",
        }),
    ));
    values.push(("flex-grow", Some(ComputedValue::Number(f64::from(node.flex_grow)))));
    values.push(("flex-shrink", Some(ComputedValue::Number(f64::from(node.flex_shrink)))));
    values.push(("grid-template-columns", columns(laid_out, scale)));
}

/// The column tracks of a grid: lengths, and the word of a flexible or content-sized track.
fn columns(laid_out: &LayoutUsedBox<'_>, scale: Scale) -> Option<ComputedValue> {
    let template = &laid_out.node().grid.columns;
    if template.tracks.is_empty() && template.repeat.is_none() {
        return keyword("none");
    }
    let content = laid_out.content_width();
    let tracks = if template.repeat.is_none() {
        template.tracks.iter().map(|track| track_value(*track, content, scale)).collect()
    } else {
        None
    };
    Some(ComputedValue::List(tracks.unwrap_or_default()))
}

fn track_value(
    track: LayoutGridTrack,
    content: Option<u32>,
    scale: Scale,
) -> Option<ComputedValue> {
    if let (LayoutGridBound::Auto, LayoutGridBound::Fr(weight)) = (track.min, track.max) {
        return Some(ComputedValue::Keyword(format!("{}fr", f64::from(weight) / 1000.0)));
    }
    if track.min != track.max {
        return None;
    }
    match track.max {
        LayoutGridBound::Auto => keyword("auto"),
        LayoutGridBound::MinContent => keyword("min-content"),
        LayoutGridBound::MaxContent => keyword("max-content"),
        LayoutGridBound::Fixed(length) => Some(scale.length(i64::from(length), true)),
        LayoutGridBound::Percent(points) => {
            let share = i64::from(content?) * i64::from(points);
            Some(scale.length(share / i64::from(PERCENT_BASIS_POINTS_PER_HUNDRED), true))
        }
        LayoutGridBound::Fr(_)
        | LayoutGridBound::FitContent(_)
        | LayoutGridBound::FitContentPercent(_) => None,
    }
}

fn push_borders(node: &RetainedNode, laid_out: Option<&LayoutUsedBox<'_>>, values: &mut Values) {
    let corner = |key: &str| match node.styles.get(key).or_else(|| node.styles.get("radius")) {
        None => Some(pixels(0)),
        Some(PropertyValue::Integer(radius)) => Some(pixels(*radius)),
        Some(_) => None,
    };
    let corners = ["radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"]
        .map(corner)
        .into_iter()
        .collect::<Option<Vec<_>>>();
    values.push(("border-radius", corners.map(shared)));
    let Some(border) = laid_out.map(|laid_out| laid_out.node().border) else { return };
    let widths = [border.top, border.right, border.bottom, border.left];
    let styles = SIDES.iter().zip(widths).map(|(side, width)| {
        let keys = ["border-style", &*format!("border-{side}-style")];
        let style = word(&node.styles, &keys).filter(|_| width > 0);
        ComputedValue::Keyword(style.unwrap_or("none").to_owned())
    });
    values.push(("border-style", Some(shared(styles.collect()))));
}

fn push_text(node: &RetainedNode, laid_out: Option<&LayoutUsedBox<'_>>, values: &mut Values) {
    let emphasis = node.resolved_emphasis.as_deref().unwrap_or_default();
    let has = |wanted: &str| emphasis.split_ascii_whitespace().any(|word| word == wanted);
    let weight = node.resolved_type.weight.unwrap_or(if has("bold") { 700 } else { 400 });
    values.push(("font-weight", Some(integer(weight))));
    values.push(("text-align", keyword(node.resolved_type.align.as_deref().unwrap_or("start"))));
    let underlined = emphasis.split_ascii_whitespace().any(|word| word.starts_with("underline"));
    let struck = has("strikethrough") || has("line-through");
    values.push((
        "text-decoration-line",
        keyword(match (underlined, struck) {
            (false, false) => "none",
            (true, false) => "underline",
            (false, true) => "line-through",
            (true, true) => "underline line-through",
        }),
    ));
    let inline = laid_out
        .and_then(|laid_out| laid_out.node().text.as_ref())
        .is_some_and(|text| text.policy.inline);
    values.push((
        "white-space",
        keyword(match node.resolved_flow.white_space {
            LayoutWhiteSpace::Unauthored if !inline => "pre-wrap",
            LayoutWhiteSpace::Unauthored | LayoutWhiteSpace::Normal => "normal",
            LayoutWhiteSpace::NoWrap => "nowrap",
            LayoutWhiteSpace::Pre => "pre",
            LayoutWhiteSpace::PreWrap => "pre-wrap",
            LayoutWhiteSpace::PreLine => "pre-line",
        }),
    ));
    values.push((
        "line-clamp",
        match node.resolved_flow.line_clamp {
            Some(rows) => Some(ComputedValue::Number(f64::from(rows))),
            None => keyword("none"),
        },
    ));
}

/// The text of the last of `keys` that `styles` holds.
fn word<'a>(styles: &'a Styles, keys: &[&str]) -> Option<&'a str> {
    keys.iter().rev().find_map(|key| styles.get(*key)).and_then(property_text)
}

/// A retained color; `None` for one the terminal decides.
fn color(text: &str) -> Option<ComputedValue> {
    if text == "transparent" {
        return Some(ComputedValue::Color([0; 4]));
    }
    if let Some((red, green, blue, alpha)) = truecolor_rgba(text) {
        return Some(ComputedValue::Color([red, green, blue, alpha]));
    }
    let (red, green, blue) = match compact_color(text)? {
        CompactColor::TrueColor { red, green, blue } => (red, green, blue),
        CompactColor::Ansi256(index @ 16..) => crate::style_color::ansi256_rgb(index),
        CompactColor::Default | CompactColor::Ansi16(_) | CompactColor::Ansi256(_) => return None,
    };
    Some(ComputedValue::Color([red, green, blue, u8::MAX]))
}

const fn display_word(node: &LayoutNode) -> &'static str {
    match (node.display, node.shrink_to_fit) {
        (LayoutDisplay::Flex, false) => "flex",
        (LayoutDisplay::Flex, true) => "inline-flex",
        (LayoutDisplay::Block, false) => "block",
        (LayoutDisplay::Block, true) => "inline-block",
        (LayoutDisplay::Grid, false) => "grid",
        (LayoutDisplay::Grid, true) => "inline-grid",
        (LayoutDisplay::Inline, _) => "inline",
        (LayoutDisplay::None, _) => "none",
    }
}

#[expect(clippy::unnecessary_wraps, reason = "every value of the table is optional")]
fn keyword(word: &str) -> Option<ComputedValue> {
    Some(ComputedValue::Keyword(word.to_owned()))
}

/// The one value all sides share, or all of them in order.
fn shared(mut sides: Vec<ComputedValue>) -> ComputedValue {
    if sides.windows(2).all(|pair| pair[0] == pair[1])
        && let Some(side) = sides.pop()
    {
        return side;
    }
    ComputedValue::List(sides)
}

#[expect(clippy::cast_precision_loss, reason = "admitted style integers are far below 2^53")]
const fn integer(value: i64) -> ComputedValue {
    ComputedValue::Number(value as f64)
}

/// An authored pixel length that layout never turned into cells.
#[expect(clippy::cast_precision_loss, reason = "admitted style integers are far below 2^53")]
const fn pixels(value: i64) -> ComputedValue {
    ComputedValue::Length(ComputedLength { cells: None, pixels: value as f64 })
}

/// `value` to two decimals: as fine as 255 steps of an alpha or the fractions of a pixel tell.
fn hundredths(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}
