use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_protocol::ClipRect;

use super::bridge::KittyFrameBridge;
use super::model::{
    DEFAULT_KITTY_NEAR_VISIBLE_CELLS, KittyFrameGeometry, KittyFramePlacement, KittyFramePlan,
    KittyFrameResource, MAX_KITTY_ENCODED_BYTES, MAX_KITTY_FRAME_OUTPUT_BYTES,
};
use crate::kitty_crop::{KittyCropRequest, KittyCropResult, KittyPixelGeometry, lower_crop};
use crate::kitty_delete::KittyDeletePlan;
use crate::{
    GraphicsDimensions, GraphicsResourceKey, KittyCommand, KittyFormat, KittyFrameEnvelope,
    KittyFramingError, KittyGraphicsCapabilities, KittyStaticFeature, TerminalImageResidency,
    TerminalImageResidencyKey, TerminalPlacement, TerminalPlacementGeometry,
    TerminalTextGeometryCapabilities, TransferMedia,
};

/// Stable classifications for frame-plan lowering failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyFramePlanErrorKind {
    /// The neutral plan is malformed.
    InvalidInput,
    /// A terminal or Kitty bound rejected the plan.
    LimitExceeded,
    /// The frame references stale session or resource generation data.
    StaleGeneration,
    /// Crop, geometry, or command arithmetic failed.
    Geometry,
    /// Transfer framing failed.
    Framing,
}

/// Error returned while lowering a neutral plan to Kitty bytes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFramePlanError {
    kind: KittyFramePlanErrorKind,
    message: String,
}

impl KittyFramePlanError {
    pub(super) fn new(kind: KittyFramePlanErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> KittyFramePlanErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for KittyFramePlanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for KittyFramePlanError {}

impl From<KittyFramingError> for KittyFramePlanError {
    fn from(error: KittyFramingError) -> Self {
        Self::new(KittyFramePlanErrorKind::Framing, error.to_string())
    }
}

pub(super) fn validate_plan(plan: &KittyFramePlan) -> Result<(), KittyFramePlanError> {
    if plan.geometry.session_generation == 0
        || plan.geometry.route_generation.is_empty()
        || plan.geometry.route_generation.len() > 64
        || plan.geometry.route_generation.bytes().any(|byte| byte.is_ascii_control())
        || plan.geometry.columns == 0
        || plan.geometry.rows == 0
        || plan.geometry.cell_width == 0
        || plan.geometry.cell_height == 0
        || plan.geometry.window_width == 0
        || plan.geometry.window_height == 0
    {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::InvalidInput,
            "Kitty frame geometry witness is invalid",
        ));
    }
    if plan.resources.len() > crate::MAX_GRAPHICS_RESOURCE_COUNT
        || plan.placements.len() > crate::MAX_TERMINAL_PLACEMENTS
    {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame plan exceeds its bounded resource or placement limit",
        ));
    }
    let mut resource_ids = std::collections::BTreeSet::new();
    let mut resource_bytes = 0_usize;
    for resource in &plan.resources {
        if resource.id == 0 || resource.generation == 0 || !resource_ids.insert(resource.id) {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame resource identities must be non-zero and unique",
            ));
        }
        let pixels = u64::from(resource.width)
            .checked_mul(u64::from(resource.height))
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::Geometry,
                    "Kitty frame resource byte count overflowed",
                )
            })?;
        if resource.width == 0
            || resource.height == 0
            || pixels
                > u64::try_from(crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES).unwrap_or(u64::MAX)
            || pixels != u64::try_from(resource.rgba.len()).unwrap_or(u64::MAX)
        {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame resource RGBA bytes do not match its dimensions",
            ));
        }
        resource_bytes = resource_bytes.checked_add(resource.rgba.len()).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame resource byte accounting overflowed",
            )
        })?;
    }
    if resource_bytes > crate::MAX_GRAPHICS_RESOURCE_BYTES {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame aggregate resource bytes exceed the terminal resource bound",
        ));
    }
    let mut placement_ids = std::collections::BTreeSet::new();
    for placement in &plan.placements {
        if placement.id == 0 || !placement_ids.insert(placement.id) {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame placement identities must be non-zero and unique",
            ));
        }
        placement.destination.validate().map_err(|_| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty frame destination is empty",
            )
        })?;
        validate_visible_destination(plan, placement)?;
    }
    Ok(())
}

