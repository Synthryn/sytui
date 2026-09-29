use std::collections::BTreeMap;

use super::{
    lifecycle::UpdateTracker,
    model::{
        CustomCellSurface, CustomCellSurfaceInput, CustomRasterSurface, CustomRasterSurfaceInput,
        CustomSurfaceInstanceId, CustomSurfaceResourceError, contains_rect, map_graphics_error,
    },
};
use crate::{
    CustomPaintNode, CustomSurfaceRenderOutput, CustomSurfaceStyle, GraphicsBudget,
    GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource,
    PaintRect, PaintResourceKind, PaintResourceRef, PixelGeometryIdentity, RendererBackendKind,
    RendererCapabilities, RendererCapabilityEvidence, UnicodeClusterKind,
};

impl CustomCellSurface {
    /// Admit one raw cell surface behind an already registered custom node.
    ///
    /// # Errors
    ///
    /// Returns an error before changing any caller-owned state when the node,
    /// output, identity, geometry, semantic metadata, or update budget fails.
    pub(super) fn new(
        node: &CustomPaintNode,
        input: CustomCellSurfaceInput,
        tracker: UpdateTracker,
        instance: CustomSurfaceInstanceId,
    ) -> Result<Self, CustomSurfaceResourceError> {
        node.validate()?;
        validate_common(node, input.resource, input.bounds, input.damage)?;
        if input.resource.kind() != PaintResourceKind::CellSurface {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell surfaces require a cell-surface resource reference",
            ));
        }
        let visible = node.visible_bounds();
        validate_cell_output(&input.output, input.bounds, visible, input.damage)?;
        input.semantic.validate().map_err(|error| {
            CustomSurfaceResourceError::invalid(format!(
                "custom cell semantic text is invalid: {error}"
            ))
        })?;
        if input.semantic.semantic_text().is_empty() {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell semantic text must not be empty",
            ));
        }
        let mut output = input.output;
        if visible.is_none() {
            output.cells.clear();
            output.runs.clear();
            output.spans.clear();
            output.frame_hash = crate::custom_surface::fingerprint_render_output(&output);
        }
        Ok(Self {
            node: node.clone(),
            resource: input.resource,
            bounds: input.bounds,
            damage: input.damage,
            output,
            semantic: input.semantic,
            tracker,
            instance,
            previous_damage: None,
        })
    }
}

impl CustomRasterSurface {
    /// Admit one RGBA surface behind an already registered custom node.
    ///
    /// The capability is intentionally checked by [`Self::admit`], keeping
    /// validation and payload ownership independent from terminal evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, bytes, identity, metadata, geometry,
    /// or update limits fail.
    #[expect(
        clippy::too_many_arguments,
        reason = "The constructor receives the checked logical and projected raster descriptors."
    )]
    pub(super) fn new(
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        budget: GraphicsBudget,
        capability: RendererCapabilityEvidence,
        geometry: PixelGeometryIdentity,
        tracker: UpdateTracker,
        instance: CustomSurfaceInstanceId,
        device_bounds: PaintRect,
        device_damage: PaintRect,
        device_visible_bounds: Option<PaintRect>,
    ) -> Result<Self, CustomSurfaceResourceError> {
        validate_raster_input(node, &input, budget)?;
        device_bounds
            .validate()
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        device_damage
            .validate()
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        if let Some(device_visible_bounds) = device_visible_bounds {
            device_visible_bounds
                .validate()
                .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        }
        let resource = GraphicsFrameResource::from_vec_with_budget(
            input.resource,
            input.width,
            input.height,
            input.rgba,
            budget,
        )
        .map_err(map_graphics_error)?;
        let placement_id =
            if input.placement_id == 0 { input.resource.get() } else { input.placement_id };
        let placement = GraphicsFramePlacement::new(placement_id, input.resource, device_bounds)
            .with_visible_destination(device_visible_bounds)
            .with_z_index(input.z_index)
            .with_source_order(input.source_order);
        Ok(Self {
            node: node.clone(),
            resource,
            placement,
            logical_bounds: input.bounds,
            bounds: device_bounds,
            logical_damage: input.damage,
            damage: device_damage,
            semantic: input.semantic,
            tracker,
            capability,
            geometry,
            instance,
            previous_damage: None,
            previous_bounds: None,
        })
    }
}

