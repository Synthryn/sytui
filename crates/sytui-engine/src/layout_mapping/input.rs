use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use crate::layout::{
    LayoutAlign, LayoutAxis, LayoutNode, LayoutPositionInsets, LayoutSize, LayoutViewport,
};
use crate::node::{NodeKind, RetainedNode};
use crate::tree::EngineState;
use crate::unicode::{
    MAX_UNICODE_INPUT_BYTES, UnicodeClusterKind, default_unicode_profile, try_segment_utf8,
};
use crate::{StyleResolutionContext, StyleUnitAxis};

use super::geometry::{declared_content_size, node_containing_size, uniform_insets};
use super::model::{LayoutMapper, MappingContext, MeasuredIntrinsic};
use super::validation::{
    parse_align, parse_align_content, parse_align_self, parse_bool, parse_direction,
    parse_flex_direction, parse_flex_wrap, parse_justify, parse_overflow, parse_position,
    parse_text_align,
};
use super::{LayoutMappingError, SYNTHETIC_LAYOUT_ROOT_ID};

pub(super) const STYLE_DIRECTION: &str = "direction";
pub(super) const STYLE_POSITION: &str = "position";
pub(super) const STYLE_INSET: &str = "inset";
pub(super) const STYLE_INSET_INLINE: &str = "inset-inline";
pub(super) const STYLE_INSET_BLOCK: &str = "inset-block";
pub(super) const STYLE_TOP: &str = "top";
pub(super) const STYLE_RIGHT: &str = "right";
pub(super) const STYLE_BOTTOM: &str = "bottom";
pub(super) const STYLE_LEFT: &str = "left";
pub(super) const STYLE_FLEX_DIRECTION: &str = "flex-direction";
pub(super) const STYLE_FLEX_WRAP: &str = "flex-wrap";
pub(super) const STYLE_FLEX_GROW: &str = "flex-grow";
pub(super) const STYLE_FLEX_SHRINK: &str = "flex-shrink";
pub(super) const STYLE_FLEX_BASIS: &str = "flex-basis";
pub(super) const STYLE_GAP: &str = "gap";
pub(super) const STYLE_ROW_GAP: &str = "row-gap";
pub(super) const STYLE_COLUMN_GAP: &str = "column-gap";
pub(super) const STYLE_HEIGHT: &str = "height";
pub(super) const STYLE_MIN_HEIGHT: &str = "minHeight";
pub(super) const STYLE_MAX_HEIGHT: &str = "maxHeight";
pub(super) const STYLE_MIN_WIDTH: &str = "minWidth";
pub(super) const STYLE_MAX_WIDTH: &str = "maxWidth";
pub(super) const STYLE_OVERFLOW: &str = "overflow";
pub(super) const STYLE_OVERFLOW_X: &str = "overflow-x";
pub(super) const STYLE_OVERFLOW_Y: &str = "overflow-y";
pub(super) const STYLE_SCROLLBAR_WIDTH: &str = "scrollbarWidth";
pub(super) const STYLE_PADDING: &str = "padding";
pub(super) const STYLE_PADDING_TOP: &str = "padding-top";
pub(super) const STYLE_PADDING_RIGHT: &str = "padding-right";
pub(super) const STYLE_PADDING_BOTTOM: &str = "padding-bottom";
pub(super) const STYLE_PADDING_LEFT: &str = "padding-left";
pub(super) const STYLE_PADDING_INLINE: &str = "padding-inline";
pub(super) const STYLE_PADDING_BLOCK: &str = "padding-block";
pub(super) const STYLE_BORDER_WIDTH: &str = "borderWidth";
pub(super) const STYLE_BORDER_TOP_WIDTH: &str = "borderTopWidth";
pub(super) const STYLE_BORDER_RIGHT_WIDTH: &str = "borderRightWidth";
pub(super) const STYLE_BORDER_BOTTOM_WIDTH: &str = "borderBottomWidth";
pub(super) const STYLE_BORDER_LEFT_WIDTH: &str = "borderLeftWidth";
pub(super) const STYLE_BORDER_WIDTH_CLASS: &str = "border-width";
pub(super) const STYLE_BORDER_TOP_WIDTH_CLASS: &str = "border-top-width";
pub(super) const STYLE_BORDER_RIGHT_WIDTH_CLASS: &str = "border-right-width";
pub(super) const STYLE_BORDER_BOTTOM_WIDTH_CLASS: &str = "border-bottom-width";
pub(super) const STYLE_BORDER_LEFT_WIDTH_CLASS: &str = "border-left-width";
pub(super) const STYLE_WIDTH: &str = "width";
pub(super) const STYLE_MARGIN: &str = "margin";
pub(super) const STYLE_JUSTIFY: &str = "justify";
pub(super) const STYLE_JUSTIFY_CONTENT: &str = "justify-content";
pub(super) const STYLE_ALIGN: &str = "align";
pub(super) const STYLE_ALIGN_ITEMS: &str = "align-items";
pub(super) const STYLE_ALIGN_CONTENT: &str = "align-content";
pub(super) const STYLE_ALIGN_SELF: &str = "align-self";
pub(super) const STYLE_REVERSE: &str = "reverse";