pub(super) fn preflight_output_budget(
    bridge: &KittyFrameBridge,
    cell_bytes: &[u8],
    plan: &KittyFramePlan,
    maximum_output: usize,
    maximum_encoded_bytes: usize,
) -> Result<(), KittyFramePlanError> {
    let maximum_output = bounded_output_budget(maximum_output);
    // Base64 plus APC framing is bounded below by the raw payload and below
    // the conservative two-byte-per-input estimate. Account for command
    // headers before any resource bytes are cloned into a terminal ledger.
    let mut estimate =
        if bridge.last_cell_bytes.as_deref() == Some(cell_bytes) { 0 } else { cell_bytes.len() };
    let resident_resource_keys = plan.resident_resource_keys();
    for resource in &plan.resources {
        if !resident_resource_keys.contains(&(resource.id, resource.generation)) {
            continue;
        }
        let confirmed = bridge
            .resource_keys
            .get(&(resource.id, resource.generation))
            .and_then(|key| {
                bridge.images.lookup(TerminalImageResidencyKey::new(*key, KittyFormat::Rgba)).ok()
            })
            .is_some_and(TerminalImageResidency::is_confirmed);
        if confirmed {
            continue;
        }
        let encoded = resource
            .rgba
            .len()
            .checked_mul(2)
            .and_then(|bytes| bytes.checked_add(128))
            .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame output byte estimate overflowed",
            )
        })?;
        check_encoded_budget(encoded, maximum_encoded_bytes)?;
        estimate = estimate.checked_add(encoded).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame output byte estimate overflowed",
            )
        })?;
    }
    let visible_placements =
        plan.placements.iter().filter(|placement| placement.visible_destination.is_some()).count();
    let same_route = bridge
        .generation
        .as_ref()
        .is_some_and(|generation| generation.1 == plan.geometry.route_generation);
    let stale_session = bridge
        .generation
        .as_ref()
        .is_some_and(|generation| same_route && plan.geometry.session_generation > generation.0);
    let placement_cleanup = if stale_session {
        bridge.placement_tokens.len()
    } else if same_route {
        // Count the retained placement set as cleanup work. A same-id
        // geometry or image change may require delete-then-create lowering;
        // overestimating here keeps the candidate within its output budget
        // before any bridge state is mutated.
        bridge.placement_tokens.len()
    } else {
        0
    };
    let image_cleanup = if stale_session {
        bridge.images.len()
    } else if same_route {
        bridge
            .images
            .residencies()
            .filter(|image| {
                !resident_resource_keys.iter().any(|pair| {
                    bridge
                        .resource_keys
                        .get(pair)
                        .is_some_and(|resource| *resource == image.resource())
                })
            })
            .count()
    } else {
        0
    };
    let placement_bytes = visible_placements
        .checked_add(placement_cleanup)
        .and_then(|count| count.checked_add(image_cleanup))
        .and_then(|count| count.checked_mul(512))
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame placement byte estimate overflowed",
            )
        })?;
    estimate = estimate.checked_add(placement_bytes).ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame output byte estimate overflowed",
        )
    })?;
    if estimate > maximum_output {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame output exceeds the terminal output budget",
        ));
    }
    Ok(())
}

pub(super) fn validate_encoded_budget(maximum: usize) -> Result<(), KittyFramePlanError> {
    if maximum == 0 || maximum > MAX_KITTY_ENCODED_BYTES {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            format!(
                "Kitty encoded graphics budget {maximum} exceeds maximum {MAX_KITTY_ENCODED_BYTES}"
            ),
        ));
    }
    Ok(())
}