pub(super) fn paint_contains_node(
    plan: &GraphicsFramePlan,
    node: &CustomPaintNode,
    source_order: usize,
) -> bool {
    plan.paint().is_some_and(|paint| {
        paint.events().any(|event| {
            event.is_enter()
                && event.source_order() == source_order
                && event.node().custom_paint_node().is_some_and(|candidate| candidate == node)
        })
    })
}

pub(super) fn scoped_geometry(
    plan: &GraphicsFramePlan,
    capabilities: &RendererCapabilities,
    node: &CustomPaintNode,
    source_order: usize,
) -> Result<PixelGeometryIdentity, CustomSurfaceResourceError> {
    plan.validate()?;
    let plan_geometry = plan.geometry().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires a complete plan geometry identity".to_owned(),
        )
    })?;
    if !paint_contains_node(plan, node, source_order) {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission does not match the scoped PaintIR node".to_owned(),
        ));
    }
    let pixel_geometry = plan.pixel_geometry().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires projected pixel geometry".to_owned(),
        )
    })?;
    if pixel_geometry.identity() != *plan_geometry {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission pixel projection identity is stale".to_owned(),
        ));
    }
    if !capabilities.supports(RendererBackendKind::KittyGraphics) {
        return Ok(plan_geometry.clone());
    }
    let capability_geometry = capabilities.geometry_identity().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires current capability geometry evidence".to_owned(),
        )
    })?;
    if plan_geometry != capability_geometry {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster capability and graphics plan geometry identities differ".to_owned(),
        ));
    }
    Ok(plan_geometry.clone())
}

pub(super) fn validate_raster_input(
    node: &CustomPaintNode,
    input: &CustomRasterSurfaceInput,
    budget: GraphicsBudget,
) -> Result<(), CustomSurfaceResourceError> {
    node.validate()?;
    budget.validate().map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    validate_common(node, input.resource, input.bounds, input.damage)?;
    if input.resource.kind() != PaintResourceKind::Image {
        return Err(CustomSurfaceResourceError::invalid(
            "custom raster surfaces require an image resource reference",
        ));
    }
    input.semantic.validate().map_err(|error| {
        CustomSurfaceResourceError::invalid(format!(
            "custom raster semantic text is invalid: {error}"
        ))
    })?;
    if input.semantic.semantic_text().is_empty() {
        return Err(CustomSurfaceResourceError::invalid(
            "custom raster semantic text must not be empty",
        ));
    }
    budget
        .check_resource(input.width, input.height, input.rgba.len())
        .map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    let pixels = budget
        .check_dimensions(input.width, input.height)
        .map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    let expected = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom raster RGBA byte count overflowed")
    })?;
    if input.rgba.len() != expected {
        return Err(CustomSurfaceResourceError::invalid(format!(
            "custom raster RGBA bytes {} do not match expected {expected}",
            input.rgba.len()
        )));
    }
    input.update_rate.validate()
}

