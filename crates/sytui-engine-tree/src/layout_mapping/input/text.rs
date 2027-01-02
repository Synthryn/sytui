//! Text measurement for layout mapping, memoized by content and text policy.

use super::{
    BTreeMap, LayoutAutoMargin, LayoutDisplay, LayoutMappingError, LayoutMargin, LayoutNode,
    LayoutOverflowWrap, LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutWhiteSpace,
    LayoutWordBreak, MAX_UNICODE_INPUT_BYTES, MEASURE_HEIGHT, MEASURE_WIDTH, MarginSide, NodeKind,
    PropertyValue, RetainedNode, UnicodeClusterKind, default_unicode_profile, try_segment_utf8,
};

/// Entries and key bytes one thread keeps for repeated non-ASCII measurements.
const TEXT_MEMO_ENTRIES: usize = 4_096;
const TEXT_MEMO_BYTES: usize = 1 << 20;

#[derive(Default)]
struct TextCellsMemo {
    entries: std::collections::HashMap<Box<str>, (usize, usize)>,
    bytes: usize,
}

thread_local! {
    static TEXT_CELLS_MEMO: std::cell::RefCell<TextCellsMemo> =
        std::cell::RefCell::new(TextCellsMemo::default());
}

/// Cells `(width, height)` of display text.
///
/// Printable ASCII is one single-width cluster per byte under every supported
/// profile, so it needs no grapheme segmentation. Other text is segmented once
/// and remembered by exact content in a small per-thread memo: layout re-maps
/// every node on every solve, and a pure function of the text never goes stale.
/// Input the segmenter refuses is never remembered, so it keeps failing.
pub(crate) fn text_cells(text: &str) -> Result<(usize, usize), LayoutMappingError> {
    if text.len() <= MAX_UNICODE_INPUT_BYTES
        && text.bytes().all(|byte| (0x20..0x7f).contains(&byte))
    {
        return Ok((text.len(), 1));
    }
    if text.len() > TEXT_MEMO_BYTES {
        return segmented_text_cells(text);
    }
    if let Some(cells) = TEXT_CELLS_MEMO.with(|memo| memo.borrow().entries.get(text).copied()) {
        return Ok(cells);
    }
    let cells = segmented_text_cells(text)?;
    TEXT_CELLS_MEMO.with(|memo| {
        let mut memo = memo.borrow_mut();
        if memo.entries.len() >= TEXT_MEMO_ENTRIES || memo.bytes + text.len() > TEXT_MEMO_BYTES {
            memo.entries.clear();
            memo.bytes = 0;
        }
        memo.bytes += text.len();
        memo.entries.insert(text.into(), cells);
    });
    Ok(cells)
}

/// The columns of the widest line of a text as it is painted. The line breaks wrapping added can
/// make it longer than a text of the tree may be.
pub(crate) fn painted_columns(text: &str) -> usize {
    text_cells(text)
        .unwrap_or_else(|_| {
            counted_cells(&crate::segment_utf8(text.as_bytes(), default_unicode_profile()))
        })
        .0
}

pub(in super::super) fn segmented_text_cells(
    text: &str,
) -> Result<(usize, usize), LayoutMappingError> {
    let segmented =
        try_segment_utf8(text.as_bytes(), default_unicode_profile()).map_err(|error| {
            LayoutMappingError::limit(format!(
                "text measurement exceeds native Unicode limits: {error}"
            ))
        })?;
    Ok(counted_cells(&segmented))
}

fn counted_cells(segmented: &sytui_engine_text::UnicodeText) -> (usize, usize) {
    let mut width = 0_usize;
    let mut line_width = 0_usize;
    let mut height = 1_usize;
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            width = width.max(line_width);
            line_width = 0;
            height = height.saturating_add(1);
        } else {
            line_width = line_width.saturating_add(cluster.width);
        }
    }
    (width.max(line_width), height)
}

pub(super) fn measurement_token<'a>(
    properties: &'a BTreeMap<String, PropertyValue>,
    keys: &[&str],
) -> Option<&'a PropertyValue> {
    keys.iter().find_map(|key| properties.get(*key))
}

