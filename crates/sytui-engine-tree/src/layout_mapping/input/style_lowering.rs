//! Lowers a node's style map into layout properties, one key group at a time.

use crate::{LayoutCalc, LayoutCalcProperty, LayoutContentSize, LayoutContentSizes};

use super::{
    Arc, BTreeMap, KnownAxes, LayoutAxis, LayoutInset, LayoutLength, LayoutMapper,
    LayoutMappingError, LayoutNode, LayoutOverflow, LayoutPositionInsets, LayoutText,
    LayoutTextPolicy, MarginSide, PropertyValue, STYLE_ALIGN, STYLE_ALIGN_CONTENT,
    STYLE_ALIGN_ITEMS, STYLE_ALIGN_SELF, STYLE_BORDER_BOTTOM_WIDTH,
    STYLE_BORDER_BOTTOM_WIDTH_CLASS, STYLE_BORDER_LEFT_WIDTH, STYLE_BORDER_LEFT_WIDTH_CLASS,
    STYLE_BORDER_RIGHT_WIDTH, STYLE_BORDER_RIGHT_WIDTH_CLASS, STYLE_BORDER_TOP_WIDTH,
    STYLE_BORDER_TOP_WIDTH_CLASS, STYLE_BORDER_WIDTH, STYLE_BORDER_WIDTH_CLASS, STYLE_BOTTOM,
    STYLE_COLUMN_GAP, STYLE_DIRECTION, STYLE_FLEX_BASIS, STYLE_FLEX_DIRECTION, STYLE_FLEX_GROW,
    STYLE_FLEX_SHRINK, STYLE_FLEX_WRAP, STYLE_GAP, STYLE_HEIGHT, STYLE_INSET, STYLE_INSET_BLOCK,
    STYLE_INSET_INLINE, STYLE_JUSTIFY, STYLE_JUSTIFY_CONTENT, STYLE_LEFT, STYLE_MARGIN,
    STYLE_MAX_HEIGHT, STYLE_MAX_WIDTH, STYLE_MIN_HEIGHT, STYLE_MIN_WIDTH, STYLE_OVERFLOW,
    STYLE_OVERFLOW_X, STYLE_OVERFLOW_Y, STYLE_PADDING, STYLE_PADDING_BLOCK, STYLE_PADDING_BOTTOM,
    STYLE_PADDING_INLINE, STYLE_PADDING_LEFT, STYLE_PADDING_RIGHT, STYLE_PADDING_TOP,
    STYLE_POSITION, STYLE_REVERSE, STYLE_RIGHT, STYLE_ROW_GAP, STYLE_SCROLLBAR_WIDTH, STYLE_TOP,
    STYLE_WIDTH, StyleResolutionContext, StyleUnitAxis, apply_text_policy, lowered, parse_align,
    parse_align_content, parse_align_self, parse_bool, parse_box_sizing, parse_direction,
    parse_display, parse_flex_direction, parse_flex_wrap, parse_justify, parse_overflow,
    parse_position, parse_text_align, set_margin, text_of, uniform_insets,
};

/// Style values that apply only after every key was seen, because shorthands and their
/// longhands combine in a fixed order regardless of declaration order.
pub(super) struct StyleLowering<'a> {
    context: &'a StyleResolutionContext,
    parent_axis: LayoutAxis,
    containing_available: KnownAxes,
    inset: Option<LayoutInset>,
    inset_inline: Option<LayoutInset>,
    inset_block: Option<LayoutInset>,
    top: Option<LayoutInset>,
    right: Option<LayoutInset>,
    bottom: Option<LayoutInset>,
    left: Option<LayoutInset>,
    border: Option<u32>,
    border_top: Option<u32>,
    border_right: Option<u32>,
    border_bottom: Option<u32>,
    border_left: Option<u32>,
    overflow: Option<LayoutOverflow>,
    overflow_x: Option<LayoutOverflow>,
    overflow_y: Option<LayoutOverflow>,
    gap: Option<u32>,
    row_gap: Option<u32>,
    column_gap: Option<u32>,
    policy: LayoutTextPolicy,
}