pub(super) fn validate_common(
    node: &CustomPaintNode,
    resource: PaintResourceRef,
    bounds: PaintRect,
    damage: PaintRect,
) -> Result<(), CustomSurfaceResourceError> {
    bounds.validate().map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
    damage.validate().map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
    if node.bounds() != bounds {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface bounds must match its PaintIR node bounds",
        ));
    }
    if node.visible_bounds().is_some_and(|visible| !contains_rect(damage, visible))
        || !contains_rect(damage, node.damage())
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface damage must contain visible PaintIR output and declared damage",
        ));
    }
    if resource.get() == 0 || resource.generation() == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface resource identity and generation must be non-zero",
        ));
    }
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "Cell output admission checks dimensions, graphemes, continuations, and overlap atomically."
)]
pub(super) fn validate_cell_output(
    output: &CustomSurfaceRenderOutput,
    node_bounds: PaintRect,
    node_visible: Option<PaintRect>,
    damage: PaintRect,
) -> Result<(), CustomSurfaceResourceError> {
    crate::custom_surface::validate_render_output(output)
        .map_err(CustomSurfaceResourceError::from)?;
    if output.columns == 0 || output.rows == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output dimensions must be non-zero",
        ));
    }
    if u64::from(output.columns) > u64::from(crate::MAX_CUSTOM_SURFACE_DIMENSION as u32)
        || u64::from(output.rows) > u64::from(crate::MAX_CUSTOM_SURFACE_DIMENSION as u32)
    {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output dimensions exceed the native bound",
        ));
    }
    if output.frame_hash == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output frame hash must be non-zero",
        ));
    }
    if output.spans.len() > crate::MAX_CUSTOM_SURFACE_OUTPUT_SPANS
        || output.cells.len() > crate::MAX_CUSTOM_SURFACE_CELLS
        || output.runs.len() > crate::MAX_CUSTOM_SURFACE_RUNS
    {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output exceeds a bounded collection limit",
        ));
    }
    let entry_count = output.cells.len().checked_add(output.runs.len()).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom cell output count overflowed")
    })?;
    if output.spans.len() != entry_count {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output spans do not match cell and run entries",
        ));
    }
    for (span, (column, row, text, width)) in output.spans.iter().zip(
        output
            .cells
            .iter()
            .map(|cell| (cell.column, cell.row, &cell.text, cell.width))
            .chain(output.runs.iter().map(|run| (run.column, run.row, &run.text, run.width))),
    ) {
        if span.column != column || span.row != row || span.text != *text || span.width != width {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual spans do not match their entries",
            ));
        }
    }
    let profile = crate::unicode_profile(&output.profile).ok_or_else(|| {
        CustomSurfaceResourceError::invalid(
            "custom cell output uses an unsupported Unicode profile",
        )
    })?;
    let output_bounds = CellOutputBounds {
        columns: i32::try_from(output.columns).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell columns exceed coordinate range")
        })?,
        rows: i32::try_from(output.rows).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell rows exceed coordinate range")
        })?,
        profile,
        clip: output.clip,
        node_visible: node_visible.unwrap_or(node_bounds),
        damage,
    };
    validate_viewport(output_bounds, output.origin)?;
    if output.origin.column != node_bounds.x || output.origin.row != node_bounds.y {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport origin does not match surface bounds",
        ));
    }
    let mut entry_text_bytes = 0_usize;
    let mut metadata_bytes = 0_usize;
    for cell in &output.cells {
        metadata_bytes = metadata_bytes
            .checked_add(validate_output_metadata(
                cell.style.as_ref(),
                cell.semantic_owner.as_ref(),
                cell.hit_owner.as_ref(),
            )?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
            })?;
        validate_output_entry(cell.column, cell.row, cell.width, &cell.text, output_bounds, true)?;
        entry_text_bytes = entry_text_bytes.checked_add(cell.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    for run in &output.runs {
        metadata_bytes = metadata_bytes
            .checked_add(validate_output_metadata(
                run.style.as_ref(),
                run.semantic_owner.as_ref(),
                run.hit_owner.as_ref(),
            )?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
            })?;
        validate_output_entry(run.column, run.row, run.width, &run.text, output_bounds, false)?;
        entry_text_bytes = entry_text_bytes.checked_add(run.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    if entry_text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output text exceeds the native limit",
        ));
    }
    if metadata_bytes > crate::MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output metadata exceeds the native limit",
        ));
    }
    if output.malformed_text_clusters > crate::MAX_CUSTOM_SURFACE_TEXT_UNITS {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell malformed text count exceeds the native limit",
        ));
    }
    let mut occupied = BTreeMap::<i32, BTreeMap<i32, i32>>::new();
    let mut text_bytes = 0_usize;
    for span in &output.spans {
        if span.width == 0 || span.width > output.columns || span.text.is_empty() {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span has invalid width or text",
            ));
        }
        let end = span
            .column
            .checked_add(i32::try_from(span.width).map_err(|_| {
                CustomSurfaceResourceError::invalid(
                    "custom cell span width exceeds coordinate range",
                )
            })?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell span coordinate overflowed")
            })?;
        if span.column < output_bounds.clip.column
            || span.row < output_bounds.clip.row
            || end > output_bounds.clip_right()
            || span.row >= output_bounds.clip_bottom()
            || !contains_rect(
                output_bounds.node_visible,
                PaintRect::new(span.column, span.row, span.width, 1),
            )
            || !contains_rect(
                output_bounds.damage,
                PaintRect::new(span.column, span.row, span.width, 1),
            )
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span is outside output bounds",
            ));
        }
        let segmented = crate::try_segment_utf8(span.text.as_bytes(), output_bounds.profile)
            .map_err(|_| {
                CustomSurfaceResourceError::invalid("custom cell visual span text is malformed")
            })?;
        let mut measured_width = 0_u32;
        for cluster in segmented
            .clusters()
            .iter()
            .filter(|cluster| cluster.kind != UnicodeClusterKind::HardBreak)
        {
            let width = u32::try_from(cluster.width).map_err(|_| {
                CustomSurfaceResourceError::invalid("custom cell span width overflowed")
            })?;
            measured_width = measured_width.checked_add(width).ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell span width overflowed")
            })?;
        }
        if measured_width != span.width
            || segmented
                .clusters()
                .iter()
                .any(|cluster| cluster.kind == UnicodeClusterKind::HardBreak)
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span continuation metadata is inconsistent",
            ));
        }
        text_bytes = text_bytes.checked_add(span.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
        if text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
            return Err(CustomSurfaceResourceError::limit(
                "custom cell output text exceeds the native limit",
            ));
        }
        let row_intervals = occupied.entry(span.row).or_default();
        if row_intervals
            .range(..=span.column)
            .next_back()
            .is_some_and(|(_, previous_end)| *previous_end > span.column)
            || row_intervals.range(span.column..).next().is_some_and(|(start, _)| *start < end)
        {
            return Err(CustomSurfaceResourceError::invalid("custom cell visual spans overlap"));
        }
        row_intervals.insert(span.column, end);
    }
    let total_text_bytes = entry_text_bytes
        .checked_add(text_bytes)
        .ok_or_else(|| CustomSurfaceResourceError::invalid("custom cell output text overflowed"))?;
    if total_text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell aggregate text exceeds the native limit",
        ));
    }
    let expected_hash = crate::custom_surface::fingerprint_render_output(output);
    if output.frame_hash != expected_hash {
        return Err(CustomSurfaceResourceError::invalid("custom cell output frame hash is stale"));
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct CellOutputBounds {
    columns: i32,
    rows: i32,
    profile: crate::UnicodeProfile,
    clip: crate::CustomSurfaceRect,
    node_visible: PaintRect,
    damage: PaintRect,
}

impl CellOutputBounds {
    fn clip_right(self) -> i32 {
        self.clip
            .column
            .checked_add(i32::try_from(self.clip.width).unwrap_or(i32::MAX))
            .unwrap_or(i32::MAX)
    }

    fn clip_bottom(self) -> i32 {
        self.clip
            .row
            .checked_add(i32::try_from(self.clip.height).unwrap_or(i32::MAX))
            .unwrap_or(i32::MAX)
    }
}

fn validate_viewport(
    output: CellOutputBounds,
    origin: crate::CustomSurfacePoint,
) -> Result<(), CustomSurfaceResourceError> {
    if output.clip.column < 0
        || output.clip.row < 0
        || output.clip.width > u32::try_from(output.columns).unwrap_or(0)
        || output.clip.height > u32::try_from(output.rows).unwrap_or(0)
        || output.clip_right() > output.columns
        || output.clip_bottom() > output.rows
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport clip is outside its viewport",
        ));
    }
    if origin.column.unsigned_abs() > crate::MAX_CUSTOM_SURFACE_DIMENSION as u32
        || origin.row.unsigned_abs() > crate::MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport origin is outside the native coordinate bound",
        ));
    }
    Ok(())
}

