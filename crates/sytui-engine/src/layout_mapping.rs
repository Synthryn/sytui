//! Lower retained protocol values into the engine-owned layout model.

use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use crate::layout::{
    LayoutAlign, LayoutAxis, LayoutError, LayoutErrorKind, LayoutInset, LayoutInsets,
    LayoutJustify, LayoutLength, LayoutLimits, LayoutNode, LayoutOverflow, LayoutPosition,
    LayoutPositionInsets, LayoutSize, LayoutViewport, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use crate::node::{NodeKind, RetainedNode};
use crate::tree::EngineState;
use crate::unicode::{UnicodeClusterKind, default_unicode_profile, try_segment_utf8};
use crate::{
    ResolvedStyleLength, StyleLength, StyleResolutionContext, StyleUnitAxis, StyleUnitErrorKind,
};

/// The reserved identity used when several retained roots share one viewport.
pub(crate) const SYNTHETIC_LAYOUT_ROOT_ID: u64 = u64::MAX;

const STYLE_DIRECTION: &str = "direction";
const STYLE_POSITION: &str = "position";
const STYLE_INSET: &str = "inset";
const STYLE_INSET_INLINE: &str = "inset-inline";
const STYLE_INSET_BLOCK: &str = "inset-block";
const STYLE_TOP: &str = "top";
const STYLE_RIGHT: &str = "right";
const STYLE_BOTTOM: &str = "bottom";
const STYLE_LEFT: &str = "left";
const STYLE_FLEX_DIRECTION: &str = "flex-direction";
const STYLE_FLEX_WRAP: &str = "flex-wrap";
const STYLE_FLEX_GROW: &str = "flex-grow";
const STYLE_FLEX_SHRINK: &str = "flex-shrink";
const STYLE_FLEX_BASIS: &str = "flex-basis";
const STYLE_GAP: &str = "gap";
const STYLE_ROW_GAP: &str = "row-gap";
const STYLE_COLUMN_GAP: &str = "column-gap";
const STYLE_HEIGHT: &str = "height";
const STYLE_MIN_HEIGHT: &str = "minHeight";
const STYLE_MAX_HEIGHT: &str = "maxHeight";
const STYLE_MIN_WIDTH: &str = "minWidth";
const STYLE_MAX_WIDTH: &str = "maxWidth";
const STYLE_OVERFLOW: &str = "overflow";
const STYLE_OVERFLOW_X: &str = "overflow-x";
const STYLE_OVERFLOW_Y: &str = "overflow-y";
const STYLE_SCROLLBAR_WIDTH: &str = "scrollbarWidth";
const STYLE_PADDING: &str = "padding";
const STYLE_PADDING_TOP: &str = "padding-top";
const STYLE_PADDING_RIGHT: &str = "padding-right";
const STYLE_PADDING_BOTTOM: &str = "padding-bottom";
const STYLE_PADDING_LEFT: &str = "padding-left";
const STYLE_PADDING_INLINE: &str = "padding-inline";
const STYLE_PADDING_BLOCK: &str = "padding-block";
const STYLE_BORDER_WIDTH: &str = "borderWidth";
const STYLE_BORDER_TOP_WIDTH: &str = "borderTopWidth";
const STYLE_BORDER_RIGHT_WIDTH: &str = "borderRightWidth";
const STYLE_BORDER_BOTTOM_WIDTH: &str = "borderBottomWidth";
const STYLE_BORDER_LEFT_WIDTH: &str = "borderLeftWidth";
const STYLE_BORDER_WIDTH_CLASS: &str = "border-width";
const STYLE_BORDER_TOP_WIDTH_CLASS: &str = "border-top-width";
const STYLE_BORDER_RIGHT_WIDTH_CLASS: &str = "border-right-width";
const STYLE_BORDER_BOTTOM_WIDTH_CLASS: &str = "border-bottom-width";
const STYLE_BORDER_LEFT_WIDTH_CLASS: &str = "border-left-width";
const STYLE_WIDTH: &str = "width";
const STYLE_MARGIN: &str = "margin";
const STYLE_JUSTIFY: &str = "justify";
const STYLE_JUSTIFY_CONTENT: &str = "justify-content";
const STYLE_ALIGN: &str = "align";
const STYLE_ALIGN_ITEMS: &str = "align-items";
const STYLE_ALIGN_CONTENT: &str = "align-content";
const STYLE_ALIGN_SELF: &str = "align-self";
const STYLE_REVERSE: &str = "reverse";

const PROPERTY_OFFSET_COLUMN: &str = "offsetColumn";
const PROPERTY_OFFSET_ROW: &str = "offsetRow";
const PROPERTY_OVERLAY: &str = "overlay";
const PROPERTY_SCROLLBAR_WIDTH: &str = "scrollbarWidth";

const MEASURE_WIDTH: [&str; 2] = ["measureWidth", "intrinsicWidth"];
const MEASURE_HEIGHT: [&str; 2] = ["measureHeight", "intrinsicHeight"];

/// Classification for retained style mapping failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LayoutMappingErrorKind {
    /// A style key or value is not part of the closed layout contract.
    InvalidInput,
    /// A mapped value exceeds the adapter's injected bounds.
    LimitExceeded,
    /// A retained node required by the root tree is absent.
    MissingNode,
}