impl<'a> StyleLowering<'a> {
    pub(super) fn new(
        context: &'a StyleResolutionContext,
        parent_axis: LayoutAxis,
        containing_available: KnownAxes,
    ) -> Self {
        Self {
            context,
            parent_axis,
            containing_available,
            inset: None,
            inset_inline: None,
            inset_block: None,
            top: None,
            right: None,
            bottom: None,
            left: None,
            border: None,
            border_top: None,
            border_right: None,
            border_bottom: None,
            border_left: None,
            overflow: None,
            overflow_x: None,
            overflow_y: None,
            gap: None,
            row_gap: None,
            column_gap: None,
            policy: LayoutTextPolicy::default(),
        }
    }
}

/// Where the content size of the size property `key` is kept.
fn content_size_slot<'a>(
    sizes: &'a mut LayoutContentSizes,
    key: &str,
) -> Option<&'a mut Option<LayoutContentSize>> {
    Some(match key {
        STYLE_WIDTH => &mut sizes.width,
        STYLE_HEIGHT => &mut sizes.height,
        STYLE_MIN_WIDTH | "min-width" => &mut sizes.min_width,
        STYLE_MAX_WIDTH | "max-width" => &mut sizes.max_width,
        STYLE_MIN_HEIGHT | "min-height" => &mut sizes.min_height,
        STYLE_MAX_HEIGHT | "max-height" => &mut sizes.max_height,
        _ => return None,
    })
}

fn content_size(value: &PropertyValue) -> Option<LayoutContentSize> {
    let PropertyValue::Text(value) = value else { return None };
    match value.as_str() {
        "min-content" => Some(LayoutContentSize::Min),
        "max-content" => Some(LayoutContentSize::Max),
        "fit-content" => Some(LayoutContentSize::Fit),
        _ => None,
    }
}

impl LayoutMapper {
    fn inset_on(
        &self,
        value: &PropertyValue,
        key: &str,
        low: &StyleLowering<'_>,
        axis: StyleUnitAxis,
    ) -> Result<LayoutInset, LayoutMappingError> {
        self.inset(value, key, low.context, axis, low.containing_available)
    }

    fn cells_on(
        &self,
        value: &PropertyValue,
        key: &str,
        low: &StyleLowering<'_>,
        axis: StyleUnitAxis,
    ) -> Result<u32, LayoutMappingError> {
        self.cells(value, key, low.context, axis, low.containing_available)
    }

    pub(super) fn margin_on(
        &self,
        value: &PropertyValue,
        key: &str,
        low: &StyleLowering<'_>,
        axis: StyleUnitAxis,
    ) -> Result<MarginSide, LayoutMappingError> {
        self.margin_side(value, key, low.context, axis, low.containing_available)
    }

