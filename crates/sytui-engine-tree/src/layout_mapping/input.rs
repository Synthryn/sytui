//! Mapping of visible retained roots and their properties to layout nodes.

use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use std::rc::Rc;
use std::sync::Arc;

use crate::node::{NodeKind, RetainedNode};
use crate::tree::EngineState;
use crate::{
    LayoutAlign, LayoutAutoMargin, LayoutAxis, LayoutDisplay, LayoutInlineFlow, LayoutInset,
    LayoutLength, LayoutMargin, LayoutNode, LayoutOverflow, LayoutOverflowWrap, LayoutPosition,
    LayoutPositionInsets, LayoutScroll, LayoutSize, LayoutText, LayoutTextAlign, LayoutTextPolicy,
    LayoutTextTransform, LayoutTextWrap, LayoutViewport, LayoutWhiteSpace, LayoutWordBreak,
    PERCENT_BASIS_POINTS_PER_HUNDRED, TextAlign,
};
use crate::{
    MAX_UNICODE_INPUT_BYTES, UnicodeClusterKind, default_unicode_profile, try_segment_utf8,
};
use crate::{StyleResolutionContext, StyleUnitAxis};

use super::geometry::{declared_content_size, node_containing_size, uniform_insets};
use super::lowered::{self, Basis};
use super::model::{
    AutoWidth, Containing, KnownAxes, LayoutMapper, MappingContext, MappingReuse,
    MeasuredIntrinsic, PriorMapping,
};
use super::validation::{
    MarginSide, parse_align, parse_align_content, parse_align_self, parse_bool, parse_direction,
    parse_flex_direction, parse_flex_wrap, parse_justify, parse_overflow, parse_position,
    parse_text_align,
};
use super::{LayoutMappingError, SYNTHETIC_LAYOUT_ROOT_ID};
use crate::MappingBase;
use text_row::{is_input, keep_a_text_row, wraps};

mod keys;
mod measure;
mod scroll;
mod style_lowering;
mod text;
mod text_row;
pub(super) use keys::*;
use style_lowering::StyleLowering;
pub(crate) use text::*;

pub(crate) const PROPERTY_OFFSET_COLUMN: &str = "offsetColumn";
pub(crate) const PROPERTY_OFFSET_ROW: &str = "offsetRow";
const PROPERTY_OVERLAY: &str = "overlay";
const PROPERTY_SCROLLBAR_WIDTH: &str = "scrollbarWidth";
const PROPERTY_FOLLOW_END: &str = "followEnd";
/// A node the host holds out of the live layout and paint; `paint_detached` still paints it.
pub(crate) const PROPERTY_DETACHED: &str = "detached";
/// A root that takes its height from its content, up to the viewport rows.
const PROPERTY_FIT_HEIGHT: &str = "fitHeight";
use crate::scroll_thumb::{PROPERTY_SCROLL_THUMB_FOR, PROPERTY_THUMB_SIZE, PROPERTY_THUMB_TOP};

/// Whether a fixed size of this node overflows the screen instead of shrinking to it. A root and
/// the root's own children stand for `<html>` and `<body>`, which are blocks on a page, although
/// the engine stacks them in flex lines. An authored `flex-shrink` or minimum still decides.
fn keeps_its_size_on_the_page(
    state: &EngineState,
    retained: &RetainedNode,
    node: &LayoutNode,
    context: MappingContext,
) -> bool {
    let (main, minimum, percent_minimum) = match context.parent_axis {
        LayoutAxis::Row => (node.width, node.min_width, node.percent_bounds.min_width),
        LayoutAxis::Column => (node.height, node.min_height, node.percent_bounds.min_height),
    };
    let on_the_page = context.depth == 0
        || retained
            .parent
            .and_then(|parent| state.nodes.get(&parent))
            .is_some_and(|parent| parent.kind == NodeKind::Root);
    on_the_page
        && matches!(main, LayoutLength::Fixed(_))
        && minimum.is_none()
        && percent_minimum.is_none()
        && !retained.styles.contains_key(STYLE_FLEX_SHRINK)
}

const MEASURE_WIDTH: [&str; 2] = ["measureWidth", "intrinsicWidth"];
const MEASURE_HEIGHT: [&str; 2] = ["measureHeight", "intrinsicHeight"];

/// Whether the host places `retained` over the page.
pub(crate) fn is_overlay_root(retained: &RetainedNode) -> Result<bool, LayoutMappingError> {
    let marked = retained.properties.get(PROPERTY_OVERLAY);
    Ok(marked.map(|value| parse_bool(value, PROPERTY_OVERLAY)).transpose()?.unwrap_or(false))
}