/// Error returned while lowering retained values into layout input.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LayoutMappingError {
    kind: LayoutMappingErrorKind,
    message: String,
}

impl LayoutMappingError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::LimitExceeded, message: message.into() }
    }

    fn missing(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::MissingNode, message: message.into() }
    }
}

impl std::fmt::Display for LayoutMappingError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for LayoutMappingError {}

impl From<LayoutMappingError> for LayoutError {
    fn from(error: LayoutMappingError) -> Self {
        let kind = match error.kind {
            LayoutMappingErrorKind::InvalidInput | LayoutMappingErrorKind::MissingNode => {
                LayoutErrorKind::InvalidInput
            }
            LayoutMappingErrorKind::LimitExceeded => LayoutErrorKind::LimitExceeded,
        };
        Self::mapped(kind, error.message)
    }
}

/// Bounded retained-style lowering with the same limits as the layout adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct LayoutMapper {
    limits: LayoutLimits,
}

#[derive(Clone, Copy)]
struct MeasuredIntrinsic {
    size: LayoutSize,
    baseline: Option<u32>,
}

#[derive(Clone, Copy, Debug)]
struct MappingContext {
    depth: usize,
    parent_axis: LayoutAxis,
    containing: Option<LayoutSize>,
    container: Option<LayoutSize>,
    viewport: LayoutViewport,
}