pub(super) fn text_of<'a>(
    value: &'a PropertyValue,
    key: &str,
) -> Result<&'a str, LayoutMappingError> {
    match value {
        PropertyValue::Text(text) => Ok(text.as_str()),
        _ => Err(LayoutMappingError::invalid(format!("style {key:?} expects text"))),
    }
}

pub(super) fn set_margin(node: &mut LayoutNode, side: usize, value: MarginSide) {
    let (cells, auto) = match value {
        MarginSide::Cells(cells) => (cells, false),
        MarginSide::Auto => (0, true),
    };
    let (margin, flags): (&mut LayoutMargin, &mut LayoutAutoMargin) =
        (&mut node.margin, &mut node.margin_auto);
    match side {
        0 => (margin.top, flags.top) = (cells, auto),
        1 => (margin.right, flags.right) = (cells, auto),
        2 => (margin.bottom, flags.bottom) = (cells, auto),
        _ => (margin.left, flags.left) = (cells, auto),
    }
}

/// The layout kind, and whether the box is inline and so only as wide as its content.
pub(super) fn parse_display(
    value: &PropertyValue,
) -> Result<(LayoutDisplay, bool), LayoutMappingError> {
    match text_of(value, "display")? {
        "flex" => Ok((LayoutDisplay::Flex, false)),
        "block" => Ok((LayoutDisplay::Block, false)),
        "grid" => Ok((LayoutDisplay::Grid, false)),
        "none" => Ok((LayoutDisplay::None, false)),
        "inline" => Ok((LayoutDisplay::Inline, false)),
        "inline-flex" => Ok((LayoutDisplay::Flex, true)),
        "inline-block" => Ok((LayoutDisplay::Block, true)),
        "inline-grid" => Ok((LayoutDisplay::Grid, true)),
        other => Err(LayoutMappingError::invalid(format!(
            "display must be block, inline, flex, grid, or none, not {other:?}"
        ))),
    }
}

pub(super) fn parse_box_sizing(value: &PropertyValue) -> Result<bool, LayoutMappingError> {
    match text_of(value, "box-sizing")? {
        "border-box" => Ok(false),
        "content-box" => Ok(true),
        other => Err(LayoutMappingError::invalid(format!(
            "box-sizing must be border-box or content-box, not {other:?}"
        ))),
    }
}

/// Fold one text-flow style into `policy`; false when `key` is not a flow property.
pub(super) fn apply_text_policy(
    policy: &mut LayoutTextPolicy,
    key: &str,
    value: &PropertyValue,
) -> Result<bool, LayoutMappingError> {
    match key {
        "white-space" => policy.white_space = parse_white_space(text_of(value, key)?)?,
        "text-wrap" => policy.wrap = parse_text_wrap(text_of(value, key)?)?,
        "overflow-wrap" => policy.overflow_wrap = parse_overflow_wrap(text_of(value, key)?)?,
        "word-break" => policy.word_break = parse_word_break(text_of(value, key)?)?,
        "text-transform" => policy.transform = parse_text_transform(text_of(value, key)?)?,
        "line-clamp" => {
            let PropertyValue::Integer(rows) = value else {
                return Err(LayoutMappingError::invalid("style \"line-clamp\" expects an integer"));
            };
            policy.line_clamp = u32::try_from(*rows).ok().filter(|rows| *rows > 0);
        }
        "truncate" => policy.truncate = matches!(value, PropertyValue::Bool(true)),
        _ => return Ok(false),
    }
    Ok(true)
}

/// The text-flow policy layout measured for a node; paint reads it through the same parser.
pub(crate) fn text_policy(
    styles: &BTreeMap<String, PropertyValue>,
) -> Result<LayoutTextPolicy, LayoutMappingError> {
    let mut policy = LayoutTextPolicy::default();
    for (key, value) in styles {
        apply_text_policy(&mut policy, key, value)?;
    }
    Ok(policy)
}