impl LayoutMapper {
    /// Map all visible retained roots into one synthetic layout root.
    /// `viewport` is in cells.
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
        let viewport = self.units.viewport(viewport);
        let reuse = base.as_ref().map(|base| MappingReuse::new(state, base.dirty));
        let mut root = LayoutNode::new(SYNTHETIC_LAYOUT_ROOT_ID);
        root.direction = LayoutAxis::Row;
        for id in &state.roots {
            if let Some(value) =
                state.nodes.get(id).and_then(|node| node.properties.get(PROPERTY_FIT_HEIGHT))
            {
                root.fit_height |= parse_bool(value, PROPERTY_FIT_HEIGHT)?;
            }
        }
        let mut node_count = 0;
        root.children = self.map_children(
            state,
            &state.roots,
            measurements,
            MappingContext {
                depth: 0,
                parent_axis: root.direction,
                containing: Containing::viewport(viewport),
                auto_width: AutoWidth::Content,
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
        prior: Option<(&MappingReuse, &[Rc<LayoutNode>], bool)>,
    ) -> Result<Vec<Rc<LayoutNode>>, LayoutMappingError> {
        let mut children = Vec::with_capacity(ids.len());
        for (index, id) in ids.iter().enumerate() {
            let previous = prior.and_then(|(reuse, siblings, same_context)| {
                let generation = state.nodes.get(id)?.handle.generation().get();
                let matches = |sibling: &&Rc<LayoutNode>| {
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
    ) -> Result<Rc<LayoutNode>, LayoutMappingError> {
        let id_value = id.get();
        if let Some(previous) = &previous
            && previous.same_context
            && !previous.reuse.touched.contains(&id_value)
        {
            return Ok(Rc::clone(previous.node));
        }
        if context.depth >= self.limits.max_depth {
            return Err(LayoutMappingError::limit(format!(
                "layout depth {} exceeds maximum {}",
                context.depth + 1,
                self.limits.max_depth
            )));
        }
        // The synthetic root counts too.
        let layout_node_count = (*node_count)
            .checked_add(2)
            .ok_or_else(|| LayoutMappingError::limit("layout node count overflows"))?;
        *node_count = layout_node_count - 1;
        if layout_node_count > self.limits.max_nodes {
            return Err(LayoutMappingError::limit(format!(
                "layout node count including synthetic root {} exceeds maximum {}",
                layout_node_count, self.limits.max_nodes
            )));
        }
        let retained = state.nodes.get(&id).ok_or_else(|| {
            LayoutMappingError::missing(format!("retained node {} is missing", id.get()))
        })?;
        let is_overlay = is_overlay_root(retained)?;
        // A fixed box resolves percentages against the viewport, like an overlay root.
        let is_fixed = matches!(
            retained.styles.get(STYLE_POSITION),
            Some(PropertyValue::Text(position)) if position.as_str() == "fixed"
        );
        let containing = if is_overlay || is_fixed {
            Containing::viewport(context.viewport)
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
        // The initial containing block is the viewport: an auto-height root still gives its
        // children a definite basis, so `w-[50%]` and `h-[50%]` resolve against the screen.
        let is_root = context.depth == 0 && retained.kind == NodeKind::Root;
        let containing_of = |node: &LayoutNode, containing: Containing| {
            node_containing_size(node, containing, context.auto_width).map(|own| Containing {
                width: own.width.or(containing.width.filter(|_| is_root)),
                height: own.height.or(containing.height.filter(|_| is_root)),
            })
        };
        let child_containing = containing_of(&node, containing)?;
        let child_container =
            declared_content_size(&node, containing.known())?.or(context.container);
        // Children keep their mappings while the context this node hands them is unchanged.
        let children_same_context = match (&previous, unchanged) {
            (Some(previous), None) if previous.same_context => {
                let earlier = previous.node;
                let earlier_containing =
                    if earlier.overlay || earlier.position == LayoutPosition::Fixed {
                        Containing::viewport(context.viewport)
                    } else {
                        context.containing
                    };
                earlier.direction == node.direction
                    && earlier.align == node.align
                    && AutoWidth::of(earlier) == AutoWidth::of(&node)
                    && containing_of(earlier, earlier_containing)? == child_containing
                    && declared_content_size(earlier, earlier_containing.known())?
                        .or(context.container)
                        == child_container
            }
            _ => unchanged.is_some(),
        };
        node.children = self.map_children(
            state,
            &retained.children,
            measurements,
            MappingContext {
                depth: context.depth + 1,
                parent_axis: node.direction,
                containing: child_containing,
                auto_width: AutoWidth::of(&node),
                container: child_container,
                viewport: context.viewport,
            },
            node_count,
            previous.as_ref().map(|previous| {
                (previous.reuse, (&*previous.node.children), children_same_context)
            }),
        )?;
        Ok(Rc::new(node))
    }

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
        containing: Containing,
        is_overlay: bool,
    ) -> Result<LayoutNode, LayoutMappingError> {
        let mut node = LayoutNode::new(id.get());
        if flows_by_default(retained) && !is_input(retained) {
            // The text of an element is inline until a style says otherwise.
            node.display = LayoutDisplay::Inline;
        }
        node.generation = retained.handle.generation().get();
        node.rtl = retained.resolved_rtl;
        node.content_revision =
            retained.dirty.layout_revision().max(retained.dirty.text_revision());
        let measured = self.measured_intrinsic(id, measurements, retained)?;
        node.intrinsic = measured.map(|measurement| measurement.size);
        if is_overlay {
            // Overlay content packs at the start unless the root authors `align-items`.
            node.align = LayoutAlign::Start;
        }
        let mut style_context =
            StyleResolutionContext::with_sizes(containing.size(), context.viewport);
        style_context.spacing = state.spacing_rounding(id);
        style_context.units = self.units;
        if let Some(metrics) = self.metrics() {
            style_context = style_context.with_cell_metrics(metrics);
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
            containing.axes(),
        )?;
        Self::map_calc(
            &retained.styles,
            &mut node,
            &style_context,
            containing.axes(),
            context.parent_axis,
        );
        if context.auto_width == AutoWidth::Grid {
            Self::defer_grid_calc(&retained.styles, &mut node, &style_context);
        }
        if is_input(retained) {
            let line = self.text_size(retained);
            keep_a_text_row(&mut node, self.on(StyleUnitAxis::Height, line));
        }
        // A text area's default width still fits its container.
        if wraps(retained) && node.max_width.is_none() {
            node.percent_bounds.max_width.get_or_insert(PERCENT_BASIS_POINTS_PER_HUNDRED);
        }
        if context.depth == 0
            && !is_overlay
            && (retained.kind != NodeKind::Root
                || retained.children.iter().any(|child| {
                    state.nodes.get(child).is_some_and(|node| node.kind == NodeKind::View)
                }))
            && node.has_auto_width()
        {
            // A retained root is a block-level box of the screen: an auto width (authored or
            // not) fills it, so percentages of descendants resolve against the viewport.
            node.width = LayoutLength::percent(PERCENT_BASIS_POINTS_PER_HUNDRED);
        }
        if keeps_its_size_on_the_page(state, retained, &node, context) && !is_overlay {
            node.flex_shrink = 0;
        }
        let authored = node.text.take();
        node.text =
            self.element_text(retained, authored.as_ref(), context.auto_width == AutoWidth::Block);
        if matches!(node.display, LayoutDisplay::Block | LayoutDisplay::Inline) {
            node.inline_flow = LayoutInlineFlow {
                policy: retained.resolved_flow,
                align: match retained.text_side() {
                    TextAlign::Start => LayoutTextAlign::Start,
                    TextAlign::Center => LayoutTextAlign::Center,
                    TextAlign::End | TextAlign::EndBeforeCaret => LayoutTextAlign::End,
                },
                ascii: retained.resolved_ascii,
            };
        }
        node.cell_fallback = crate::rich_media::is_cell_fallback(&retained.properties);
        if is_overlay {
            node.overlay = true;
        }
        self.map_scroll_offsets(retained, &mut node)?;
        if retained
            .properties
            .get(PROPERTY_DETACHED)
            .map(|value| parse_bool(value, PROPERTY_DETACHED))
            .transpose()?
            .unwrap_or(false)
        {
            node.display = LayoutDisplay::None;
        }
        node.scrollbar_width = self.property_dimension(
            &retained.properties,
            (PROPERTY_SCROLLBAR_WIDTH, StyleUnitAxis::Width),
            node.scrollbar_width,
        )?;
        self.map_thumb(retained, &mut node)?;
        Self::map_baseline(retained, &mut node, measured)?;
        Ok(node)
    }

    /// The text a childless element lays out: `authored` carries the policy of its own styles.
    /// `in_block` is whether its parent makes lines of its content.
    fn element_text(
        &self,
        retained: &RetainedNode,
        authored: Option<&LayoutText>,
        in_block: bool,
    ) -> Option<LayoutText> {
        let flows = flows_by_default(retained);
        if !retained.children.is_empty() || !(flows || authored.is_some()) {
            return None;
        }
        // Empty element text takes no row; an authored style keeps its line.
        let content = Self::node_text(retained)
            .filter(|content| authored.is_some() || !content.is_empty())?;
        Some(LayoutText {
            content: Arc::from(content),
            policy: match authored {
                Some(authored) if !flows => authored.policy,
                _ => {
                    let inline = retained.styles.is_empty() && retained.class_source.is_empty();
                    // The block cuts its lines itself, whatever elements they are made of.
                    let cut_by_block =
                        in_block && !inline && !authored.is_some_and(|text| text.policy.cuts());
                    let flow = retained.resolved_flow;
                    LayoutTextPolicy {
                        inline,
                        truncate: flow.truncate && !cut_by_block,
                        line_clamp: flow.line_clamp.filter(|_| !cut_by_block),
                        ..flow
                    }
                }
            },
            size: self.text_size(retained),
            measure: self.text_measure(retained),
        })
    }

    /// The offset `retained` asks for as a scroll container.
    pub(crate) fn scroll_offset(
        &self,
        retained: &RetainedNode,
    ) -> Result<LayoutScroll, LayoutMappingError> {
        let along = |name, axis| self.property_dimension(&retained.properties, (name, axis), 0);
        Ok(LayoutScroll {
            columns: along(PROPERTY_OFFSET_COLUMN, StyleUnitAxis::Width)?,
            rows: along(PROPERTY_OFFSET_ROW, StyleUnitAxis::Height)?,
        })
    }

    fn map_scroll_offsets(
        &self,
        retained: &RetainedNode,
        node: &mut LayoutNode,
    ) -> Result<(), LayoutMappingError> {
        node.scroll = self.scroll_offset(retained)?;
        node.follow_end = retained
            .properties
            .get(PROPERTY_FOLLOW_END)
            .map(|value| parse_bool(value, PROPERTY_FOLLOW_END))
            .transpose()?
            .unwrap_or(false);
        Ok(())
    }

    /// A grid item's percentage refers to its area, which only the solver knows.
    fn defer_grid_calc(
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        context: &StyleResolutionContext,
    ) {
        for (key, property, axis) in [
            (STYLE_WIDTH, crate::LayoutCalcProperty::Width, StyleUnitAxis::Width),
            (STYLE_HEIGHT, crate::LayoutCalcProperty::Height, StyleUnitAxis::Height),
        ] {
            if let Some(value) = styles.get(key) {
                Self::calc_of(node, property, value, context, axis, KnownAxes::default());
            }
        }
    }

    /// The engine places a scrollbar thumb from its container's scroll state (`scroll_thumb`).
    fn map_thumb(
        &self,
        retained: &RetainedNode,
        node: &mut LayoutNode,
    ) -> Result<(), LayoutMappingError> {
        // The rows outlive `scrollThumbFor` on a box that is no thumb any more.
        if retained.properties.contains_key(PROPERTY_THUMB_SIZE)
            && retained.properties.contains_key(PROPERTY_SCROLL_THUMB_FOR)
        {
            let rows = |key| {
                self.property_dimension(&retained.properties, (key, StyleUnitAxis::Height), 0)
            };
            let (size, top) = (rows(PROPERTY_THUMB_SIZE)?, rows(PROPERTY_THUMB_TOP)?);
            node.height = LayoutLength::Fixed(size);
            node.margin.top = i32::try_from(top).unwrap_or(i32::MAX);
        }
        Ok(())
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
            KnownAxes::BOTH,
        )
    }

    fn map_styles_for_parent_with_context(
        &self,
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        parent_axis: LayoutAxis,
        context: &StyleResolutionContext,
        containing_available: KnownAxes,
    ) -> Result<(), LayoutMappingError> {
        let mut low = StyleLowering::new(context, parent_axis, containing_available);
        for (key, value) in styles {
            let key = key.as_str();
            let handled = self.lower_placement_key(key, value, node, &mut low)?
                || self.lower_size_key(key, value, node, &mut low)?
                || self.lower_box_key(key, value, node, &mut low)?
                || Self::lower_grid_key(key, value, node, &mut low)?
                || Self::lower_alignment_key(key, value, node, &low)?
                || self.lower_scroll_key(key, value, node, &low)?;
            if !handled {
                return Err(LayoutMappingError::invalid(format!(
                    "unknown retained layout style key {key:?}"
                )));
            }
        }
        self.finish_styles(styles, node, &low);
        Ok(())
    }
}