impl LayoutMapper {
    pub(crate) const fn new(limits: LayoutLimits) -> Self {
        Self { limits }
    }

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
        let mut style_context = StyleResolutionContext::with_sizes(
            context.containing.unwrap_or_default(),
            context.viewport,
        );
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
            context.containing.is_some(),
        )?;
        if retained
            .properties
            .get(PROPERTY_OVERLAY)
            .map(|value| parse_bool(value, PROPERTY_OVERLAY))
            .transpose()?
            .unwrap_or(false)
        {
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
        node.scrollbar_width = self.property_dimension(
            &retained.properties,
            PROPERTY_SCROLLBAR_WIDTH,
            node.scrollbar_width,
        )?;
        Self::map_baseline(retained, &mut node, measured)?;
        let child_containing = node_containing_size(&node, context.containing)?;
        let child_container =
            declared_content_size(&node, context.containing)?.or(context.container);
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
    fn map_styles_for_parent(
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
                | "opacity"
                | "radius"
                | "shadow"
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

    fn length(
        &self,
        value: &PropertyValue,
        key: &str,
        main_axis: bool,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) => Ok(LayoutLength::fixed(self.integer(*value, key)?)),
            PropertyValue::Text(value) => {
                let value = value.as_str();
                if value == "auto" {
                    return Ok(LayoutLength::auto());
                }
                if value.starts_with("minmax(") {
                    return self.contextual_length(value, key, context, containing_available, axis);
                }
                let (kind, encoded) = value.split_once(':').ok_or_else(|| {
                    LayoutMappingError::invalid(format!(
                        "style {key:?} expects an integer or auto/percent/fraction token"
                    ))
                })?;
                if matches!(
                    kind,
                    "pixels"
                        | "viewport-width"
                        | "viewport-height"
                        | "container-width"
                        | "container-height"
                ) {
                    return self.contextual_length(value, key, context, containing_available, axis);
                }
                let number = Self::token_integer(encoded, key)?;
                match kind {
                    "cells" => Ok(LayoutLength::fixed(self.bound_dimension(number, key)?)),
                    "percent" if number <= 100_000 => Ok(LayoutLength::percent(number)),
                    "percent" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} percentage exceeds 100000 basis points"
                    ))),
                    "fraction" if (1..=1_000_000).contains(&number) && main_axis => {
                        Ok(LayoutLength::flex(number, 1))
                    }
                    "fraction" if (1..=1_000_000).contains(&number) => {
                        Ok(LayoutLength::percent(PERCENT_BASIS_POINTS_PER_HUNDRED))
                    }
                    "fraction" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} fraction weight is outside 1..=1000000"
                    ))),
                    _ => Err(LayoutMappingError::invalid(format!(
                        "style {key:?} has unknown length token {kind:?}"
                    ))),
                }
            }
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects an integer or text length"
            ))),
        }
    }

    fn dimension(&self, value: &PropertyValue, key: &str) -> Result<u32, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) => self.integer(*value, key),
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative integer"
            ))),
        }
    }

    fn inset(&self, value: &PropertyValue, key: &str) -> Result<LayoutInset, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) => Ok(LayoutInset::Fixed(self.integer(*value, key)?)),
            PropertyValue::Text(value) => {
                let value = value.as_str();
                if value == "auto" {
                    return Ok(LayoutInset::Auto);
                }
                if value == "unset" {
                    return Ok(LayoutInset::Unset);
                }
                let (kind, encoded) = value.split_once(':').ok_or_else(|| {
                    LayoutMappingError::invalid(format!(
                        "style {key:?} expects an integer or auto/unset/cells/percent token"
                    ))
                })?;
                let number = Self::token_integer(encoded, key)?;
                match kind {
                    "cells" => Ok(LayoutInset::Fixed(self.bound_dimension(number, key)?)),
                    "percent" if number <= 100_000 => Ok(LayoutInset::Percent(number)),
                    "percent" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} percentage exceeds 100000 basis points"
                    ))),
                    _ => Err(LayoutMappingError::invalid(format!(
                        "style {key:?} has unknown inset token {kind:?}"
                    ))),
                }
            }
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative integer or text inset"
            ))),
        }
    }

    fn flex_weight(value: &PropertyValue, key: &str) -> Result<u32, LayoutMappingError> {
        let PropertyValue::Integer(value) = value else {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative integer"
            )));
        };
        let value = u32::try_from(*value).map_err(|_| {
            LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative 32-bit integer"
            ))
        })?;
        if value > 1_000_000 {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} weight {value} exceeds maximum 1000000"
            )));
        }
        Ok(value)
    }

    fn flex_basis(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        let length = self.length(value, key, true, context, containing_available, axis)?;
        if matches!(length, LayoutLength::Flex { .. }) {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} cannot use a fraction token"
            )));
        }
        Ok(length)
    }

    fn contextual_length(
        &self,
        value: &str,
        key: &str,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        let length = parse_retained_style_length(value, key)?;
        if !containing_available && style_length_requires_containing(&length) {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} containing content-box context is unavailable"
            )));
        }
        let resolved = length
            .resolve_cells(context, axis)
            .map_err(|error| style_unit_error(error.kind(), error.message(), key))?;
        match resolved {
            ResolvedStyleLength::Cells(value) => {
                Ok(LayoutLength::fixed(self.bound_dimension(value, key)?))
            }
            ResolvedStyleLength::Pixels(_) => Err(LayoutMappingError::invalid(format!(
                "style {key:?} resolved to native pixels at a cell layout boundary"
            ))),
            ResolvedStyleLength::Unresolved(reason) => Err(LayoutMappingError::invalid(format!(
                "style {key:?} length cannot be resolved: {reason:?}"
            ))),
        }
    }

    fn property_dimension(
        &self,
        properties: &BTreeMap<String, PropertyValue>,
        key: &str,
        fallback: u32,
    ) -> Result<u32, LayoutMappingError> {
        properties.get(key).map_or(Ok(fallback), |value| self.dimension(value, key))
    }

    fn integer(&self, value: i64, key: &str) -> Result<u32, LayoutMappingError> {
        let value = u32::try_from(value).map_err(|_| {
            LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative 32-bit integer"
            ))
        })?;
        if value > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} value {} exceeds maximum dimension {}",
                value, self.limits.max_dimension
            )));
        }
        Ok(value)
    }

    fn token_integer(value: &str, key: &str) -> Result<u32, LayoutMappingError> {
        let value = value.parse::<u32>().map_err(|_| {
            LayoutMappingError::invalid(format!("style {key:?} token must contain an integer"))
        })?;
        Ok(value)
    }

    fn bound_dimension(&self, value: u32, key: &str) -> Result<u32, LayoutMappingError> {
        if value > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} value {} exceeds maximum dimension {}",
                value, self.limits.max_dimension
            )));
        }
        Ok(value)
    }

    fn validate_size(&self, size: LayoutSize, label: &str) -> Result<(), LayoutMappingError> {
        if size.width > self.limits.max_dimension || size.height > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "{label} exceeds maximum dimension {}",
                self.limits.max_dimension
            )));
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
        let segmented =
            try_segment_utf8(text.as_bytes(), default_unicode_profile()).map_err(|error| {
                LayoutMappingError::limit(format!(
                    "text measurement exceeds native Unicode limits: {error}"
                ))
            })?;
        if text.is_empty() {
            // Input leaves still need one terminal row for their caret and padding.
            let is_input = node.kind == NodeKind::Text
                && matches!(node.properties.get("value"), Some(PropertyValue::Text(_)));
            return Ok(Some(MeasuredIntrinsic {
                size: LayoutSize { width: 0, height: u32::from(is_input) },
                baseline: is_input.then_some(1),
            }));
        }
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
        width = width.max(line_width);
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