fn validate_output_entry(
    column: i32,
    row: i32,
    width: u32,
    text: &str,
    bounds: CellOutputBounds,
    one_grapheme: bool,
) -> Result<(), CustomSurfaceResourceError> {
    if width == 0
        || (one_grapheme && width > 2)
        || (!one_grapheme && u32::try_from(bounds.columns).is_ok_and(|columns| width > columns))
        || text.is_empty()
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry has invalid width or text",
        ));
    }
    let end = column
        .checked_add(i32::try_from(width).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell output width exceeds coordinate range")
        })?)
        .ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output coordinate overflowed")
        })?;
    if column < bounds.clip.column
        || row < bounds.clip.row
        || row >= bounds.clip_bottom()
        || end > bounds.clip_right()
        || !contains_rect(bounds.node_visible, PaintRect::new(column, row, width, 1))
        || !contains_rect(bounds.damage, PaintRect::new(column, row, width, 1))
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry is outside its bounds",
        ));
    }
    let segmented = crate::try_segment_utf8(text.as_bytes(), bounds.profile).map_err(|_| {
        CustomSurfaceResourceError::invalid("custom cell output entry text is malformed")
    })?;
    if segmented.clusters().is_empty()
        || segmented.clusters().iter().any(|cluster| {
            cluster.kind == UnicodeClusterKind::HardBreak
                || cluster.kind == UnicodeClusterKind::Control
        })
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry contains non-display text",
        ));
    }
    if one_grapheme && segmented.clusters().len() != 1 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output cell must contain one grapheme",
        ));
    }
    let mut measured_width = 0_u32;
    for cluster in segmented.clusters() {
        let width = u32::try_from(cluster.width).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell output width overflowed")
        })?;
        measured_width = measured_width.checked_add(width).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output width overflowed")
        })?;
    }
    if measured_width != width {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output continuation metadata is inconsistent",
        ));
    }
    Ok(())
}