pub(super) fn check_encoded_budget(
    bytes: usize,
    maximum: usize,
) -> Result<(), KittyFramePlanError> {
    if bytes > maximum {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            format!("Kitty encoded graphics bytes {bytes} exceed maximum {maximum}"),
        ));
    }
    Ok(())
}

/// Keep one cell of overscan around the terminal viewport. This admits the
/// next virtualized item without retaining an unbounded offscreen list.
pub(super) fn resident_resource_keys(plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
    let window = ClipRect::new(0, 0, plan.geometry.window_width, plan.geometry.window_height);
    plan.placements
        .iter()
        .filter_map(|placement| {
            if placement.visible_destination.is_some()
                || (placement.destination.intersect(window).is_none()
                    && intersects_near_window(placement.destination, &plan.geometry))
            {
                Some((placement.resource_id, placement.resource_generation))
            } else {
                None
            }
        })
        .collect()
}

fn intersects_near_window(destination: ClipRect, geometry: &KittyFrameGeometry) -> bool {
    let margin_x =
        i64::from(geometry.cell_width).saturating_mul(i64::from(DEFAULT_KITTY_NEAR_VISIBLE_CELLS));
    let margin_y =
        i64::from(geometry.cell_height).saturating_mul(i64::from(DEFAULT_KITTY_NEAR_VISIBLE_CELLS));
    let left = -margin_x;
    let top = -margin_y;
    let right = i64::from(geometry.window_width).saturating_add(margin_x);
    let bottom = i64::from(geometry.window_height).saturating_add(margin_y);
    let destination_left = i64::from(destination.x);
    let destination_top = i64::from(destination.y);
    let destination_right = destination_left.saturating_add(i64::from(destination.width));
    let destination_bottom = destination_top.saturating_add(i64::from(destination.height));
    destination_left < right
        && destination_right > left
        && destination_top < bottom
        && destination_bottom > top
}

pub(super) fn preflight_cleanup_budget(
    cell_bytes: &[u8],
    bridge: &KittyFrameBridge,
    maximum_output: usize,
) -> Result<(), KittyFramePlanError> {
    let identities =
        bridge.placement_tokens.len().checked_add(bridge.images.len()).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup byte estimate overflowed",
            )
        })?;
    let cells =
        if bridge.last_cell_bytes.as_deref() == Some(cell_bytes) { 0 } else { cell_bytes.len() };
    let estimate = identities
        .checked_mul(512)
        .and_then(|bytes| bytes.checked_add(cells))
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup byte estimate overflowed",
            )
        })?;
    if estimate > maximum_output {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty cleanup exceeds the terminal output budget",
        ));
    }
    Ok(())
}

fn contains_rect(destination: ClipRect, visible: ClipRect) -> bool {
    let Some(destination_right) = destination.right() else { return false };
    let Some(destination_bottom) = destination.bottom() else { return false };
    let Some(visible_right) = visible.right() else { return false };
    let Some(visible_bottom) = visible.bottom() else { return false };
    visible.x >= destination.x
        && visible.y >= destination.y
        && visible_right <= destination_right
        && visible_bottom <= destination_bottom
}

pub(super) fn resource_identity(resource: GraphicsResourceKey) -> (u64, u64) {
    (resource.id().get(), resource.generation())
}

fn validate_visible_destination(
    plan: &KittyFramePlan,
    placement: &KittyFramePlacement,
) -> Result<(), KittyFramePlanError> {
    let Some(visible) = placement.visible_destination else {
        return Ok(());
    };
    visible.validate().map_err(|_| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame visible destination is empty",
        )
    })?;
    if !contains_rect(placement.destination, visible) {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame visible destination is outside its destination",
        ));
    }
    if !contains_window(plan.geometry.window_width, plan.geometry.window_height, visible) {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame visible destination is outside the terminal window",
        ));
    }
    Ok(())
}

fn contains_window(width: u32, height: u32, visible: ClipRect) -> bool {
    let Some(right) = visible.right() else { return false };
    let Some(bottom) = visible.bottom() else { return false };
    visible.x >= 0 && visible.y >= 0 && right <= i64::from(width) && bottom <= i64::from(height)
}