/// Whether the text of `node` wraps and clips by the flow policy it inherits though it authors
/// none: the text of an element. An input's text, unless it is styled `inline`, source-mapped text
/// and text a host measured keep their own sizing.
pub(crate) fn flows_by_default(node: &RetainedNode) -> bool {
    node.kind == NodeKind::Text
        && !crate::frame_pipeline::has_source_text(node)
        && !node.properties.contains_key("value")
        && (!node.properties.contains_key("inputFocused")
            || matches!(
                node.styles.get("display"),
                Some(PropertyValue::Text(display)) if display.as_str() == "inline"
            ))
        && measurement_token(&node.properties, &MEASURE_WIDTH).is_none()
        && measurement_token(&node.properties, &MEASURE_HEIGHT).is_none()
}

/// The flow policy cell paint draws `node` with, and whether the node's text flows by default.
pub(crate) fn paint_policy(
    node: &RetainedNode,
) -> Result<(LayoutTextPolicy, bool), LayoutMappingError> {
    if flows_by_default(node) {
        Ok((node.resolved_flow, true))
    } else {
        text_policy(&node.styles).map(|policy| (policy, false))
    }
}

/// The face a node's text is drawn in as proportional pixel text on the pixel route, whose
/// reserved width is its shaped advance and not one column per character.
///
/// `None` where cells draw it: `font-mono` text, text carrying a separate source text or map,
/// text whose colors only the terminal resolves exactly (see
/// [`approximates_colors`](crate::retained_render::approximates_colors)), and text of terminal
/// graphics such as bars and marks.
pub(crate) fn proportional_request(
    node: &RetainedNode,
    foreground_known: bool,
) -> Option<crate::FontRequest> {
    let style = crate::AnsiStyleTable::new().get(crate::node_compact::compact_style_for_node(node));
    if crate::retained_render::approximates_colors(&style, foreground_known) {
        return None;
    }
    let request = crate::retained_render::font_request(node, &style, foreground_known);
    (request.family != crate::FontFamily::Mono).then_some(request)
}

/// Display size of a node's text in whole cell multiples: layout reserves that
/// many rows and columns per text cell, and a raster surface draws it that tall.
pub(crate) fn display_size(node: &RetainedNode) -> u32 {
    size_rows(node.resolved_type.size)
}

/// Whole rows of a size of `(rows, CSS pixels)`: a row holds 16 CSS pixels.
fn size_rows(size: Option<(i64, Option<i64>)>) -> u32 {
    let rows = match size {
        Some((_, Some(px))) => (px.clamp(1, 512) + 15) / 16,
        Some((rows, None)) => rows.clamp(1, 9),
        None => 1,
    };
    u32::try_from(rows).unwrap_or(1)
}

/// Rows of a size a style map authors; the tree's nodes read their resolved size instead.
pub(super) fn authored_size(styles: &BTreeMap<String, PropertyValue>) -> u32 {
    let integer = |key: &str| match styles.get(key) {
        Some(PropertyValue::Integer(value)) => Some(*value),
        _ => None,
    };
    match (integer("fontSize"), integer("fontPx")) {
        (None, None) => 1,
        (rows, px) => size_rows(Some((rows.unwrap_or(1), px))),
    }
}

/// CSS pixels of base text (`text-base`, and text with no size), drawn at the cell's own size.
const BASE_FONT_PX: f32 = 16.0;
/// Height of the glyphs a node's text draws, in rows, on the pixel route: `px / 16`, as on the
/// web. The `display_size` rows layout reserved hold the line box.
pub(crate) fn glyph_scale(node: &RetainedNode) -> f32 {
    scale_of(node.resolved_type.size)
}

/// Widest a row is taken to be against its cell's width: a taller cell carries extra line height,
/// which text does not grow into.
const MAX_ROW_ASPECT: f32 = 2.2;