fn validate_output_metadata(
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<usize, CustomSurfaceResourceError> {
    crate::custom_surface::validate_metadata(style, semantic_owner, hit_owner)
        .map_err(CustomSurfaceResourceError::from)?;
    let mut bytes = 0_usize;
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        if owner.is_empty()
            || owner.len() > 128
            || !owner.bytes().enumerate().all(|(index, byte)| {
                (index == 0 && (byte.is_ascii_alphanumeric() || byte == b'@'))
                    || (index > 0
                        && (byte.is_ascii_alphanumeric()
                            || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')))
            })
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output owner is not a bounded identifier",
            ));
        }
        bytes = bytes.checked_add(owner.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    let Some(style) = style else { return Ok(bytes) };
    if style.attributes.len() > 5 {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output style attributes exceed the native limit",
        ));
    }
    let mut attributes = [false; 5];
    for attribute in &style.attributes {
        let index = match attribute.as_str() {
            "bold" => 0,
            "dim" => 1,
            "inverse" => 2,
            "italic" => 3,
            "underline" => 4,
            _ => {
                return Err(CustomSurfaceResourceError::invalid(
                    "custom cell output style attribute is unsupported",
                ));
            }
        };
        if attributes[index] {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output style attributes must be unique",
            ));
        }
        attributes[index] = true;
        bytes = bytes.checked_add(attribute.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    for color in [style.foreground.as_deref(), style.background.as_deref()].into_iter().flatten() {
        if color.is_empty() || color.len() > 128 || color.chars().any(char::is_control) {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output color is not bounded",
            ));
        }
        bytes = bytes.checked_add(color.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    Ok(bytes)
}

pub(super) fn ensure_same_owner(
    current: &CustomPaintNode,
    requested: &CustomPaintNode,
) -> Result<(), CustomSurfaceResourceError> {
    if current.id() != requested.id()
        || current.authority() != requested.authority()
        || current.registration() != requested.registration()
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface replacement changes PaintIR ownership",
        ));
    }
    Ok(())
}