const PROPERTY_OFFSET_COLUMN: &str = "offsetColumn";
pub(crate) const PROPERTY_OFFSET_ROW: &str = "offsetRow";
const PROPERTY_OVERLAY: &str = "overlay";
const PROPERTY_SCROLLBAR_WIDTH: &str = "scrollbarWidth";
const PROPERTY_FOLLOW_END: &str = "followEnd";

const MEASURE_WIDTH: [&str; 2] = ["measureWidth", "intrinsicWidth"];
const MEASURE_HEIGHT: [&str; 2] = ["measureHeight", "intrinsicHeight"];

impl LayoutMapper {
    /// Map all visible retained roots into one synthetic layout root.
    pub(crate) fn map_state(
        self,
        state: &EngineState,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        viewport: LayoutViewport,
    ) -> Result<LayoutNode, LayoutMappingError> {
        self.map_state_with_count(state, measurements, viewport).map(|(root, _)| root)
    }

    pub(crate) fn map_state_with_count(
        self,
        state: &EngineState,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        viewport: LayoutViewport,
    ) -> Result<(LayoutNode, usize), LayoutMappingError> {
        self.limits.validate().map_err(|error| {
            LayoutMappingError::invalid(format!("invalid layout limits: {error}"))
        })?;
        let synthetic_id = NodeId::new(SYNTHETIC_LAYOUT_ROOT_ID).map_err(|_| {
            LayoutMappingError::invalid("synthetic layout root identity is invalid")
        })?;
        if state.nodes.contains_key(&synthetic_id) {
            return Err(LayoutMappingError::invalid(
                "retained node identity collides with synthetic layout root",
            ));
        }
        let mut root = LayoutNode::new(SYNTHETIC_LAYOUT_ROOT_ID);
        root.direction = LayoutAxis::Row;
        let mut node_count = 0;
        for id in &state.roots {
            root.children.push(self.map_node(
                state,
                *id,
                measurements,
                MappingContext {
                    depth: 0,
                    parent_axis: root.direction,
                    containing: Some(LayoutSize { width: viewport.columns, height: viewport.rows }),
                    container: None,
                    viewport,
                },
                &mut node_count,
            )?);
        }
        let mapped_nodes = node_count
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("layout node count overflows"))?;
        Ok((root, mapped_nodes))
    }

    fn map_node(
        self,
        state: &EngineState,
        id: NodeId,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        context: MappingContext,
        node_count: &mut usize,
    ) -> Result<LayoutNode, LayoutMappingError> {
        if context.depth >= self.limits.max_depth {
            return Err(LayoutMappingError::limit(format!(
                "layout depth {} exceeds maximum {}",
                context.depth + 1,
                self.limits.max_depth
            )));
        }
        *node_count = (*node_count)
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("layout node count overflows"))?;
        let layout_node_count = (*node_count)
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("layout node count overflows"))?;
        if layout_node_count > self.limits.max_nodes {
            return Err(LayoutMappingError::limit(format!(
                "layout node count including synthetic root {} exceeds maximum {}",
                layout_node_count, self.limits.max_nodes
            )));
        }
        let retained = state.nodes.get(&id).ok_or_else(|| {
            LayoutMappingError::missing(format!("retained node {} is missing", id.get()))
        })?;
        if id.get() == SYNTHETIC_LAYOUT_ROOT_ID {
            return Err(LayoutMappingError::invalid(
                "retained node identity collides with synthetic layout root",
            ));
        }
        let mut node = LayoutNode::new(id.get());
        node.generation = retained.handle.generation().get();
        node.content_revision =
            retained.dirty.layout_revision().max(retained.dirty.text_revision());
        let measured = self.measured_intrinsic(id, measurements, retained)?;
        node.intrinsic = measured.map(|measurement| measurement.size);
        let is_overlay = retained
            .properties
            .get(PROPERTY_OVERLAY)
            .map(|value| parse_bool(value, PROPERTY_OVERLAY))
            .transpose()?
            .unwrap_or(false);
        let containing = if is_overlay {
            Some(LayoutSize { width: context.viewport.columns, height: context.viewport.rows })
        } else {
            context.containing
        };
        let mut style_context =
            StyleResolutionContext::with_sizes(containing.unwrap_or_default(), context.viewport);
        if let Some(intrinsic) = node.intrinsic {
            style_context = style_context.with_intrinsic(intrinsic);
        }
        if let Some(container) = context.container {
            style_context = style_context.with_container(container);
        }
        self.map_styles_for_parent_with_context(
            &retained.styles,
            &mut node,
            context.parent_axis,
            &style_context,
            containing.is_some(),
        )?;
        node.cell_fallback = crate::rich_media::is_cell_fallback(&retained.properties);
        if is_overlay {
            node.align = LayoutAlign::Start;
            node.overlay = true;
        }
        node.scroll.columns = self.property_dimension(
            &retained.properties,
            PROPERTY_OFFSET_COLUMN,
            node.scroll.columns,
        )?;
        node.scroll.rows =
            self.property_dimension(&retained.properties, PROPERTY_OFFSET_ROW, node.scroll.rows)?;
        node.follow_end = retained
            .properties
            .get(PROPERTY_FOLLOW_END)
            .map(|value| parse_bool(value, PROPERTY_FOLLOW_END))
            .transpose()?
            .unwrap_or(false);
        node.scrollbar_width = self.property_dimension(
            &retained.properties,
            PROPERTY_SCROLLBAR_WIDTH,
            node.scrollbar_width,
        )?;
        Self::map_baseline(retained, &mut node, measured)?;
        let child_containing = node_containing_size(&node, containing)?;
        let child_container = declared_content_size(&node, containing)?.or(context.container);
        for child in &retained.children {
            node.children.push(self.map_node(
                state,
                *child,
                measurements,
                MappingContext {
                    depth: context.depth + 1,
                    parent_axis: node.direction,
                    containing: child_containing,
                    container: child_container,
                    viewport: context.viewport,
                },
                node_count,
            )?);
        }
        Ok(node)
    }

    #[cfg(test)]
    pub(super) fn map_styles_for_parent(
        self,
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        parent_axis: LayoutAxis,
    ) -> Result<(), LayoutMappingError> {
        self.map_styles_for_parent_with_context(
            styles,
            node,
            parent_axis,
            &StyleResolutionContext::default(),
            true,
        )
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The retained style vocabulary stays in one deterministic lowering match."
    )]
    fn map_styles_for_parent_with_context(
        self,
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        parent_axis: LayoutAxis,
        context: &StyleResolutionContext,
        containing_available: bool,
    ) -> Result<(), LayoutMappingError> {
        let mut inset = None;
        let mut inset_inline = None;
        let mut inset_block = None;
        let mut top = None;
        let mut right = None;
        let mut bottom = None;
        let mut left = None;
        let mut border = None;
        let mut border_top = None;
        let mut border_right = None;
        let mut border_bottom = None;
        let mut border_left = None;
        let mut overflow = None;
        let mut overflow_x = None;
        let mut overflow_y = None;
        let mut gap = None;
        let mut row_gap = None;
        let mut column_gap = None;
        for (key, value) in styles {
            match key.as_str() {
                STYLE_POSITION => node.position = parse_position(value)?,
                STYLE_INSET => inset = Some(self.inset(value, key)?),
                STYLE_INSET_INLINE | "insetInline" => {
                    inset_inline = Some(self.inset(value, key)?);
                }
                STYLE_INSET_BLOCK | "insetBlock" => {
                    inset_block = Some(self.inset(value, key)?);
                }
                STYLE_TOP => top = Some(self.inset(value, key)?),
                STYLE_RIGHT => right = Some(self.inset(value, key)?),
                STYLE_BOTTOM => bottom = Some(self.inset(value, key)?),
                STYLE_LEFT => left = Some(self.inset(value, key)?),
                STYLE_DIRECTION => node.direction = parse_direction(value)?,
                STYLE_FLEX_DIRECTION | "flexDirection" => {
                    let (direction, reverse) = parse_flex_direction(value)?;
                    node.direction = direction;
                    node.reverse = reverse;
                }
                STYLE_FLEX_WRAP | "flexWrap" => {
                    let (wrap, reverse) = parse_flex_wrap(value)?;
                    node.wrap = wrap;
                    node.flex_wrap = wrap;
                    node.wrap_reverse = reverse;
                }
                STYLE_FLEX_GROW | "flexGrow" => node.flex_grow = Self::flex_weight(value, key)?,
                STYLE_FLEX_SHRINK | "flexShrink" => {
                    node.flex_shrink = Self::flex_weight(value, key)?;
                }
                STYLE_FLEX_BASIS | "flexBasis" => {
                    node.flex_basis = self.flex_basis(
                        value,
                        key,
                        context,
                        containing_available,
                        if parent_axis == LayoutAxis::Row {
                            StyleUnitAxis::Width
                        } else {
                            StyleUnitAxis::Height
                        },
                    )?;
                }
                STYLE_GAP => gap = Some(self.dimension(value, key)?),
                STYLE_ROW_GAP | "rowGap" => row_gap = Some(self.dimension(value, key)?),
                STYLE_COLUMN_GAP | "columnGap" => {
                    column_gap = Some(self.dimension(value, key)?);
                }
                STYLE_HEIGHT => {
                    node.height = self.length(
                        value,
                        key,
                        parent_axis == LayoutAxis::Column,
                        context,
                        containing_available,
                        StyleUnitAxis::Height,
                    )?;
                }
                STYLE_MIN_HEIGHT | "min-height" => {
                    node.min_height = Some(self.dimension(value, key)?);
                }
                STYLE_MAX_HEIGHT | "max-height" => {
                    node.max_height = Some(self.dimension(value, key)?);
                }
                STYLE_MIN_WIDTH | "min-width" => {
                    node.min_width = Some(self.dimension(value, key)?);
                }
                STYLE_MAX_WIDTH | "max-width" => {
                    node.max_width = Some(self.dimension(value, key)?);
                }
                STYLE_OVERFLOW => overflow = Some(parse_overflow(value)?),
                STYLE_OVERFLOW_X | "overflowX" => overflow_x = Some(parse_overflow(value)?),
                STYLE_OVERFLOW_Y | "overflowY" => overflow_y = Some(parse_overflow(value)?),
                STYLE_SCROLLBAR_WIDTH | "scrollbar-width" => {
                    node.scrollbar_width = self.dimension(value, key)?;
                }
                STYLE_PADDING => node.padding = uniform_insets(self.dimension(value, key)?),
                STYLE_PADDING_TOP | "paddingTop" => {
                    node.padding.top = self.dimension(value, key)?;
                }
                STYLE_PADDING_RIGHT | "paddingRight" => {
                    node.padding.right = self.dimension(value, key)?;
                }
                STYLE_PADDING_BOTTOM | "paddingBottom" => {
                    node.padding.bottom = self.dimension(value, key)?;
                }
                STYLE_PADDING_LEFT | "paddingLeft" => {
                    node.padding.left = self.dimension(value, key)?;
                }
                STYLE_PADDING_INLINE | "paddingInline" => {
                    let value = self.dimension(value, key)?;
                    node.padding.left = value;
                    node.padding.right = value;
                }
                STYLE_PADDING_BLOCK | "paddingBlock" => {
                    let value = self.dimension(value, key)?;
                    node.padding.top = value;
                    node.padding.bottom = value;
                }
                STYLE_BORDER_WIDTH | STYLE_BORDER_WIDTH_CLASS => {
                    border = Some(self.dimension(value, key)?);
                }
                STYLE_BORDER_TOP_WIDTH | STYLE_BORDER_TOP_WIDTH_CLASS => {
                    border_top = Some(self.dimension(value, key)?);
                }
                STYLE_BORDER_RIGHT_WIDTH | STYLE_BORDER_RIGHT_WIDTH_CLASS => {
                    border_right = Some(self.dimension(value, key)?);
                }
                STYLE_BORDER_BOTTOM_WIDTH | STYLE_BORDER_BOTTOM_WIDTH_CLASS => {
                    border_bottom = Some(self.dimension(value, key)?);
                }
                STYLE_BORDER_LEFT_WIDTH | STYLE_BORDER_LEFT_WIDTH_CLASS => {
                    border_left = Some(self.dimension(value, key)?);
                }
                STYLE_WIDTH => {
                    node.width = self.length(
                        value,
                        key,
                        parent_axis == LayoutAxis::Row,
                        context,
                        containing_available,
                        StyleUnitAxis::Width,
                    )?;
                }
                STYLE_MARGIN => node.margin = uniform_insets(self.dimension(value, key)?),
                STYLE_JUSTIFY | STYLE_JUSTIFY_CONTENT | "justifyContent" => {
                    node.justify = parse_justify(value)?;
                }
                STYLE_ALIGN | STYLE_ALIGN_ITEMS | "alignItems" => {
                    node.align = parse_align(value)?;
                }
                STYLE_ALIGN_CONTENT | "alignContent" => {
                    node.align_content = parse_align_content(value)?;
                }
                STYLE_ALIGN_SELF | "alignSelf" => node.align_self = parse_align_self(value)?,
                "textAlign" | "text-align" => {
                    parse_text_align(value)?;
                }
                STYLE_REVERSE => node.reverse = parse_bool(value, key)?,
                "background"
                | "border"
                | "borderWidthsExplicit"
                | "emphasis"
                | "foreground"
                | "truncate"
                | "disabled"
                | "focusable"
                | "glyphProfile"
                | "pointerEvents"
                // Rich paint keys are consumed by the retained graphics
                // lowerer after layout; they do not affect cell geometry.
                | "gradient"
                | "gradientDirection"
                | "gradientShape"
                | "shadowInset"
                | "opacity"
                | "radius"
                | "radiusTopLeft"
                | "radiusTopRight"
                | "radiusBottomRight"
                | "radiusBottomLeft"
                | "shadow"
                // Authored typography: cells render at 1x in the reserved
                // box, so it does not change cell geometry.
                | "fontWeight"
                | "fontFamily"
                | "fontSize"
                | "textPolicy" => {}
                _ => {
                    return Err(LayoutMappingError::invalid(format!(
                        "unknown retained layout style key {key:?}"
                    )));
                }
            }
        }
        if let Some(value) = inset {
            node.inset =
                LayoutPositionInsets { top: value, right: value, bottom: value, left: value };
        }
        if let Some(value) = inset_inline {
            node.inset.left = value;
            node.inset.right = value;
        }
        if let Some(value) = inset_block {
            node.inset.top = value;
            node.inset.bottom = value;
        }
        if let Some(value) = top {
            node.inset.top = value;
        }
        if let Some(value) = right {
            node.inset.right = value;
        }
        if let Some(value) = bottom {
            node.inset.bottom = value;
        }
        if let Some(value) = left {
            node.inset.left = value;
        }
        if let Some(value) = border {
            node.border = uniform_insets(value);
        }
        if let Some(value) = border_top {
            node.border.top = value;
        }
        if let Some(value) = border_right {
            node.border.right = value;
        }
        if let Some(value) = border_bottom {
            node.border.bottom = value;
        }
        if let Some(value) = border_left {
            node.border.left = value;
        }
        if row_gap.is_some() || column_gap.is_some() {
            let shorthand = gap.unwrap_or(node.gap);
            node.gap = 0;
            node.row_gap = row_gap.unwrap_or(shorthand);
            node.column_gap = column_gap.unwrap_or(shorthand);
        } else if let Some(gap) = gap {
            node.gap = gap;
        }
        if let Some(value) = overflow {
            node.overflow = value;
        }
        node.overflow_x = overflow_x;
        node.overflow_y = overflow_y;
        if let (Some(minimum), Some(maximum)) = (node.min_width, node.max_width) {
            if minimum > maximum {
                return Err(LayoutMappingError::invalid(
                    "minimum width cannot exceed maximum width",
                ));
            }
        }
        if let (Some(minimum), Some(maximum)) = (node.min_height, node.max_height) {
            if minimum > maximum {
                return Err(LayoutMappingError::invalid(
                    "minimum height cannot exceed maximum height",
                ));
            }
        }
        Ok(())
    }

    fn measured_intrinsic(
        &self,
        id: NodeId,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        retained: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        let measured = match measurements.get(&id).copied() {
            Some(size) => Some(MeasuredIntrinsic { size, baseline: None }),
            None => self.measurement(retained)?,
        };
        if let Some(measured) = measured {
            self.validate_size(measured.size, "intrinsic measurement")?;
        }
        Ok(measured)
    }

    fn map_baseline(
        retained: &RetainedNode,
        node: &mut LayoutNode,
        measured: Option<MeasuredIntrinsic>,
    ) -> Result<(), LayoutMappingError> {
        let content_top = node
            .border
            .top
            .checked_add(node.padding.top)
            .ok_or_else(|| LayoutMappingError::limit("baseline metric overflows"))?;
        node.baseline = retained
            .children
            .is_empty()
            .then(|| measured.and_then(|measurement| measurement.baseline))
            .flatten()
            .map(|baseline| {
                baseline
                    .checked_add(content_top)
                    .ok_or_else(|| LayoutMappingError::limit("baseline metric overflows"))
            })
            .transpose()?;
        Ok(())
    }

    fn measurement(
        &self,
        node: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        // The reconciler represents a text-element root as an empty retained
        // root with its string in a child text node. Let that child contribute
        // the root's intrinsic size instead of treating the empty root as a
        // zero-sized intrinsic leaf.
        if node.kind == NodeKind::Root
            && !node.children.is_empty()
            && node.text.as_deref().is_none_or(str::is_empty)
        {
            return Ok(None);
        }
        let width = measurement_token(&node.properties, &MEASURE_WIDTH)
            .map(|value| self.dimension(value, "measurement width"))
            .transpose()?;
        let height = measurement_token(&node.properties, &MEASURE_HEIGHT)
            .map(|value| self.dimension(value, "measurement height"))
            .transpose()?;
        match (width, height) {
            (None, None) => Self::text_measurement(node),
            (Some(width), Some(height)) => {
                Ok(Some(MeasuredIntrinsic { size: LayoutSize { width, height }, baseline: None }))
            }
            _ => Err(LayoutMappingError::invalid(
                "measurement width and height tokens must be supplied together",
            )),
        }
    }

    fn text_measurement(
        node: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        let text = match node.kind {
            NodeKind::Root | NodeKind::Text => node.text.as_deref(),
            NodeKind::View => node.properties.get("text").and_then(|value| match value {
                PropertyValue::Text(value) => Some(value.as_str()),
                _ => None,
            }),
        };
        let Some(text) = text else { return Ok(None) };
        if text.is_empty() {
            // Input leaves still need one terminal row for their caret and padding.
            let is_input = node.kind == NodeKind::Text
                && matches!(node.properties.get("value"), Some(PropertyValue::Text(_)));
            return Ok(Some(MeasuredIntrinsic {
                size: LayoutSize { width: 0, height: u32::from(is_input) },
                baseline: is_input.then_some(1),
            }));
        }
        let (width, height) = text_cells(text)?;
        let width = u32::try_from(width).map_err(|_| {
            LayoutMappingError::limit("text measurement width exceeds native bounds")
        })?;
        let height = u32::try_from(height).map_err(|_| {
            LayoutMappingError::limit("text measurement height exceeds native bounds")
        })?;
        Ok(Some(MeasuredIntrinsic {
            size: LayoutSize { width, height },
            // Terminal text is measured in one-cell rows. The baseline is
            // therefore the first row for both single-line and multiline
            // text; opaque/non-text measurements intentionally omit it.
            baseline: Some(1),
        }))
    }
}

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
pub(super) fn text_cells(text: &str) -> Result<(usize, usize), LayoutMappingError> {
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

pub(super) fn segmented_text_cells(text: &str) -> Result<(usize, usize), LayoutMappingError> {
    let segmented =
        try_segment_utf8(text.as_bytes(), default_unicode_profile()).map_err(|error| {
            LayoutMappingError::limit(format!(
                "text measurement exceeds native Unicode limits: {error}"
            ))
        })?;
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
    Ok((width.max(line_width), height))
}

fn measurement_token<'a>(
    properties: &'a BTreeMap<String, PropertyValue>,
    keys: &[&str],
) -> Option<&'a PropertyValue> {
    keys.iter().find_map(|key| properties.get(*key))
}
