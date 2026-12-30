//! Intrinsic measurement of text and other leaf content for layout.

use super::{
    BTreeMap, Basis, KnownAxes, LayoutMapper, LayoutMappingError, LayoutNode, LayoutSize,
    MEASURE_HEIGHT, MEASURE_WIDTH, MeasuredIntrinsic, NodeId, NodeKind, PropertyValue,
    RetainedNode, StyleResolutionContext, StyleUnitAxis, authored_size, display_size, line_glyph,
    lowered, measurement_token, proportional_request, text_cells, text_of,
};

/// The content width of a field nothing else sizes: HTML's default `cols` and `size`.
const FIELD_COLUMNS: u32 = 20;

fn is_inline_block(node: &RetainedNode) -> bool {
    matches!(node.styles.get("display"), Some(PropertyValue::Text(display)) if display.as_str() == "inline-block")
}

impl LayoutMapper {
    /// Cells a text cell spans in layout: the display size on the pixel route, always 1 on the
    /// cell route, which cannot draw larger glyphs and must not clip a layout sized for them.
    pub(super) fn layout_size(&self, styles: &BTreeMap<String, PropertyValue>) -> u32 {
        if self.display_fonts.is_some() { authored_size(styles) } else { 1 }
    }

    /// Cells a node's text spans in layout: 2 when the terminal draws it at twice the size.
    pub(super) fn text_size(&self, node: &RetainedNode) -> u32 {
        if node.resolved_text_scale {
            2
        } else if self.display_fonts.is_some() {
            display_size(node)
        } else {
            1
        }
    }

    /// The size of a leaf's content and its baseline, in the units of the layout.
    pub(super) fn measured_intrinsic(
        &self,
        id: NodeId,
        measurements: &BTreeMap<NodeId, LayoutSize>,
        retained: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        let measured = match measurements.get(&id).copied() {
            Some(size) => {
                self.validate_size(size, "intrinsic measurement")?;
                Some(MeasuredIntrinsic { size: self.size_on(size), baseline: None })
            }
            // Text the engine measures follows what the user typed or pasted, so a size past the
            // layout limit is cut to the limit instead of refusing the frame.
            None => self.measurement(retained)?.map(|measured| MeasuredIntrinsic {
                size: LayoutSize {
                    width: self.bound_dimension(measured.size.width),
                    height: self.bound_dimension(measured.size.height),
                },
                baseline: measured.baseline,
            }),
        };
        Ok(measured)
    }

    pub(super) fn map_baseline(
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
                let size = self.size_on(LayoutSize { width, height });
                Ok(Some(MeasuredIntrinsic { size, baseline: None }))
            }
            _ => Err(LayoutMappingError::invalid(
                "measurement width and height tokens must be supplied together",
            )),
        }
    }

    /// The face and fonts proportional text is laid out in; see [`proportional_request`]. `None`
    /// where cells draw it (one column per character).
    fn proportional_text(
        &self,
        node: &RetainedNode,
    ) -> Option<(crate::retained_render::LineStyle, crate::retained_render::ProportionalText)> {
        if node.resolved_text_scale {
            return None;
        }
        let (fonts, cell) = self.display_fonts.as_ref()?;
        let style = crate::retained_render::LineStyle::new(
            proportional_request(node, self.foreground_known)?,
            line_glyph(node, *cell),
        );
        Some((
            style,
            crate::retained_render::ProportionalText::new(
                std::rc::Rc::clone(fonts),
                *cell,
                self.foreground_known,
            )
            .in_units(self.units),
        ))
    }

    /// The width of a node's proportional text, for layout to wrap and clip by.
    pub(super) fn text_measure(&self, node: &RetainedNode) -> Option<crate::TextMeasure> {
        self.proportional_text(node).map(|(style, text)| text.measure(&style))
    }

    /// How wide the widest line of proportional `text` is, in the units of the layout.
    fn display_width(&self, node: &RetainedNode, text: &str) -> Option<u32> {
        let (style, proportional) = self.proportional_text(node)?;
        // A face the shaper refuses is also refused at paint, which then draws nothing.
        proportional.display_width(text, &style).ok()
    }

    pub(crate) fn node_text(node: &RetainedNode) -> Option<&str> {
        match node.kind {
            NodeKind::Root | NodeKind::Text => node.shown_text(),
            NodeKind::View => node.properties.get("text").and_then(|value| match value {
                PropertyValue::Text(value) => Some(value.as_str()),
                _ => None,
            }),
        }
    }

    pub(super) fn template(
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: KnownAxes,
    ) -> Result<crate::LayoutGridTemplate, LayoutMappingError> {
        lowered::parse_template(
            text_of(value, key)?,
            &Basis::new(context, axis, containing_available).lenient(),
            crate::MAX_LAYOUT_GRID_TRACKS,
        )
    }

    /// `grid-auto-rows` / `grid-auto-columns`: tracks only.
    pub(super) fn implicit_tracks(
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: KnownAxes,
    ) -> Result<Vec<crate::LayoutGridTrack>, LayoutMappingError> {
        let template = Self::template(value, key, context, axis, containing_available)?;
        if template.tracks.is_empty() || template.repeat.is_some() || !template.names.is_empty() {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} takes track sizes only"
            )));
        }
        Ok(template.tracks)
    }

    fn text_measurement(
        &self,
        node: &RetainedNode,
    ) -> Result<Option<MeasuredIntrinsic>, LayoutMappingError> {
        let Some(text) = Self::node_text(node) else { return Ok(None) };
        // A text area, and an input on a line of text, has a default width of its own, as in a
        // browser: its value never widens it.
        let has_columns = super::wraps(node) || (super::is_input(node) && is_inline_block(node));
        if text.is_empty() {
            // Input leaves still need one terminal row for their caret and padding.
            // A controlled input carries `value`; an uncontrolled one only the focus marker every input has.
            let is_input = super::is_input(node);
            // A focused empty input keeps one cell for its caret.
            let focused =
                matches!(node.properties.get("inputFocused"), Some(PropertyValue::Bool(true)));
            let columns = if has_columns { FIELD_COLUMNS } else { u32::from(is_input && focused) };
            return Ok(Some(MeasuredIntrinsic {
                size: self.size_on(LayoutSize { width: columns, height: u32::from(is_input) }),
                baseline: is_input.then(|| self.on(StyleUnitAxis::Height, 1)),
            }));
        }
        let (width, height) = text_cells(text)?;
        let width = u32::try_from(width).map_err(|_| {
            LayoutMappingError::limit("text measurement width exceeds native bounds")
        })?;
        let height = u32::try_from(height).map_err(|_| {
            LayoutMappingError::limit("text measurement height exceeds native bounds")
        })?;
        let size = self.text_size(node);
        let cells = |columns: u32| self.on(StyleUnitAxis::Width, columns);
        let width = if has_columns {
            cells(FIELD_COLUMNS)
        } else {
            self.display_width(node, text).unwrap_or_else(|| cells(width.saturating_mul(size)))
        };
        let height = self.on(StyleUnitAxis::Height, height.saturating_mul(size));
        Ok(Some(MeasuredIntrinsic {
            size: LayoutSize { width, height },
            // Text is measured in rows of its display size. The baseline is
            // therefore the first row for both single-line and multiline
            // text; opaque/non-text measurements intentionally omit it.
            baseline: Some(self.on(StyleUnitAxis::Height, size)),
        }))
    }
}