fn measurement_token<'a>(
    properties: &'a BTreeMap<String, PropertyValue>,
    keys: &[&str],
) -> Option<&'a PropertyValue> {
    keys.iter().find_map(|key| properties.get(*key))
}

fn parse_retained_style_length(value: &str, key: &str) -> Result<StyleLength, LayoutMappingError> {
    parse_retained_style_length_at_depth(value, key, 0)
}

fn parse_retained_style_length_at_depth(
    value: &str,
    key: &str,
    depth: usize,
) -> Result<StyleLength, LayoutMappingError> {
    if depth > crate::MAX_STYLE_UNIT_DEPTH {
        return Err(LayoutMappingError::limit(format!(
            "style {key:?} length nesting exceeds maximum {}",
            crate::MAX_STYLE_UNIT_DEPTH
        )));
    }
    if value == "auto" {
        return Ok(StyleLength::auto());
    }
    if let Some(arguments) = value.strip_prefix("minmax(").and_then(|value| value.strip_suffix(')'))
    {
        let (minimum, maximum) = split_minmax_arguments(arguments).ok_or_else(|| {
            LayoutMappingError::invalid(format!("style {key:?} minmax token requires two bounds"))
        })?;
        let nested_depth = depth
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("style length nesting overflows"))?;
        let minimum = parse_retained_style_length_at_depth(minimum, key, nested_depth)?;
        let maximum = parse_retained_style_length_at_depth(maximum, key, nested_depth)?;
        return StyleLength::try_minmax(minimum, maximum)
            .map_err(|error| style_unit_error(error.kind(), error.message(), key));
    }
    let (kind, encoded) = value.split_once(':').ok_or_else(|| {
        LayoutMappingError::invalid(format!("style {key:?} has an invalid typed length token"))
    })?;
    let number = encoded.parse::<u32>().map_err(|_| {
        LayoutMappingError::invalid(format!("style {key:?} typed length must contain an integer"))
    })?;
    let length = match kind {
        "cells" => StyleLength::try_cells(i64::from(number)),
        "percent" => StyleLength::try_percent(i64::from(number)),
        "fraction" => StyleLength::try_fraction(i64::from(number)),
        "pixels" => StyleLength::try_pixel_logical(i64::from(number)),
        "viewport-width" => StyleLength::try_viewport(StyleUnitAxis::Width, i64::from(number)),
        "viewport-height" => StyleLength::try_viewport(StyleUnitAxis::Height, i64::from(number)),
        "container-width" => StyleLength::try_container(StyleUnitAxis::Width, i64::from(number)),
        "container-height" => StyleLength::try_container(StyleUnitAxis::Height, i64::from(number)),
        _ => {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} has unknown typed length token {kind:?}"
            )));
        }
    };
    length.map_err(|error| style_unit_error(error.kind(), error.message(), key))
}

fn split_minmax_arguments(value: &str) -> Option<(&str, &str)> {
    let mut depth = 0_usize;
    for (index, character) in value.char_indices() {
        match character {
            '(' => depth = depth.saturating_add(1),
            ')' => depth = depth.checked_sub(1)?,
            ',' if depth == 0 => {
                let minimum = value[..index].trim();
                let maximum = value[index + character.len_utf8()..].trim();
                return (!minimum.is_empty() && !maximum.is_empty()).then_some((minimum, maximum));
            }
            _ => {}
        }
    }
    None
}

fn style_unit_error(kind: StyleUnitErrorKind, message: &str, key: &str) -> LayoutMappingError {
    match kind {
        StyleUnitErrorKind::LimitExceeded => {
            LayoutMappingError::limit(format!("style {key:?} {message}"))
        }
        StyleUnitErrorKind::InvalidValue
        | StyleUnitErrorKind::ArithmeticOverflow
        | StyleUnitErrorKind::InvalidContext
        | StyleUnitErrorKind::UnsupportedUnit => {
            LayoutMappingError::invalid(format!("style {key:?} {message}"))
        }
    }
}

fn style_length_requires_containing(length: &StyleLength) -> bool {
    matches!(length, StyleLength::MinMax { .. })
}

#[derive(Clone, Copy)]
enum ContainingDimension {
    BorderBox(u32),
    ContentBox(u32),
}

