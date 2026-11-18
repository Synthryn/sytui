use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use std::sync::Arc;

use crate::node::{NodeKind, RetainedNode};
use crate::tree::EngineState;
use crate::{
    LayoutAlign, LayoutAutoMargin, LayoutAxis, LayoutDisplay, LayoutLength, LayoutMargin,
    LayoutNode, LayoutOverflowWrap, LayoutPosition, LayoutPositionInsets, LayoutSize, LayoutText,
    LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutViewport, LayoutWhiteSpace,
    LayoutWordBreak, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use crate::{
    MAX_UNICODE_INPUT_BYTES, UnicodeClusterKind, default_unicode_profile, try_segment_utf8,
};
use crate::{StyleResolutionContext, StyleUnitAxis};

use super::geometry::{declared_content_size, node_containing_size, uniform_insets};
use super::lowered::{self, Basis};
use super::model::{LayoutMapper, MappingContext, MappingReuse, MeasuredIntrinsic, PriorMapping};
use super::validation::{
    MarginSide, parse_align, parse_align_content, parse_align_self, parse_bool, parse_direction,
    parse_flex_direction, parse_flex_wrap, parse_justify, parse_overflow, parse_position,
    parse_text_align,
};
use super::{LayoutMappingError, SYNTHETIC_LAYOUT_ROOT_ID};
use crate::MappingBase;

mod keys;
mod measure;
mod text;
pub(super) use keys::*;
pub(crate) use text::*;

const PROPERTY_OFFSET_COLUMN: &str = "offsetColumn";
pub(crate) const PROPERTY_OFFSET_ROW: &str = "offsetRow";
const PROPERTY_OVERLAY: &str = "overlay";
const PROPERTY_SCROLLBAR_WIDTH: &str = "scrollbarWidth";
const PROPERTY_FOLLOW_END: &str = "followEnd";
use crate::scroll_thumb::{PROPERTY_THUMB_SIZE, PROPERTY_THUMB_TOP};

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
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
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
                .map(|(reuse, base)| (reuse, (&*base.root.children), true)),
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
                (previous.reuse, (&*previous.node.children), children_same_context)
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
        // The engine places a scrollbar thumb from its container's scroll state (`scroll_thumb`).
        if retained.properties.contains_key(PROPERTY_THUMB_SIZE) {
            let size = self.property_dimension(&retained.properties, PROPERTY_THUMB_SIZE, 0)?;
            let top = self.property_dimension(&retained.properties, PROPERTY_THUMB_TOP, 0)?;
            node.height = LayoutLength::Fixed(size);
            node.margin.top = i32::try_from(top).unwrap_or(i32::MAX);
        }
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
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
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
                | "caret-color"
                | "borderWidthsExplicit"
                | "emphasis"
                | "foreground"
                | "disabled"
                | "focusable"
                | "glyphProfile"
                | "pointerEvents"
                | "pointer-events"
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
}