pub(super) fn absolute_cursor_position(
    footprint: TerminalPlacementGeometry,
) -> Result<Vec<u8>, KittyFramePlanError> {
    if footprint.x < 0 || footprint.y < 0 {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty visible placement does not have an absolute terminal origin",
        ));
    }
    let column = u64::try_from(footprint.x)
        .ok()
        .and_then(|column| column.checked_add(1))
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement column exceeds the terminal coordinate range",
            )
        })?;
    let row =
        u64::try_from(footprint.y).ok().and_then(|row| row.checked_add(1)).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement row exceeds the terminal coordinate range",
            )
        })?;
    let column = column.to_string();
    let row = row.to_string();
    let mut bytes = Vec::with_capacity(3 + row.len() + column.len());
    bytes.extend_from_slice(b"\x1b[");
    bytes.extend_from_slice(row.as_bytes());
    bytes.push(b';');
    bytes.extend_from_slice(column.as_bytes());
    bytes.push(b'H');
    Ok(bytes)
}

pub(super) fn ensure_output_budget(
    envelope: &KittyFrameEnvelope,
    maximum_output: usize,
    message: &'static str,
) -> Result<(), KittyFramePlanError> {
    if envelope.len() > bounded_output_budget(maximum_output) {
        return Err(KittyFramePlanError::new(KittyFramePlanErrorKind::LimitExceeded, message));
    }
    Ok(())
}

pub(super) fn bounded_output_budget(maximum_output: usize) -> usize {
    if maximum_output == usize::MAX { MAX_KITTY_FRAME_OUTPUT_BYTES } else { maximum_output }
}

pub(super) fn failure_cleanup_commands(
    source: &KittyFrameBridge,
    candidate: &KittyFrameBridge,
) -> Result<Vec<KittyCommand>, KittyFramePlanError> {
    let mut placements = BTreeMap::<(u32, u32), TerminalPlacement>::new();
    let mut images = BTreeMap::<u32, TerminalImageResidency>::new();
    for bridge in [source, candidate] {
        for placement in bridge.placement_tokens.values().copied() {
            placements
                .entry((placement.image_id().get(), placement.id().get()))
                .or_insert(placement);
        }
        for image in bridge.images.residencies() {
            images.entry(image.image_id().get()).or_insert(image);
        }
    }
    let mut commands = Vec::with_capacity(placements.len().saturating_add(images.len()));
    for placement in placements.into_values() {
        let plan = KittyDeletePlan::for_placement(placement).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        let command = plan.commands().next().cloned().ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement cleanup plan is empty",
            )
        })?;
        commands.push(command);
    }
    for image in images.into_values() {
        let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        let command = plan.commands().next().cloned().ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty image cleanup plan is empty",
            )
        })?;
        commands.push(command);
    }
    Ok(commands)
}

pub(super) fn supports_in_place_update(
    plan: &KittyFramePlan,
    graphics: &KittyGraphicsCapabilities,
) -> bool {
    graphics.generation.session() == plan.geometry.session_generation
        && graphics.generation.route() == plan.geometry.route_generation
        && graphics.composition.supports(crate::CompositionFeature::InteractivePlacement)
        && graphics.transfer.session_generation == plan.geometry.session_generation
        && (graphics.transfer.supports(TransferMedia::Direct)
            || graphics.transfer.supports(TransferMedia::Chunked))
}

pub(super) fn proof_matches(
    plan: &KittyFramePlan,
    geometry: Option<&TerminalTextGeometryCapabilities>,
    graphics: Option<&KittyGraphicsCapabilities>,
) -> bool {
    let Some(geometry) = geometry else { return false };
    let Some(graphics) = graphics else { return false };
    geometry_matches(plan, geometry)
        && graphics_matches(plan, graphics)
        && geometry.supports_compositing()
        && graphics.supports_media()
        && graphics.encoding.supports_encoding(crate::GraphicsEncoding::RawRgba)
        && static_profile_matches(plan, geometry, graphics)
}