/// The glyph height, in cell heights, proportional text of `node` is shaped at in cells of `cell`
/// device pixels.
pub(crate) fn line_glyph(node: &RetainedNode, cell: crate::PixelDimensions) -> f32 {
    #[expect(clippy::cast_precision_loss, reason = "cell sizes are small")]
    let (width, height) = (cell.width() as f32, cell.height() as f32);
    let share =
        if width > 0.0 && height > 0.0 { (MAX_ROW_ASPECT * width / height).min(1.0) } else { 1.0 };
    glyph_scale(node) * share
}

fn scale_of(size: Option<(i64, Option<i64>)>) -> f32 {
    match size {
        Some((_, Some(px))) => {
            f32::from(u16::try_from(px.clamp(1, 512)).unwrap_or(1)) / BASE_FONT_PX
        }
        size => f32::from(u8::try_from(size_rows(size)).unwrap_or(1)),
    }
}

fn parse_white_space(value: &str) -> Result<LayoutWhiteSpace, LayoutMappingError> {
    Ok(match value {
        "normal" => LayoutWhiteSpace::Normal,
        "nowrap" => LayoutWhiteSpace::NoWrap,
        "pre" => LayoutWhiteSpace::Pre,
        // Cells cannot hang preserved spaces, so break-spaces shares pre-wrap.
        "pre-wrap" | "break-spaces" => LayoutWhiteSpace::PreWrap,
        "pre-line" => LayoutWhiteSpace::PreLine,
        _ => return Err(LayoutMappingError::invalid(format!("unsupported white-space {value:?}"))),
    })
}

fn parse_text_transform(value: &str) -> Result<LayoutTextTransform, LayoutMappingError> {
    Ok(match value {
        "none" => LayoutTextTransform::None,
        "uppercase" => LayoutTextTransform::Uppercase,
        "lowercase" => LayoutTextTransform::Lowercase,
        "capitalize" => LayoutTextTransform::Capitalize,
        _ => {
            return Err(LayoutMappingError::invalid(format!(
                "unsupported text-transform {value:?}"
            )));
        }
    })
}

fn parse_text_wrap(value: &str) -> Result<LayoutTextWrap, LayoutMappingError> {
    Ok(match value {
        "wrap" => LayoutTextWrap::Wrap,
        "nowrap" => LayoutTextWrap::NoWrap,
        "balance" => LayoutTextWrap::Balance,
        "pretty" => LayoutTextWrap::Pretty,
        _ => return Err(LayoutMappingError::invalid(format!("unsupported text-wrap {value:?}"))),
    })
}

fn parse_overflow_wrap(value: &str) -> Result<LayoutOverflowWrap, LayoutMappingError> {
    Ok(match value {
        "normal" => LayoutOverflowWrap::Normal,
        "break-word" => LayoutOverflowWrap::BreakWord,
        "anywhere" => LayoutOverflowWrap::Anywhere,
        _ => {
            return Err(LayoutMappingError::invalid(format!(
                "unsupported overflow-wrap {value:?}"
            )));
        }
    })
}

fn parse_word_break(value: &str) -> Result<LayoutWordBreak, LayoutMappingError> {
    Ok(match value {
        "normal" => LayoutWordBreak::Normal,
        "break-all" => LayoutWordBreak::BreakAll,
        "keep-all" => LayoutWordBreak::KeepAll,
        _ => return Err(LayoutMappingError::invalid(format!("unsupported word-break {value:?}"))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scale(size: i64, px: Option<i64>) -> f32 {
        scale_of(Some((size, px)))
    }

    #[test]
    fn a_size_is_drawn_at_its_css_pixels_over_a_16px_row() {
        for (px, rows) in [(12, 1), (14, 1), (18, 2), (24, 2), (30, 2), (48, 3), (72, 5)] {
            assert!(
                (scale(1, Some(px)) - f32::from(u8::try_from(px).unwrap()) / 16.0).abs() < 1e-6
            );
            assert_eq!(size_rows(Some((1, Some(px)))), rows, "{px}px");
        }
        assert!((scale(1, None) - 1.0).abs() < f32::EPSILON);
    }
}