fn node_containing_size(
    node: &LayoutNode,
    fallback: Option<LayoutSize>,
) -> Result<Option<LayoutSize>, LayoutMappingError> {
    let Some(width) = containing_dimension(
        node.width,
        fallback.map(|size| size.width),
        node.intrinsic.map(|size| size.width),
    )?
    else {
        return Ok(None);
    };
    let Some(height) = containing_dimension(
        node.height,
        fallback.map(|size| size.height),
        node.intrinsic.map(|size| size.height),
    )?
    else {
        return Ok(None);
    };
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(Some(LayoutSize {
        width: containing_content_dimension(width, horizontal),
        height: containing_content_dimension(height, vertical),
    }))
}

fn declared_content_size(
    node: &LayoutNode,
    containing: Option<LayoutSize>,
) -> Result<Option<LayoutSize>, LayoutMappingError> {
    let Some(width) = declared_dimension(node.width, containing.map(|size| size.width))? else {
        return Ok(None);
    };
    let Some(height) = declared_dimension(node.height, containing.map(|size| size.height))? else {
        return Ok(None);
    };
    content_box_size(node, LayoutSize { width, height }).map(Some)
}

fn content_box_size(
    node: &LayoutNode,
    border_box: LayoutSize,
) -> Result<LayoutSize, LayoutMappingError> {
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(LayoutSize {
        width: containing_content_dimension(
            ContainingDimension::BorderBox(border_box.width),
            horizontal,
        ),
        height: containing_content_dimension(
            ContainingDimension::BorderBox(border_box.height),
            vertical,
        ),
    })
}

fn content_box_insets(node: &LayoutNode) -> Result<(u32, u32), LayoutMappingError> {
    let horizontal = node
        .border
        .left
        .checked_add(node.padding.left)
        .and_then(|value| value.checked_add(node.border.right))
        .and_then(|value| value.checked_add(node.padding.right))
        .and_then(|value| value.checked_add(declared_scrollbar_columns(node)))
        .ok_or_else(|| LayoutMappingError::limit("horizontal content-box extent overflows"))?;
    let vertical = node
        .border
        .top
        .checked_add(node.padding.top)
        .and_then(|value| value.checked_add(node.border.bottom))
        .and_then(|value| value.checked_add(node.padding.bottom))
        .and_then(|value| value.checked_add(declared_scrollbar_rows(node)))
        .ok_or_else(|| LayoutMappingError::limit("vertical content-box extent overflows"))?;
    Ok((horizontal, vertical))
}

fn containing_content_dimension(dimension: ContainingDimension, inset: u32) -> u32 {
    match dimension {
        ContainingDimension::BorderBox(value) => value.saturating_sub(inset),
        ContainingDimension::ContentBox(value) => value,
    }
}

fn declared_dimension(
    length: LayoutLength,
    containing: Option<u32>,
) -> Result<Option<u32>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(value)),
        LayoutLength::Percent(basis_points) => {
            let Some(containing) = containing else { return Ok(None) };
            let numerator = u128::from(containing)
                .checked_mul(u128::from(basis_points))
                .ok_or_else(|| LayoutMappingError::limit("declared percentage overflows"))?;
            let denominator = u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
            let quotient = numerator / denominator;
            let remainder = numerator % denominator;
            let doubled = remainder.saturating_mul(2);
            let rounded = if doubled < denominator || (doubled == denominator && quotient % 2 == 0)
            {
                quotient
            } else {
                quotient
                    .checked_add(1)
                    .ok_or_else(|| LayoutMappingError::limit("declared percentage overflows"))?
            };
            Ok(Some(u32::try_from(rounded).map_err(|_| {
                LayoutMappingError::limit("declared percentage exceeds layout bounds")
            })?))
        }
        LayoutLength::Auto | LayoutLength::Flex { .. } => Ok(None),
    }
}

fn declared_scrollbar_columns(node: &LayoutNode) -> u32 {
    if node.overflow_y.unwrap_or(node.overflow) == LayoutOverflow::Scroll {
        node.scrollbar_width
    } else {
        0
    }
}

fn declared_scrollbar_rows(node: &LayoutNode) -> u32 {
    if node.overflow_x.unwrap_or(node.overflow) == LayoutOverflow::Scroll {
        node.scrollbar_width
    } else {
        0
    }
}