fn static_profile_matches(
    plan: &KittyFramePlan,
    geometry: &TerminalTextGeometryCapabilities,
    graphics: &KittyGraphicsCapabilities,
) -> bool {
    let profile = &graphics.static_profile;
    let generation = &graphics.generation;
    if !profile.supports_base(generation)
        || !profile.supports(KittyStaticFeature::Cleanup, generation)
    {
        return false;
    }
    let visible = plan
        .placements
        .iter()
        .filter(|placement| placement.visible_destination.is_some())
        .collect::<Vec<_>>();
    if visible.is_empty() {
        return true;
    }
    if !profile.supports(KittyStaticFeature::TextCoexistence, generation) {
        return false;
    }
    if visible.len() > 1 && !profile.supports(KittyStaticFeature::StaticComposition, generation) {
        return false;
    }
    visible.iter().all(|placement| {
        (!placement_requires_crop(placement)
            || profile.supports(KittyStaticFeature::Crop, generation))
            && (!placement_requires_offset(placement, geometry)
                || profile.supports(KittyStaticFeature::Offset, generation))
            && (placement.z_index == 0 || profile.supports(KittyStaticFeature::ZOrder, generation))
    })
}

fn placement_requires_crop(placement: &KittyFramePlacement) -> bool {
    placement.crop.is_some()
        || placement.visible_destination.is_some_and(|visible| visible != placement.destination)
}

fn placement_requires_offset(
    placement: &KittyFramePlacement,
    geometry: &TerminalTextGeometryCapabilities,
) -> bool {
    let Some(cell) = geometry.cell_dimensions() else { return true };
    let Some(visible) = placement.visible_destination else { return false };
    visible.x.rem_euclid(i32::try_from(cell.width).unwrap_or(i32::MAX)) != 0
        || visible.y.rem_euclid(i32::try_from(cell.height).unwrap_or(i32::MAX)) != 0
}

pub(super) fn lower_plan_placement(
    plan: &KittyFramePlan,
    placement: &KittyFramePlacement,
    resource: &KittyFrameResource,
    geometry: &TerminalTextGeometryCapabilities,
) -> Result<KittyCropResult, KittyFramePlanError> {
    let visible = placement.visible_destination.ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame placement is not visible",
        )
    })?;
    let pixel = KittyPixelGeometry::new(placement.destination, geometry_rect_cell(geometry))
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .with_resolved_visibility(Some(visible))
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .with_generation(plan.geometry.session_generation);
    let request = KittyCropRequest::new(
        GraphicsDimensions { width: resource.width, height: resource.height },
        pixel,
    );
    let request = if let Some(crop) = placement.crop { request.with_crop(crop) } else { request };
    lower_crop(&request)
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty frame placement has no visible crop",
            )
        })
}

fn geometry_matches(
    plan: &KittyFramePlan,
    capabilities: &TerminalTextGeometryCapabilities,
) -> bool {
    capabilities.session_generation() == plan.geometry.session_generation
        && capabilities.cell_dimensions().is_some_and(|cell| {
            cell.width == plan.geometry.cell_width && cell.height == plan.geometry.cell_height
        })
        && capabilities.observed.window_pixels.is_some_and(|window| {
            window.width == plan.geometry.window_width
                && window.height == plan.geometry.window_height
        })
}

fn graphics_matches(plan: &KittyFramePlan, capabilities: &KittyGraphicsCapabilities) -> bool {
    capabilities.generation.session() == plan.geometry.session_generation
        && capabilities.generation.route() == plan.geometry.route_generation
        && capabilities.transfer.session_generation == plan.geometry.session_generation
        && (capabilities.transfer.supports(TransferMedia::Direct)
            || capabilities.transfer.supports(TransferMedia::Chunked))
}

fn geometry_rect_cell(capabilities: &TerminalTextGeometryCapabilities) -> crate::CellDimensions {
    capabilities.observed.cell_dimensions.unwrap_or(crate::CellDimensions::new(0, 0))
}
