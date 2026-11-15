use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use std::sync::Arc;

use crate::layout::{
    LayoutAlign, LayoutAutoMargin, LayoutAxis, LayoutDisplay, LayoutLength, LayoutMargin,
    LayoutNode, LayoutOverflowWrap, LayoutPosition, LayoutPositionInsets, LayoutSize, LayoutText,
    LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutViewport, LayoutWhiteSpace,
    LayoutWordBreak, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use crate::node::{NodeKind, RetainedNode};
use crate::tree::EngineState;
use crate::unicode::{
    MAX_UNICODE_INPUT_BYTES, UnicodeClusterKind, default_unicode_profile, try_segment_utf8,
};
use crate::{StyleResolutionContext, StyleUnitAxis};

use super::geometry::{declared_content_size, node_containing_size, uniform_insets};
use super::lowered::{self, Basis};
use super::model::{
    LayoutMapper, MappingBase, MappingContext, MappingReuse, MeasuredIntrinsic, PriorMapping,
};
use super::validation::{
    MarginSide, parse_align, parse_align_content, parse_align_self, parse_bool, parse_direction,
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
        &self,
        state: &EngineState,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        viewport: LayoutViewport,
    ) -> Result<LayoutNode, LayoutMappingError> {
        self.map_state_with_count(state, measurements, viewport, None).map(|(root, _)| root)
    }

    /// Map the retained roots, reusing `base` subtrees the retained tree has not changed since.
    ///
    /// `base` is the previous mapping of this tree at the same viewport; `dirty` lists the nodes
    /// whose retained inputs changed since then. The result equals a full mapping. The returned
    /// count covers only freshly lowered nodes.
    pub(crate) fn map_state_with_count(
        &self,
        state: &EngineState,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        viewport: LayoutViewport,
        base: Option<MappingBase<'_>>,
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
        let reuse = base.as_ref().map(|base| MappingReuse::new(state, base.dirty));
        let mut root = LayoutNode::new(SYNTHETIC_LAYOUT_ROOT_ID);
        root.direction = LayoutAxis::Row;
        let mut node_count = 0;
        root.children = self.map_children(
            state,
            &state.roots,
            measurements,
            MappingContext {
                depth: 0,
                parent_axis: root.direction,
                containing: Some(LayoutSize { width: viewport.columns, height: viewport.rows }),
                container: None,
                viewport,
            },
            &mut node_count,
            reuse
                .as_ref()
                .zip(base.as_ref())
                .map(|(reuse, base)| (reuse, &base.root.children[..], true)),
        )?;
        let mapped_nodes = node_count
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("layout node count overflows"))?;
        Ok((root, mapped_nodes))
    }

    fn map_children(
        &self,
        state: &EngineState,
        ids: &[NodeId],
        measurements: &BTreeMap<NodeId, LayoutSize>,
        context: MappingContext,
        node_count: &mut usize,
        prior: Option<(&MappingReuse, &[Arc<LayoutNode>], bool)>,
    ) -> Result<Vec<Arc<LayoutNode>>, LayoutMappingError> {
        let mut children = Vec::with_capacity(ids.len());
        for (index, id) in ids.iter().enumerate() {
            let previous = prior.and_then(|(reuse, siblings, same_context)| {
                let generation = state.nodes.get(id)?.handle.generation().get();
                let matches = |sibling: &&Arc<LayoutNode>| {
                    sibling.id == id.get() && sibling.generation == generation
                };
                let sibling = siblings
                    .get(index)
                    .filter(matches)
                    .or_else(|| siblings.iter().find(matches))?;
                Some(PriorMapping { reuse, node: sibling, same_context })
            });
            children.push(self.map_node(
                state,
                *id,
                measurements,
                context,
                node_count,
                previous,
            )?);
        }
        Ok(children)
    }

    fn map_node(
        &self,
        state: &EngineState,
        id: NodeId,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        context: MappingContext,
        node_count: &mut usize,
        previous: Option<PriorMapping<'_>>,
    ) -> Result<Arc<LayoutNode>, LayoutMappingError> {
        let id_value = id.get();
        if let Some(previous) = &previous {
            if previous.same_context && !previous.reuse.touched.contains(&id_value) {
                return Ok(Arc::clone(previous.node));
            }
        }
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
        let is_overlay = retained
            .properties
            .get(PROPERTY_OVERLAY)
            .map(|value| parse_bool(value, PROPERTY_OVERLAY))
            .transpose()?
            .unwrap_or(false);
        // A fixed box resolves percentages against the viewport, like an overlay root.
        let is_fixed = matches!(
            retained.styles.get(STYLE_POSITION),
            Some(PropertyValue::Text(position)) if position.as_str() == "fixed"
        );
        let containing = if is_overlay || is_fixed {
            Some(LayoutSize { width: context.viewport.columns, height: context.viewport.rows })
        } else {
            context.containing
        };
        // A node whose own retained inputs did not change keeps its mapping; only its
        // descendants are revisited.
        let unchanged = previous
            .as_ref()
            .filter(|previous| previous.same_context && !previous.reuse.dirty.contains(&id_value));
        let mut node = if let Some(previous) = unchanged {
            (**previous.node).clone()
        } else {
            self.lower_node(state, retained, id, measurements, context, containing, is_overlay)?
        };
        let child_containing = node_containing_size(&node, containing)?;
        let child_container = declared_content_size(&node, containing)?.or(context.container);
        // Children keep their mappings while the context this node hands them is unchanged.
        let children_same_context = match (&previous, unchanged) {
            (Some(previous), None) if previous.same_context => {
                let earlier = previous.node;
                let earlier_containing =
                    if earlier.overlay || earlier.position == LayoutPosition::Fixed {
                        Some(LayoutSize {
                            width: context.viewport.columns,
                            height: context.viewport.rows,
                        })
                    } else {
                        context.containing
                    };
                earlier.direction == node.direction
                    && node_containing_size(earlier, earlier_containing)? == child_containing
                    && declared_content_size(earlier, earlier_containing)?.or(context.container)
                        == child_container
            }
            (Some(_), Some(_)) => true,
            _ => false,
        };
        node.children = self.map_children(
            state,
            &retained.children,
            measurements,
            MappingContext {
                depth: context.depth + 1,
                parent_axis: node.direction,
                containing: child_containing,
                container: child_container,
                viewport: context.viewport,
            },
            node_count,
            previous.as_ref().map(|previous| {
                (previous.reuse, &previous.node.children[..], children_same_context)
            }),
        )?;
        Ok(Arc::new(node))
    }

    /// Lower one retained node's own inputs; children are mapped by the caller.
    #[expect(
        clippy::too_many_arguments,
        reason = "The lowering reads the retained node, its parent's context and the overlay classification."
    )]
    fn lower_node(
        &self,
        state: &EngineState,
        retained: &RetainedNode,
        id: NodeId,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        context: MappingContext,
        containing: Option<LayoutSize>,
        is_overlay: bool,
    ) -> Result<LayoutNode, LayoutMappingError> {
        let mut node = LayoutNode::new(id.get());
        node.generation = retained.handle.generation().get();
        node.content_revision =
            retained.dirty.layout_revision().max(retained.dirty.text_revision());
        let measured = self.measured_intrinsic(id, measurements, retained)?;
        node.intrinsic = measured.map(|measurement| measurement.size);
        if is_overlay {
            // Overlay content packs at the start unless the root authors `align-items`.
            node.align = LayoutAlign::Start;
        }
        let mut style_context =
            StyleResolutionContext::with_sizes(containing.unwrap_or_default(), context.viewport);
        if let Some(metrics) = self.pixel_metrics {
            style_context = style_context.with_pixel_metrics(metrics);
        }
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
        if context.depth == 0
            && !is_overlay
            && retained
                .children
                .iter()
                .any(|child| state.nodes.get(child).is_some_and(|node| node.kind == NodeKind::View))
            && matches!(node.width, LayoutLength::Auto)
        {
            // A retained root is a block-level box of the screen: an auto width (authored or
            // not) fills it, so percentages of descendants resolve against the viewport.
            node.width = LayoutLength::percent(PERCENT_BASIS_POINTS_PER_HUNDRED);
        }
        node.text = match node.text.take() {
            Some(authored) if retained.children.is_empty() => Self::node_text(retained)
                .map(|content| LayoutText { content: Arc::from(content), ..authored }),
            _ => None,
        };
        node.cell_fallback = crate::rich_media::is_cell_fallback(&retained.properties);
        if is_overlay {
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
        Ok(node)
    }

    #[cfg(test)]
    pub(super) fn map_styles_for_parent(
        &self,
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
        &self,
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
        let mut content_width = false;
        let mut row_gap = None;
        let mut column_gap = None;
        let mut policy = LayoutTextPolicy::default();
        for (key, value) in styles {
            match key.as_str() {
                STYLE_POSITION => node.position = parse_position(value)?,
                STYLE_INSET => inset = Some(self.inset(value, key, context, StyleUnitAxis::Width, containing_available)?),
                STYLE_INSET_INLINE | "insetInline" => {
                    inset_inline = Some(self.inset(value, key, context, StyleUnitAxis::Width, containing_available)?);
                }
                STYLE_INSET_BLOCK | "insetBlock" => {
                    inset_block = Some(self.inset(value, key, context, StyleUnitAxis::Height, containing_available)?);
                }
                STYLE_TOP => top = Some(self.inset(value, key, context, StyleUnitAxis::Height, containing_available)?),
                STYLE_RIGHT => right = Some(self.inset(value, key, context, StyleUnitAxis::Width, containing_available)?),
                STYLE_BOTTOM => bottom = Some(self.inset(value, key, context, StyleUnitAxis::Height, containing_available)?),
                STYLE_LEFT => left = Some(self.inset(value, key, context, StyleUnitAxis::Width, containing_available)?),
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
                STYLE_GAP => gap = Some(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?),
                STYLE_ROW_GAP | "rowGap" => row_gap = Some(self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?),
                STYLE_COLUMN_GAP | "columnGap" => {
                    column_gap = Some(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?);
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
                    (node.min_height, node.percent_bounds.min_height) = self.bound(value, key, context, StyleUnitAxis::Height, containing_available)?;
                }
                STYLE_MAX_HEIGHT | "max-height" => {
                    (node.max_height, node.percent_bounds.max_height) = self.bound(value, key, context, StyleUnitAxis::Height, containing_available)?;
                }
                STYLE_MIN_WIDTH | "min-width" => {
                    (node.min_width, node.percent_bounds.min_width) = self.bound(value, key, context, StyleUnitAxis::Width, containing_available)?;
                }
                STYLE_MAX_WIDTH | "max-width" => {
                    (node.max_width, node.percent_bounds.max_width) = self.bound(value, key, context, StyleUnitAxis::Width, containing_available)?;
                }
                STYLE_OVERFLOW => overflow = Some(parse_overflow(value)?),
                STYLE_OVERFLOW_X | "overflowX" => overflow_x = Some(parse_overflow(value)?),
                STYLE_OVERFLOW_Y | "overflowY" => overflow_y = Some(parse_overflow(value)?),
                STYLE_SCROLLBAR_WIDTH | "scrollbar-width" => {
                    node.scrollbar_width = self.dimension(value, key)?;
                }
                STYLE_PADDING => node.padding = uniform_insets(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?),
                STYLE_PADDING_TOP | "paddingTop" => {
                    node.padding.top = self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?;
                }
                STYLE_PADDING_RIGHT | "paddingRight" => {
                    node.padding.right = self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?;
                }
                STYLE_PADDING_BOTTOM | "paddingBottom" => {
                    node.padding.bottom = self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?;
                }
                STYLE_PADDING_LEFT | "paddingLeft" => {
                    node.padding.left = self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?;
                }
                STYLE_PADDING_INLINE | "paddingInline" => {
                    let value = self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?;
                    node.padding.left = value;
                    node.padding.right = value;
                }
                STYLE_PADDING_BLOCK | "paddingBlock" => {
                    let value = self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?;
                    node.padding.top = value;
                    node.padding.bottom = value;
                }
                STYLE_BORDER_WIDTH | STYLE_BORDER_WIDTH_CLASS => {
                    border = Some(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?);
                }
                STYLE_BORDER_TOP_WIDTH | STYLE_BORDER_TOP_WIDTH_CLASS => {
                    border_top = Some(self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?);
                }
                STYLE_BORDER_RIGHT_WIDTH | STYLE_BORDER_RIGHT_WIDTH_CLASS => {
                    border_right = Some(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?);
                }
                STYLE_BORDER_BOTTOM_WIDTH | STYLE_BORDER_BOTTOM_WIDTH_CLASS => {
                    border_bottom = Some(self.cells(value, key, context, StyleUnitAxis::Height, containing_available)?);
                }
                STYLE_BORDER_LEFT_WIDTH | STYLE_BORDER_LEFT_WIDTH_CLASS => {
                    border_left = Some(self.cells(value, key, context, StyleUnitAxis::Width, containing_available)?);
                }
                STYLE_WIDTH => {
                    content_width = parent_axis == LayoutAxis::Column
                        && matches!(
                            value,
                            PropertyValue::Text(text)
                                if matches!(text.as_str(), "fit-content" | "max-content" | "min-content")
                        );
                    node.width = self.length(
                        value,
                        key,
                        parent_axis == LayoutAxis::Row,
                        context,
                        containing_available,
                        StyleUnitAxis::Width,
                    )?;
                }
                STYLE_MARGIN | "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => {
                    let (axis, sides): (_, &[usize]) = match key.as_str() {
                        "margin-top" => (StyleUnitAxis::Height, &[0]),
                        "margin-right" => (StyleUnitAxis::Width, &[1]),
                        "margin-bottom" => (StyleUnitAxis::Height, &[2]),
                        "margin-left" => (StyleUnitAxis::Width, &[3]),
                        _ => (StyleUnitAxis::Width, &[0, 1, 2, 3]),
                    };
                    let side = self.margin_side(value, key, context, axis, containing_available)?;
                    for index in sides {
                        set_margin(node, *index, side);
                    }
                }
                "display" => node.display = parse_display(value)?,
                "box-sizing" => node.content_box = parse_box_sizing(value)?,
                "order" => {
                    let PropertyValue::Integer(order) = value else {
                        return Err(LayoutMappingError::invalid("style \"order\" expects an integer"));
                    };
                    node.order = i32::try_from(*order).map_err(|_| {
                        LayoutMappingError::limit("style \"order\" is outside the 32-bit range")
                    })?;
                }
                "grid-template-columns" => {
                    node.grid.columns = self.tracks(value, key, context, StyleUnitAxis::Width, containing_available, false)?;
                }
                "grid-template-rows" => {
                    node.grid.rows = self.tracks(value, key, context, StyleUnitAxis::Height, containing_available, false)?;
                }
                "grid-auto-columns" => {
                    node.grid.auto_columns = self.tracks(value, key, context, StyleUnitAxis::Width, containing_available, true)?;
                }
                "grid-auto-rows" => {
                    node.grid.auto_rows = self.tracks(value, key, context, StyleUnitAxis::Height, containing_available, true)?;
                }
                "grid-auto-flow" => node.grid.flow = lowered::parse_flow(text_of(value, key)?)?,
                "grid-column-start" | "grid-column-end" | "grid-row-start" | "grid-row-end" => {
                    lowered::set_line(&mut node.grid_area, key, lowered::parse_line(text_of(value, key)?)?);
                }
                "justify-items" => node.justify_items = parse_align(value)?,
                "justify-self" => node.justify_self = parse_align_self(value)?,
                key if apply_text_policy(&mut policy, key, value)? => {}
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
                "aspect-ratio" => {
                    node.aspect_ratio = lowered::aspect_ratio(text_of(value, key)?, context)?;
                }
                STYLE_REVERSE => node.reverse = parse_bool(value, key)?,
                "background"
                | "border"
                // Line styles and outlines are painted only; they reserve no layout space.
                | "border-style"
                | "border-top-style"
                | "border-right-style"
                | "border-bottom-style"
                | "border-left-style"
                | "outline-style"
                | "outline-width"
                | "outline-offset"
                | "outline-color"
                | "borderWidthsExplicit"
                | "emphasis"
                | "foreground"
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
                | "filter"
                | "opacity"
                | "translate"
                | "scale"
                // Painted by the stacking and visibility passes, not placed here.
                | "z-index"
                | "isolation"
                | "visibility"
                | "radius"
                | "radiusTopLeft"
                | "radiusTopRight"
                | "radiusBottomRight"
                | "radiusBottomLeft"
                | "shadow"
                | "shadow-layer-1"
                | "shadow-layer-1-inset"
                | "shadow-layer-2"
                | "shadow-layer-2-inset"
                | "shadow-layer-3"
                | "shadow-layer-3-inset"
                | "shadow-layer-4"
                | "shadow-layer-4-inset"
                // Authored typography is painted, not placed; a display
                // size scales the text measurement instead.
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
        // A content-sized width is not `auto`: in a column it does not stretch
        // across the container, as in CSS.
        if content_width && node.align_self.is_none() {
            node.align_self = Some(LayoutAlign::Start);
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
        node.text = policy.is_authored().then(|| LayoutText {
            content: Arc::from(""),
            policy,
            size: display_size(styles),
        });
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
            Some(size) => {
                self.validate_size(size, "intrinsic measurement")?;
                Some(MeasuredIntrinsic { size, baseline: None })
            }
            // Text the engine measures follows what the user typed or pasted, so a size past the
            // layout limit is cut to the limit instead of refusing the frame.
            None => self.measurement(retained)?.map(|measured| MeasuredIntrinsic {
                size: LayoutSize {
                    width: measured.size.width.min(self.limits.max_dimension),
                    height: measured.size.height.min(self.limits.max_dimension),
                },
                baseline: measured.baseline,
            }),
        };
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
            (None, None) => self.text_measurement(node),
            (Some(width), Some(height)) => {
                Ok(Some(MeasuredIntrinsic { size: LayoutSize { width, height }, baseline: None }))
            }
            _ => Err(LayoutMappingError::invalid(
                "measurement width and height tokens must be supplied together",
            )),
        }
    }

    /// Cells display-size text reserves on the pixel route; see
    /// [`proportional_display_request`]. `None` where cells draw it (one
    /// column per character).
    fn display_width(&self, node: &RetainedNode, text: &str) -> Option<u32> {
        let (fonts, cell) = self.display_fonts.as_ref()?;
        let request = proportional_display_request(node)?;
        // A face the shaper refuses is also refused at paint, which then draws nothing.
        fonts.borrow_mut().display_cells(text, &request, display_size(&node.styles), *cell).ok()
    }

    pub(crate) fn node_text(node: &RetainedNode) -> Option<&str> {
        match node.kind {
            NodeKind::Root | NodeKind::Text => node.text.as_deref(),
            NodeKind::View => node.properties.get("text").and_then(|value| match value {
                PropertyValue::Text(value) => Some(value.as_str()),
                _ => None,
            }),
        }
    }

    fn tracks(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
        implicit: bool,
    ) -> Result<Vec<crate::layout::LayoutGridTrack>, LayoutMappingError> {
        let text = text_of(value, key)?;
        let tracks = lowered::parse_tracks(
            text,
            &Basis::new(context, axis, containing_available),
            crate::layout::MAX_LAYOUT_GRID_TRACKS,
        )?;
        if implicit && text == "none" {
            return Err(LayoutMappingError::invalid(format!("style {key:?} cannot be none")));
        }
        Ok(tracks)
    }

    fn text_measurement(
        &self,
        node: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        let Some(text) = Self::node_text(node) else { return Ok(None) };
        if text.is_empty() {
            // Input leaves still need one terminal row for their caret and padding.
            // A controlled input carries `value`; an uncontrolled one only the focus marker every input has.
            let is_input = node.kind == NodeKind::Text
                && (matches!(node.properties.get("value"), Some(PropertyValue::Text(_)))
                    || matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(_))));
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
        let size = display_size(&node.styles);
        let width = self.display_width(node, text).unwrap_or_else(|| width.saturating_mul(size));
        Ok(Some(MeasuredIntrinsic {
            size: LayoutSize { width, height: height.saturating_mul(size) },
            // Text is measured in rows of its display size. The baseline is
            // therefore the first row for both single-line and multiline
            // text; opaque/non-text measurements intentionally omit it.
            baseline: Some(size),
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

fn text_of<'a>(value: &'a PropertyValue, key: &str) -> Result<&'a str, LayoutMappingError> {
    match value {
        PropertyValue::Text(text) => Ok(text.as_str()),
        _ => Err(LayoutMappingError::invalid(format!("style {key:?} expects text"))),
    }
}

fn set_margin(node: &mut LayoutNode, side: usize, value: MarginSide) {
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

fn parse_display(value: &PropertyValue) -> Result<LayoutDisplay, LayoutMappingError> {
    match text_of(value, "display")? {
        "flex" => Ok(LayoutDisplay::Flex),
        "block" => Ok(LayoutDisplay::Block),
        "grid" => Ok(LayoutDisplay::Grid),
        "none" => Ok(LayoutDisplay::None),
        other => Err(LayoutMappingError::invalid(format!(
            "display must be block, flex, grid, or none, not {other:?}"
        ))),
    }
}

fn parse_box_sizing(value: &PropertyValue) -> Result<bool, LayoutMappingError> {
    match text_of(value, "box-sizing")? {
        "border-box" => Ok(false),
        "content-box" => Ok(true),
        other => Err(LayoutMappingError::invalid(format!(
            "box-sizing must be border-box or content-box, not {other:?}"
        ))),
    }
}

/// Fold one text-flow style into `policy`; false when `key` is not a flow property.
fn apply_text_policy(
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

/// The face of display-size text a raster surface draws in a proportional
/// font, whose reserved width is its shaped ink and not one column per
/// character. `None` for one-cell text, for the cell grid's monospace, and for
/// text with authored flow (wrapping, clamping), whose layout still counts
/// columns.
pub(crate) fn proportional_display_request(node: &RetainedNode) -> Option<crate::FontRequest> {
    if display_size(&node.styles) < 2 || text_policy(&node.styles).ok()?.is_authored() {
        return None;
    }
    let style = crate::AnsiStyleTable::new().get(crate::render::compact_style_for_node(node));
    let request = crate::retained_render::font_request(node, style.bold, style.italic);
    (request.family != crate::FontFamily::Mono).then_some(request)
}

/// Display size of a node's text in whole cell multiples: layout reserves that
/// many rows and columns per text cell, and a raster surface draws it that tall.
pub(crate) fn display_size(styles: &BTreeMap<String, PropertyValue>) -> u32 {
    match styles.get("fontSize") {
        Some(PropertyValue::Integer(size)) => u32::try_from((*size).clamp(1, 9)).unwrap_or(1),
        _ => 1,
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