fn containing_dimension(
    length: LayoutLength,
    fallback: Option<u32>,
    intrinsic: Option<u32>,
) -> Result<Option<ContainingDimension>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(ContainingDimension::BorderBox(value))),
        LayoutLength::Percent(basis_points) => {
            let Some(fallback) = fallback else { return Ok(None) };
            let numerator = u128::from(fallback)
                .checked_mul(u128::from(basis_points))
                .ok_or_else(|| LayoutMappingError::limit("containing percentage overflows"))?;
            let denominator = u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
            let quotient = numerator / denominator;
            let remainder = numerator % denominator;
            let doubled = remainder.saturating_mul(2);
            let rounded = if doubled < denominator || (doubled == denominator && quotient % 2 == 0)
            {
                quotient
            } else {
                quotient
                    .checked_add(1)
                    .ok_or_else(|| LayoutMappingError::limit("containing percentage overflows"))?
            };
            Ok(Some(ContainingDimension::BorderBox(
                u32::try_from(rounded).map_err(|_| {
                    LayoutMappingError::limit("containing percentage exceeds bounds")
                })?,
            )))
        }
        LayoutLength::Auto => Ok(intrinsic.map(ContainingDimension::ContentBox)),
        // Flex allocation depends on sibling tracks, gaps, and shrinkage; the
        // mapping pass has no actual allocated dimension to expose yet.
        LayoutLength::Flex { .. } => Ok(None),
    }
}

fn uniform_insets(value: u32) -> LayoutInsets {
    LayoutInsets { top: value, right: value, bottom: value, left: value }
}

fn parse_direction(value: &PropertyValue) -> Result<LayoutAxis, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "row" => Ok(LayoutAxis::Row),
            "column" => Ok(LayoutAxis::Column),
            _ => Err(LayoutMappingError::invalid("direction must be row or column")),
        },
        _ => Err(LayoutMappingError::invalid("direction must be text")),
    }
}

fn parse_position(value: &PropertyValue) -> Result<LayoutPosition, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "static" => Ok(LayoutPosition::Static),
            "relative" => Ok(LayoutPosition::Relative),
            "absolute" => Ok(LayoutPosition::Absolute),
            _ => Err(LayoutMappingError::invalid("position must be static, relative, or absolute")),
        },
        _ => Err(LayoutMappingError::invalid("position must be text")),
    }
}

fn parse_flex_direction(value: &PropertyValue) -> Result<(LayoutAxis, bool), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "row" => Ok((LayoutAxis::Row, false)),
            "row-reverse" => Ok((LayoutAxis::Row, true)),
            "column" => Ok((LayoutAxis::Column, false)),
            "column-reverse" => Ok((LayoutAxis::Column, true)),
            _ => Err(LayoutMappingError::invalid(
                "flex-direction must be row, row-reverse, column, or column-reverse",
            )),
        },
        _ => Err(LayoutMappingError::invalid("flex-direction must be text")),
    }
}

fn parse_flex_wrap(value: &PropertyValue) -> Result<(bool, bool), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "nowrap" => Ok((false, false)),
            "wrap" => Ok((true, false)),
            "wrap-reverse" => Ok((true, true)),
            _ => {
                Err(LayoutMappingError::invalid("flex-wrap must be nowrap, wrap, or wrap-reverse"))
            }
        },
        _ => Err(LayoutMappingError::invalid("flex-wrap must be text")),
    }
}

fn parse_overflow(value: &PropertyValue) -> Result<LayoutOverflow, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "clip" => Ok(LayoutOverflow::Clip),
            "hidden" => Ok(LayoutOverflow::Hidden),
            "scroll" => Ok(LayoutOverflow::Scroll),
            "visible" => Ok(LayoutOverflow::Visible),
            _ => Err(LayoutMappingError::invalid(
                "overflow must be clip, hidden, scroll, or visible",
            )),
        },
        _ => Err(LayoutMappingError::invalid("overflow must be text")),
    }
}

fn parse_justify(value: &PropertyValue) -> Result<LayoutJustify, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutJustify::Start),
            "center" => Ok(LayoutJustify::Center),
            "end" => Ok(LayoutJustify::End),
            "space-between" => Ok(LayoutJustify::SpaceBetween),
            "space-around" => Ok(LayoutJustify::SpaceAround),
            "space-evenly" => Ok(LayoutJustify::SpaceEvenly),
            _ => Err(LayoutMappingError::invalid(
                "justify must be start, center, end, space-between, space-around, or space-evenly",
            )),
        },
        _ => Err(LayoutMappingError::invalid("justify must be text")),
    }
}

fn parse_align(value: &PropertyValue) -> Result<LayoutAlign, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutAlign::Start),
            "center" => Ok(LayoutAlign::Center),
            "end" => Ok(LayoutAlign::End),
            "stretch" => Ok(LayoutAlign::Stretch),
            "baseline" => Ok(LayoutAlign::Baseline),
            _ => Err(LayoutMappingError::invalid(
                "align must be start, center, end, stretch, or baseline",
            )),
        },
        _ => Err(LayoutMappingError::invalid("align must be text")),
    }
}

fn parse_text_align(value: &PropertyValue) -> Result<(), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) if matches!(value.as_str(), "start" | "center" | "end") => {
            Ok(())
        }
        PropertyValue::Text(_) => {
            Err(LayoutMappingError::invalid("textAlign must be start, center, or end"))
        }
        _ => Err(LayoutMappingError::invalid("textAlign must be text")),
    }
}