    /// Record every length the solver has to finish, in the order the values themselves apply.
    pub(super) fn map_calc(
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        context: &StyleResolutionContext,
        available: KnownAxes,
        parent_axis: LayoutAxis,
    ) {
        use LayoutCalcProperty as P;
        use StyleUnitAxis::{Height, Width};
        // Shorthands first: a longhand replaces what they recorded.
        for (key, value) in styles {
            let (properties, axis): (&[P], _) = match key.as_str() {
                STYLE_INSET => (&[P::Top, P::Right, P::Bottom, P::Left], Width),
                STYLE_MARGIN => {
                    (&[P::MarginTop, P::MarginRight, P::MarginBottom, P::MarginLeft], Width)
                }
                STYLE_PADDING => {
                    (&[P::PaddingTop, P::PaddingRight, P::PaddingBottom, P::PaddingLeft], Width)
                }
                STYLE_GAP => (&[P::RowGap, P::ColumnGap], Width),
                _ => continue,
            };
            for property in properties {
                Self::calc_of(node, *property, value, context, axis, available);
            }
        }
        for (key, value) in styles {
            let (properties, axis): (&[P], _) = match key.as_str() {
                STYLE_INSET_INLINE | "insetInline" => (&[P::Right, P::Left], Width),
                STYLE_INSET_BLOCK | "insetBlock" => (&[P::Top, P::Bottom], Height),
                STYLE_PADDING_INLINE | "paddingInline" => {
                    (&[P::PaddingRight, P::PaddingLeft], Width)
                }
                STYLE_PADDING_BLOCK | "paddingBlock" => {
                    (&[P::PaddingTop, P::PaddingBottom], Height)
                }
                _ => continue,
            };
            for property in properties {
                Self::calc_of(node, *property, value, context, axis, available);
            }
        }
        for (key, value) in styles {
            let (property, axis) = match key.as_str() {
                STYLE_WIDTH => (P::Width, Width),
                STYLE_HEIGHT => (P::Height, Height),
                STYLE_MIN_WIDTH | "min-width" => (P::MinWidth, Width),
                STYLE_MIN_HEIGHT | "min-height" => (P::MinHeight, Height),
                STYLE_MAX_WIDTH | "max-width" => (P::MaxWidth, Width),
                STYLE_MAX_HEIGHT | "max-height" => (P::MaxHeight, Height),
                STYLE_FLEX_BASIS | "flexBasis" => {
                    (P::FlexBasis, if parent_axis == LayoutAxis::Row { Width } else { Height })
                }
                "margin-top" => (P::MarginTop, Height),
                "margin-right" => (P::MarginRight, Width),
                "margin-bottom" => (P::MarginBottom, Height),
                "margin-left" => (P::MarginLeft, Width),
                STYLE_PADDING_TOP | "paddingTop" => (P::PaddingTop, Height),
                STYLE_PADDING_RIGHT | "paddingRight" => (P::PaddingRight, Width),
                STYLE_PADDING_BOTTOM | "paddingBottom" => (P::PaddingBottom, Height),
                STYLE_PADDING_LEFT | "paddingLeft" => (P::PaddingLeft, Width),
                STYLE_TOP => (P::Top, Height),
                STYLE_RIGHT => (P::Right, Width),
                STYLE_BOTTOM => (P::Bottom, Height),
                STYLE_LEFT => (P::Left, Width),
                STYLE_ROW_GAP | "rowGap" => (P::RowGap, Height),
                STYLE_COLUMN_GAP | "columnGap" => (P::ColumnGap, Width),
                _ => continue,
            };
            Self::calc_of(node, property, value, context, axis, available);
        }
    }

    /// Set or clear the solver's part of one property.
    pub(super) fn calc_of(
        node: &mut LayoutNode,
        property: LayoutCalcProperty,
        value: &PropertyValue,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        available: KnownAxes,
    ) {
        use LayoutCalcProperty as P;
        node.calc.retain(|calc| calc.property != property);
        let PropertyValue::Text(value) = value else { return };
        let value = value.as_str();
        if !lowered::is_lowered(value) {
            return;
        }
        // A gap is a share of the node's own box, and CSS measures vertical margins and padding
        // against the containing width: mapping knows neither, so the solver does both.
        let vertical =
            matches!(property, P::MarginTop | P::MarginBottom | P::PaddingTop | P::PaddingBottom);
        let gap = matches!(property, P::RowGap | P::ColumnGap);
        let margin =
            matches!(property, P::MarginTop | P::MarginRight | P::MarginBottom | P::MarginLeft);
        let padding =
            matches!(property, P::PaddingTop | P::PaddingRight | P::PaddingBottom | P::PaddingLeft);
        let basis = lowered::Basis::new(context, axis, available);
        // Columns of the containing width in cells of this axis.
        let scale = if vertical {
            let cell = context.cell_metrics();
            let metric = |axis| i128::from(cell.along(axis).max(1));
            (metric(StyleUnitAxis::Width), metric(StyleUnitAxis::Height))
        } else {
            (1, 1)
        };
        // Margins, padding and gaps only hold cells, so a plain percentage is the solver's too.
        let always = vertical || gap || ((margin || padding) && !available.on(axis));
        if let Some(length) =
            lowered::parse(value).and_then(|parsed| lowered::calc(&parsed, &basis, always, scale))
        {
            node.calc.push(LayoutCalc { property, length });
        }
    }