fn parse_align_content(value: &PropertyValue) -> Result<LayoutAlign, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutAlign::Start),
            "center" => Ok(LayoutAlign::Center),
            "end" => Ok(LayoutAlign::End),
            "stretch" => Ok(LayoutAlign::Stretch),
            "baseline" => Ok(LayoutAlign::Baseline),
            "space-between" => Ok(LayoutAlign::SpaceBetween),
            "space-around" => Ok(LayoutAlign::SpaceAround),
            "space-evenly" => Ok(LayoutAlign::SpaceEvenly),
            _ => Err(LayoutMappingError::invalid("align-content has an unsupported value")),
        },
        _ => Err(LayoutMappingError::invalid("align-content must be text")),
    }
}

fn parse_align_self(value: &PropertyValue) -> Result<Option<LayoutAlign>, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) if value.as_str() == "auto" => Ok(None),
        _ => parse_align(value).map(Some),
    }
}

fn parse_bool(value: &PropertyValue, key: &str) -> Result<bool, LayoutMappingError> {
    match value {
        PropertyValue::Bool(value) => Ok(*value),
        _ => Err(LayoutMappingError::invalid(format!("style {key:?} expects a boolean"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_protocol::{BoundedText, HostHandle, NodeGeneration, SessionId};

    fn text(value: &str) -> PropertyValue {
        PropertyValue::Text(
            BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
                .expect("bounded style text"),
        )
    }

    fn mapper() -> LayoutMapper {
        LayoutMapper::new(LayoutLimits::new(32, 8, 20).expect("bounded mapping limits"))
    }

    #[test]
    fn maps_canonical_style_values_without_float_conversion() {
        let styles = BTreeMap::from([
            (String::from(STYLE_DIRECTION), text("row")),
            (String::from(STYLE_WIDTH), text("percent:10000")),
            (String::from(STYLE_HEIGHT), text("fraction:3")),
            (String::from(STYLE_GAP), PropertyValue::Integer(2)),
            (String::from(STYLE_OVERFLOW), text("clip")),
        ]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("canonical styles map");
        assert_eq!(node.direction, LayoutAxis::Row);
        assert_eq!(node.width, LayoutLength::percent(10_000));
        assert_eq!(node.height, LayoutLength::percent(10_000));
        assert_eq!(node.gap, 2);
        assert_eq!(node.overflow, LayoutOverflow::Clip);
    }

    #[test]
    fn maps_hidden_and_axis_overflow_with_shorthand_fallback() {
        let styles = BTreeMap::from([
            (String::from(STYLE_OVERFLOW), text("scroll")),
            (String::from(STYLE_OVERFLOW_X), text("hidden")),
        ]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("axis overflow styles map");
        assert_eq!(node.overflow, LayoutOverflow::Scroll);
        assert_eq!(node.overflow_x, Some(LayoutOverflow::Hidden));
        assert_eq!(node.overflow_y, None);

        let hidden = BTreeMap::from([(String::from(STYLE_OVERFLOW), text("hidden"))]);
        mapper()
            .map_styles_for_parent(&hidden, &mut node, LayoutAxis::Row)
            .expect("hidden overflow maps");
        assert_eq!(node.overflow, LayoutOverflow::Hidden);
        assert_eq!(node.overflow_x, None);
        assert_eq!(node.overflow_y, None);
    }

    #[test]
    fn maps_padding_edges_without_collapsing_to_uniform_padding() {
        let styles = BTreeMap::from([
            (String::from(STYLE_PADDING), PropertyValue::Integer(1)),
            (String::from("paddingTop"), PropertyValue::Integer(2)),
            (String::from(STYLE_PADDING_RIGHT), PropertyValue::Integer(3)),
            (String::from(STYLE_PADDING_BOTTOM), PropertyValue::Integer(4)),
            (String::from(STYLE_PADDING_LEFT), PropertyValue::Integer(5)),
        ]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("padding edge styles map");
        assert_eq!(node.padding.top, 2);
        assert_eq!(node.padding.right, 3);
        assert_eq!(node.padding.bottom, 4);
        assert_eq!(node.padding.left, 5);
    }

    #[test]
    fn maps_border_edges_without_rejecting_native_paint_widths() {
        let styles = BTreeMap::from([
            (String::from(STYLE_BORDER_WIDTH), PropertyValue::Integer(1)),
            (String::from(STYLE_BORDER_TOP_WIDTH), PropertyValue::Integer(2)),
            (String::from(STYLE_BORDER_RIGHT_WIDTH), PropertyValue::Integer(3)),
            (String::from(STYLE_BORDER_BOTTOM_WIDTH), PropertyValue::Integer(4)),
            (String::from(STYLE_BORDER_LEFT_WIDTH), PropertyValue::Integer(5)),
        ]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("border edge styles map");
        assert_eq!(node.border.top, 2);
        assert_eq!(node.border.right, 3);
        assert_eq!(node.border.bottom, 4);
        assert_eq!(node.border.left, 5);
    }

    #[test]
    fn maps_position_and_typed_inset_values() {
        let styles = BTreeMap::from([
            (String::from(STYLE_DIRECTION), text("row")),
            (String::from(STYLE_POSITION), text("absolute")),
            (String::from(STYLE_INSET), text("percent:2500")),
            (String::from(STYLE_INSET_INLINE), text("percent:3000")),
            (String::from(STYLE_INSET_BLOCK), text("percent:4000")),
            (String::from(STYLE_LEFT), text("cells:1")),
            (String::from(STYLE_BOTTOM), text("cells:2")),
        ]);
        let mut node = LayoutNode::new(2);
        mapper()
            .map_styles_for_parent(&styles, &mut node, LayoutAxis::Row)
            .expect("positioning styles map");
        assert_eq!(node.position, LayoutPosition::Absolute);
        assert_eq!(node.direction, LayoutAxis::Row);
        assert_eq!(node.inset.left, LayoutInset::Fixed(1));
        assert_eq!(node.inset.right, LayoutInset::Percent(3_000));
        assert_eq!(node.inset.top, LayoutInset::Percent(4_000));
        assert_eq!(node.inset.bottom, LayoutInset::Fixed(2));
    }

    #[test]
    fn rejects_display_without_a_retained_layout_field() {
        let styles = BTreeMap::from([(String::from("display"), text("block"))]);
        let mut node = LayoutNode::new(2);
        assert_eq!(
            mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::InvalidInput
        );
    }

    #[test]
    fn rejects_negative_or_flex_positioning_insets() {
        let mut node = LayoutNode::new(2);
        let negative = BTreeMap::from([(String::from(STYLE_LEFT), PropertyValue::Integer(-1))]);
        assert_eq!(
            mapper().map_styles_for_parent(&negative, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::InvalidInput
        );
        let flex = BTreeMap::from([(String::from(STYLE_LEFT), text("fraction:1"))]);
        assert_eq!(
            mapper().map_styles_for_parent(&flex, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::InvalidInput
        );
    }

    #[test]
    fn rejects_unknown_keys_and_malformed_typed_values() {
        let unknown = BTreeMap::from([(String::from("z-index"), PropertyValue::Integer(1))]);
        let malformed = BTreeMap::from([(
            String::from(STYLE_WIDTH),
            PropertyValue::Bytes(
                sytui_protocol::BoundedBytes::try_from_slice(&[1], sytui_protocol::MAX_TEXT_BYTES)
                    .expect("bounded bytes"),
            ),
        )]);
        let mut node = LayoutNode::new(2);
        assert_eq!(
            mapper().map_styles_for_parent(&unknown, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::InvalidInput
        );
        assert_eq!(
            mapper()
                .map_styles_for_parent(&malformed, &mut node, LayoutAxis::Row)
                .unwrap_err()
                .kind,
            LayoutMappingErrorKind::InvalidInput
        );
    }

    #[test]
    fn rejects_out_of_bounds_percent_and_integer_values() {
        let styles = BTreeMap::from([(String::from(STYLE_WIDTH), text("percent:100001"))]);
        let mut node = LayoutNode::new(2);
        assert_eq!(
            mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::LimitExceeded
        );

        let styles = BTreeMap::from([(String::from(STYLE_GAP), PropertyValue::Integer(21))]);
        assert_eq!(
            mapper().map_styles_for_parent(&styles, &mut node, LayoutAxis::Row).unwrap_err().kind,
            LayoutMappingErrorKind::LimitExceeded
        );
    }

    #[test]
    fn maps_measurement_tokens_and_synthetic_root() {
        let session = SessionId::new(1).expect("session");
        let generation = NodeGeneration::new(1).expect("generation");
        let root_id = NodeId::new(1).expect("root");
        let root = RetainedNode::new(
            HostHandle::new(session, root_id, generation),
            crate::NodeKind::Root,
            None,
        );
        let mut state = EngineState::default();
        state.nodes.insert(root_id, root);
        state.roots.push(root_id);
        let mapped = mapper()
            .map_state(&state, &BTreeMap::new(), LayoutViewport { columns: 20, rows: 8 })
            .expect("root maps");
        assert_eq!(mapped.id, SYNTHETIC_LAYOUT_ROOT_ID);
        assert_eq!(mapped.direction, LayoutAxis::Row);
        assert_eq!(mapped.children.len(), 1);
        assert_eq!(mapped.children[0].id, 1);
    }
}