    fn bound_on(
        &self,
        value: &PropertyValue,
        key: &str,
        low: &StyleLowering<'_>,
        axis: StyleUnitAxis,
    ) -> Result<(Option<u32>, Option<u32>), LayoutMappingError> {
        self.bound(value, key, low.context, axis, low.containing_available)
    }

    fn length_on(
        &self,
        value: &PropertyValue,
        key: &str,
        low: &StyleLowering<'_>,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        let main_axis = match axis {
            StyleUnitAxis::Width => low.parent_axis == LayoutAxis::Row,
            StyleUnitAxis::Height => low.parent_axis == LayoutAxis::Column,
        };
        self.length(value, key, main_axis, low.context, low.containing_available, axis)
    }

    pub(super) fn lower_placement_key(
        &self,
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &mut StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        use StyleUnitAxis::{Height, Width};
        match key {
            STYLE_POSITION => node.position = parse_position(value)?,
            STYLE_INSET => low.inset = Some(self.inset_on(value, key, low, Width)?),
            STYLE_INSET_INLINE | "insetInline" => {
                low.inset_inline = Some(self.inset_on(value, key, low, Width)?);
            }
            STYLE_INSET_BLOCK | "insetBlock" => {
                low.inset_block = Some(self.inset_on(value, key, low, Height)?);
            }
            STYLE_TOP => low.top = Some(self.inset_on(value, key, low, Height)?),
            STYLE_RIGHT => low.right = Some(self.inset_on(value, key, low, Width)?),
            STYLE_BOTTOM => low.bottom = Some(self.inset_on(value, key, low, Height)?),
            STYLE_LEFT => low.left = Some(self.inset_on(value, key, low, Width)?),
            STYLE_DIRECTION => node.direction = parse_direction(value)?,
            STYLE_FLEX_DIRECTION | "flexDirection" => {
                let (direction, reverse) = parse_flex_direction(value)?;
                node.direction = direction;
                node.reverse = reverse;
            }
            STYLE_FLEX_WRAP | "flexWrap" => {
                let (wrap, reverse) = parse_flex_wrap(value)?;
                node.wrap = wrap;
                node.wrap_reverse = reverse;
            }
            STYLE_FLEX_GROW | "flexGrow" => node.flex_grow = Self::flex_weight(value, key)?,
            STYLE_FLEX_SHRINK | "flexShrink" => {
                node.flex_shrink = Self::flex_weight(value, key)?;
            }
            STYLE_FLEX_BASIS | "flexBasis" => {
                let axis = if low.parent_axis == LayoutAxis::Row { Width } else { Height };
                node.content_sizes.flex_basis = content_size(value);
                node.flex_basis =
                    self.flex_basis(value, key, low.context, low.containing_available, axis)?;
            }
            STYLE_GAP => low.gap = Some(self.cells_on(value, key, low, Width)?),
            STYLE_ROW_GAP | "rowGap" => low.row_gap = Some(self.cells_on(value, key, low, Height)?),
            STYLE_COLUMN_GAP | "columnGap" => {
                low.column_gap = Some(self.cells_on(value, key, low, Width)?);
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(super) fn lower_size_key(
        &self,
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &mut StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        use StyleUnitAxis::{Height, Width};
        if let Some(slot) = content_size_slot(&mut node.content_sizes, key) {
            *slot = content_size(value);
        }
        match key {
            STYLE_HEIGHT => node.height = self.length_on(value, key, low, Height)?,
            STYLE_MIN_HEIGHT | "min-height" => {
                (node.min_height, node.percent_bounds.min_height) =
                    self.bound_on(value, key, low, Height)?;
            }
            STYLE_MAX_HEIGHT | "max-height" => {
                (node.max_height, node.percent_bounds.max_height) =
                    self.bound_on(value, key, low, Height)?;
            }
            STYLE_MIN_WIDTH | "min-width" => {
                (node.min_width, node.percent_bounds.min_width) =
                    self.bound_on(value, key, low, Width)?;
            }
            STYLE_MAX_WIDTH | "max-width" => {
                (node.max_width, node.percent_bounds.max_width) =
                    self.bound_on(value, key, low, Width)?;
            }
            STYLE_OVERFLOW => low.overflow = Some(parse_overflow(value)?),
            STYLE_OVERFLOW_X | "overflowX" => low.overflow_x = Some(parse_overflow(value)?),
            STYLE_OVERFLOW_Y | "overflowY" => low.overflow_y = Some(parse_overflow(value)?),
            STYLE_SCROLLBAR_WIDTH | "scrollbar-width" => {
                node.scrollbar_width = self.on(Width, self.dimension(value, key)?);
            }
            STYLE_PADDING => {
                node.padding = uniform_insets(self.cells_on(value, key, low, Width)?);
            }
            STYLE_PADDING_TOP | "paddingTop" => {
                node.padding.top = self.cells_on(value, key, low, Height)?;
            }
            STYLE_PADDING_RIGHT | "paddingRight" => {
                node.padding.right = self.cells_on(value, key, low, Width)?;
            }
            STYLE_PADDING_BOTTOM | "paddingBottom" => {
                node.padding.bottom = self.cells_on(value, key, low, Height)?;
            }
            STYLE_PADDING_LEFT | "paddingLeft" => {
                node.padding.left = self.cells_on(value, key, low, Width)?;
            }
            STYLE_PADDING_INLINE | "paddingInline" => {
                let value = self.cells_on(value, key, low, Width)?;
                node.padding.left = value;
                node.padding.right = value;
            }
            STYLE_PADDING_BLOCK | "paddingBlock" => {
                let value = self.cells_on(value, key, low, Height)?;
                node.padding.top = value;
                node.padding.bottom = value;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(super) fn lower_box_key(
        &self,
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &mut StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        use StyleUnitAxis::{Height, Width};
        match key {
            STYLE_BORDER_WIDTH | STYLE_BORDER_WIDTH_CLASS => {
                low.border = Some(self.cells_on(value, key, low, Width)?);
            }
            STYLE_BORDER_TOP_WIDTH | STYLE_BORDER_TOP_WIDTH_CLASS => {
                low.border_top = Some(self.cells_on(value, key, low, Height)?);
            }
            STYLE_BORDER_RIGHT_WIDTH | STYLE_BORDER_RIGHT_WIDTH_CLASS => {
                low.border_right = Some(self.cells_on(value, key, low, Width)?);
            }
            STYLE_BORDER_BOTTOM_WIDTH | STYLE_BORDER_BOTTOM_WIDTH_CLASS => {
                low.border_bottom = Some(self.cells_on(value, key, low, Height)?);
            }
            STYLE_BORDER_LEFT_WIDTH | STYLE_BORDER_LEFT_WIDTH_CLASS => {
                low.border_left = Some(self.cells_on(value, key, low, Width)?);
            }
            STYLE_WIDTH => node.width = self.length_on(value, key, low, Width)?,
            STYLE_MARGIN | "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => {
                let (axis, sides): (_, &[usize]) = match key {
                    "margin-top" => (Height, &[0]),
                    "margin-right" => (Width, &[1]),
                    "margin-bottom" => (Height, &[2]),
                    "margin-left" => (Width, &[3]),
                    _ => (Width, &[0, 1, 2, 3]),
                };
                let side = self.margin_on(value, key, low, axis)?;
                for index in sides {
                    set_margin(node, *index, side);
                }
            }
            "display" => {
                let (display, inline) = parse_display(value)?;
                node.display = display;
                node.shrink_to_fit |= inline;
            }
            // The cell route draws the box elsewhere after layout has placed it.
            "translate" => node.translated = true,
            "box-sizing" => node.content_box = parse_box_sizing(value)?,
            "order" => {
                let PropertyValue::Integer(order) = value else {
                    return Err(LayoutMappingError::invalid("style \"order\" expects an integer"));
                };
                node.order = i32::try_from(*order).map_err(|_| {
                    LayoutMappingError::limit("style \"order\" is outside the 32-bit range")
                })?;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(super) fn lower_grid_key(
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &mut StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        use StyleUnitAxis::{Height, Width};
        let (context, available) = (low.context, low.containing_available);
        match key {
            "grid-template-columns" => {
                node.grid.columns = Self::template(value, key, context, Width, available)?;
            }
            "grid-template-rows" => {
                node.grid.rows = Self::template(value, key, context, Height, available)?;
            }
            "grid-auto-columns" => {
                node.grid.auto_columns =
                    Self::implicit_tracks(value, key, context, Width, available)?;
            }
            "grid-auto-rows" => {
                node.grid.auto_rows =
                    Self::implicit_tracks(value, key, context, Height, available)?;
            }
            "grid-template-areas" => node.grid.areas = lowered::parse_areas(text_of(value, key)?)?,
            "grid-auto-flow" => node.grid.flow = lowered::parse_flow(text_of(value, key)?)?,
            "grid-column-start" | "grid-column-end" | "grid-row-start" | "grid-row-end" => {
                lowered::set_line(
                    &mut node.grid_area,
                    key,
                    lowered::parse_line(text_of(value, key)?)?,
                );
            }
            "justify-items" => node.justify_items = parse_align(value)?,
            "justify-self" => node.justify_self = parse_align_self(value)?,
            key if apply_text_policy(&mut low.policy, key, value)? => {}
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(super) fn lower_alignment_key(
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        match key {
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
                    node.aspect_ratio = lowered::aspect_ratio(text_of(value, key)?, low.context)?;
                }
                STYLE_REVERSE => node.reverse = parse_bool(value, key)?,
                // Resolved with inheritance, which gives `LayoutNode::rtl`.
                crate::WRITING_DIRECTION
                | "background"
                | "border"
                // Line styles and outlines are painted only; they reserve no layout space.
                | "border-style"
                | "border-top-color"
                | "border-right-color"
                | "border-bottom-color"
                | "border-left-color"
                | "border-top-style"
                | "border-right-style"
                | "border-bottom-style"
                | "border-left-style"
                | "outline-style"
                | "outline-width"
                | "outline-offset"
                | "outline-color"
                | "caret-color"
                | "caret-shape"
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
                | "gradientRadius"
                | "gradientLengths"
                | "shadowInset"
                | "background-clip"
                | "filter"
                | "opacity"
                | "scale"
                // Painted by the stacking and visibility passes, not placed here.
                | "z-index"
                | "isolation"
                | "cursor"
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
                | "fontVariantNumeric"
                | "fontSize"
                | "fontPx"
                | "textShadow"
                | "textPolicy" => {}
                _ => return Ok(false),
            }
        Ok(true)
    }

    pub(super) fn finish_styles(
        &self,
        styles: &BTreeMap<String, PropertyValue>,
        node: &mut LayoutNode,
        pending: &StyleLowering<'_>,
    ) {
        let StyleLowering {
            inset,
            inset_inline,
            inset_block,
            top,
            right,
            bottom,
            left,
            border,
            border_top,
            border_right,
            border_bottom,
            border_left,
            overflow,
            overflow_x,
            overflow_y,
            gap,
            row_gap,
            column_gap,
            policy,
            ..
        } = *pending;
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
        node.text = policy.is_authored().then(|| LayoutText {
            content: Arc::from(""),
            policy,
            size: self.layout_size(styles),
            measure: None,
        });
        // CSS 2.2, 10.4: a minimum above the maximum wins.
        if let (Some(minimum), Some(maximum)) = (node.min_width, node.max_width) {
            node.max_width = Some(maximum.max(minimum));
        }
        if let (Some(minimum), Some(maximum)) = (node.min_height, node.max_height) {
            node.max_height = Some(maximum.max(minimum));
        }
    }
}
