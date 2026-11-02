//! Renderer plan construction and lowering passes.

use super::{
    CellAlpha, CellArtifact, CellFallbackReason, CellNodeArtifact, CellOperation,
    MAX_RENDERER_FALLBACKS, MAX_RENDERER_NODE_RESULTS, MAX_RENDERER_PLACEMENT_COMMANDS,
    MAX_RENDERER_RESOURCE_REQUESTS, RendererBackendError, RendererBackendKind, RendererBackendPlan,
    RendererCapabilities, RendererCapabilityFeature, RendererCapabilityVector, RendererFallback,
    RendererFallbackReason, RendererInput, RendererNodeOutcome, RendererNodeResult,
    RendererPlacementCommand, RendererResourceClass, RendererResourceRequest, RendererSelection,
    RendererUnsupportedReason,
};
use crate::cell_lowering::{
    CellLoweredNode, CellLoweredOperation, CellLoweringError, CellLoweringErrorKind,
    CellOmissionReason,
};
use crate::style_ir::CellOpacityFallback;
use crate::{GraphicsFramePlacement, PaintIR, PixelGeometryIdentity};

/// Backend planning interface implemented by engine and test backends.
pub trait RendererBackend {
    /// Return the backend requested by this implementation.
    fn kind(&self) -> RendererBackendKind;

    /// Build one immutable cell-plus-graphics plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the canonical paint or retained graphics input
    /// violates the bounded backend contract.
    fn plan(&self, input: &RendererInput<'_>) -> Result<RendererBackendPlan, RendererBackendError> {
        plan_renderer_backend(self.kind(), input)
    }
}

/// Native cell backend.
#[derive(Clone, Copy, Debug, Default)]
pub struct CellBackend;

impl RendererBackend for CellBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::Cell
    }
}

/// Kitty Graphics Protocol backend boundary.
#[derive(Clone, Copy, Debug, Default)]
pub struct KittyGraphicsBackend;

impl RendererBackend for KittyGraphicsBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::KittyGraphics
    }
}

/// Static media backend boundary.
#[derive(Clone, Copy, Debug, Default)]
pub struct MediaBackend;

impl RendererBackend for MediaBackend {
    fn kind(&self) -> RendererBackendKind {
        RendererBackendKind::Media
    }
}

/// Deterministic fake backend used to inspect the neutral contract.
#[derive(Clone, Copy, Debug)]
pub struct FakeRendererBackend {
    kind: RendererBackendKind,
}

impl FakeRendererBackend {
    /// Construct a fake backend for one of the bounded artifact kinds.
    #[must_use]
    pub const fn new(kind: RendererBackendKind) -> Self {
        Self { kind }
    }
}

impl RendererBackend for FakeRendererBackend {
    fn kind(&self) -> RendererBackendKind {
        self.kind
    }
}

/// Build one renderer-neutral backend plan.
///
/// Planning only borrows `PaintIR`, so a backend cannot mutate canonical scene
/// semantics. Cell output is always retained; optional graphics commands are
/// added only when current capability evidence and immutable graphics data
/// admit them.
///
/// # Errors
///
/// Returns an error when the canonical paint or retained graphics input is
/// invalid, stale, or exceeds the bounded backend contract.
#[expect(
    clippy::too_many_lines,
    reason = "One pass keeps cell, graphics, fallback, and budget decisions atomic."
)]
pub fn plan_renderer_backend(
    requested: RendererBackendKind,
    input: &RendererInput<'_>,
) -> Result<RendererBackendPlan, RendererBackendError> {
    validate_input(input)?;
    let cell = lower_cell_artifact(input.paint)?;
    let selection = input.graphics.fallback_error().map_or_else(
        || select_backend(requested, input.capabilities, input.graphics.geometry()),
        |_| {
            if requested == RendererBackendKind::Cell {
                RendererSelection::Native(RendererBackendKind::Cell)
            } else {
                RendererSelection::Fallback {
                    requested,
                    selected: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::GraphicsPlanFallback,
                }
            }
        },
    );
    let mut node_results = cell
        .nodes()
        .iter()
        .map(|node| RendererNodeResult {
            source_order: node.source_order(),
            kind: node.kind(),
            outcome: match node.operation() {
                CellOperation::Omitted { reason } => {
                    RendererNodeOutcome::Unsupported { reason: unsupported_reason(*reason) }
                }
                CellOperation::NativeCell { .. }
                | CellOperation::NativeText { .. }
                | CellOperation::Solid { .. }
                | CellOperation::GradientSolid { .. }
                | CellOperation::HardShadow { .. }
                | CellOperation::CustomFallback { .. }
                | CellOperation::Clip { .. }
                | CellOperation::Structural => RendererNodeOutcome::Cell,
            },
        })
        .collect::<Vec<_>>();

    let mut resource_requests = Vec::new();
    for node in cell.nodes() {
        let resource = match node.operation() {
            CellOperation::NativeCell { resource } | CellOperation::NativeText { resource, .. } => {
                Some(*resource)
            }
            CellOperation::Solid { .. }
            | CellOperation::GradientSolid { .. }
            | CellOperation::HardShadow { .. }
            | CellOperation::CustomFallback { .. }
            | CellOperation::Clip { .. }
            | CellOperation::Structural
            | CellOperation::Omitted { .. } => None,
        };
        if let Some(resource) = resource {
            push_resource_request(
                &mut resource_requests,
                RendererResourceRequest {
                    resource,
                    class: RendererResourceClass::Cell,
                    dimensions: None,
                },
            )?;
        }
    }

    let mut placement_commands = Vec::new();
    let mut fallbacks = Vec::new();
    if let RendererSelection::Fallback { requested, selected, reason } = selection {
        fallbacks.push(RendererFallback {
            source_order: None,
            node_kind: None,
            from: requested,
            target: selected,
            reason,
        });
    }
    if requested != RendererBackendKind::Cell
        && input.graphics.is_cell_only_fallback()
        && !fallbacks.iter().any(|fallback| fallback.source_order().is_none())
    {
        fallbacks.push(RendererFallback {
            source_order: None,
            node_kind: None,
            from: requested,
            target: RendererBackendKind::Cell,
            reason: RendererFallbackReason::GraphicsPlanFallback,
        });
    }

    if selection.selected() != RendererBackendKind::Cell {
        lower_graphics(
            input,
            selection.selected(),
            &mut resource_requests,
            &mut placement_commands,
            &mut node_results,
            &mut fallbacks,
        )?;
    }

    if node_results.len() > MAX_RENDERER_NODE_RESULTS
        || resource_requests.len() > MAX_RENDERER_RESOURCE_REQUESTS
        || placement_commands.len() > MAX_RENDERER_PLACEMENT_COMMANDS
        || fallbacks.len() > MAX_RENDERER_FALLBACKS
    {
        return Err(RendererBackendError::limit(
            "renderer backend plan exceeds a bounded collection limit",
        ));
    }
    let plan = RendererBackendPlan {
        revision: input.graphics.revision(),
        paint_identity: paint_identity(input.paint),
        budget: input.graphics.budget(),
        geometry: input.graphics.geometry().cloned(),
        cell_only_fallback: input.graphics.fallback_error().cloned(),
        selection,
        cell,
        resource_requests,
        placement_commands,
        node_results,
        fallbacks,
    };
    plan.validate()?;
    Ok(plan)
}

pub(crate) fn paint_identity(paint: &PaintIR) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in paint.serialize_debug().bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn validate_input(input: &RendererInput<'_>) -> Result<(), RendererBackendError> {
    input.paint.validate().map_err(|error| RendererBackendError::invalid(error.to_string()))?;
    input.graphics.validate().map_err(RendererBackendError::from)?;
    if let Some(graphics_paint) = input.graphics.paint() {
        if graphics_paint != input.paint {
            return Err(RendererBackendError::stale(
                "graphics frame paint does not match backend input paint",
            ));
        }
    }
    Ok(())
}

fn select_backend(
    requested: RendererBackendKind,
    capabilities: &RendererCapabilities,
    graphics_identity: Option<&PixelGeometryIdentity>,
) -> RendererSelection {
    if !requested.requires_capability() {
        return RendererSelection::Native(requested);
    }
    if let Some(reason) = geometry_identity_failure(capabilities, graphics_identity) {
        return RendererSelection::Fallback {
            requested,
            selected: RendererBackendKind::Cell,
            reason,
        };
    }
    if capabilities.supports(requested) {
        if requested == RendererBackendKind::KittyGraphics {
            if let Some(reason) = kitty_profile_failure(capabilities) {
                return RendererSelection::Fallback {
                    requested,
                    selected: RendererBackendKind::Cell,
                    reason,
                };
            }
        }
        return RendererSelection::Native(requested);
    }
    let reason = match capabilities.evidence(requested) {
        Some(evidence) if !evidence.is_current(capabilities.session_generation()) => {
            RendererFallbackReason::StaleCapability
        }
        Some(evidence) if evidence.state().is_unknown() => {
            RendererFallbackReason::CapabilityUnknown
        }
        Some(_) | None => RendererFallbackReason::CapabilityUnsupported,
    };
    RendererSelection::Fallback { requested, selected: RendererBackendKind::Cell, reason }
}

fn kitty_profile_failure(capabilities: &RendererCapabilities) -> Option<RendererFallbackReason> {
    for feature in [
        RendererCapabilityFeature::RgbaFormat,
        RendererCapabilityFeature::Transfer,
        RendererCapabilityFeature::Resource,
        RendererCapabilityFeature::Placement,
    ] {
        let evidence = capabilities.kitty_profile().evidence(feature);
        if evidence.enables_for(capabilities.session_generation()) {
            continue;
        }
        return Some(if !evidence.is_current(capabilities.session_generation()) {
            RendererFallbackReason::StaleCapability
        } else if evidence.state().is_unknown() {
            RendererFallbackReason::CapabilityUnknown
        } else {
            RendererFallbackReason::CapabilityUnsupported
        });
    }
    None
}

fn geometry_identity_failure(
    capabilities: &RendererCapabilities,
    graphics: Option<&PixelGeometryIdentity>,
) -> Option<RendererFallbackReason> {
    let (Some(capability), Some(graphics)) = (capabilities.geometry_identity(), graphics) else {
        return Some(RendererFallbackReason::MissingGeometry);
    };
    let capability_generation = capability.generation();
    let graphics_generation = graphics.generation();
    if capability_generation.session() != capabilities.session_generation() {
        return Some(RendererFallbackReason::StaleSession);
    }
    if capability_generation.session() != graphics_generation.session() {
        return Some(RendererFallbackReason::StaleSession);
    }
    if capability_generation.route() != graphics_generation.route() {
        return Some(RendererFallbackReason::StaleRoute);
    }
    if capability_generation.resize() != graphics_generation.resize() {
        return Some(RendererFallbackReason::StaleResize);
    }
    (capability != graphics).then_some(RendererFallbackReason::StaleGeometry)
}

fn lower_cell_artifact(paint: &PaintIR) -> Result<CellArtifact, RendererBackendError> {
    let lowered =
        crate::cell_lowering::lower_paint(paint).map_err(|error| map_cell_error(&error))?;
    let nodes = lowered.nodes().iter().map(cell_node_artifact).collect::<Vec<_>>();
    let paint_order = lowered.ordered_nodes().map(CellLoweredNode::source_order).collect();
    let artifact = CellArtifact { nodes, paint_order };
    artifact.validate()?;
    Ok(artifact)
}

fn cell_node_artifact(node: &CellLoweredNode) -> CellNodeArtifact {
    let operation = match node.operation() {
        CellLoweredOperation::NativeCell { surface } => {
            CellOperation::NativeCell { resource: surface.resource }
        }
        CellLoweredOperation::NativeText { surface, text } => {
            CellOperation::NativeText { resource: surface.resource, policy: text.policy() }
        }
        CellLoweredOperation::Solid { color, opacity, radius } => {
            CellOperation::Solid { color: *color, alpha: cell_alpha(*opacity), radius: *radius }
        }
        CellLoweredOperation::GradientSolid { color, opacity } => {
            CellOperation::GradientSolid { color: *color, alpha: cell_alpha(*opacity) }
        }
        CellLoweredOperation::HardShadow { offset, color, opacity } => CellOperation::HardShadow {
            offset: *offset,
            color: *color,
            alpha: cell_alpha(*opacity),
        },
        CellLoweredOperation::CustomFallback { fallback } => {
            CellOperation::CustomFallback { fallback: fallback.clone() }
        }
        CellLoweredOperation::Clip { rounded } => CellOperation::Clip { rounded: *rounded },
        CellLoweredOperation::Structural => CellOperation::Structural,
        CellLoweredOperation::Omitted { reason } => {
            CellOperation::Omitted { reason: cell_fallback_reason(*reason) }
        }
    };
    CellNodeArtifact {
        source_order: node.source_order(),
        kind: node.kind(),
        bounds: node.bounds(),
        stacking: node.stacking(),
        clip: node.clip(),
        visible: node.visible(),
        operation,
    }
}

fn lower_graphics(
    input: &RendererInput<'_>,
    selected: RendererBackendKind,
    resource_requests: &mut Vec<RendererResourceRequest>,
    placement_commands: &mut Vec<RendererPlacementCommand>,
    node_results: &mut [RendererNodeResult],
    fallbacks: &mut Vec<RendererFallback>,
) -> Result<(), RendererBackendError> {
    let profile = if selected == RendererBackendKind::KittyGraphics {
        input.capabilities.kitty_profile()
    } else {
        RendererCapabilityVector::supported(input.capabilities.session_generation())
    };
    let session_generation = input.capabilities.session_generation();
    let cleanup_supported =
        profile.supports(RendererCapabilityFeature::Cleanup, session_generation);
    let visible_placements =
        input.graphics.placements().iter().filter(|placement| placement.is_visible()).count();
    let mut admitted_visible = 0_usize;
    for placement in input.graphics.placements() {
        let source_order = placement.source_order();
        let Some(node) = node_results.iter_mut().find(|node| node.source_order == source_order)
        else {
            continue;
        };
        let admitted = input.graphics.admits_placement_source_order(source_order);
        if !admitted {
            retire_placement(*placement, cleanup_supported, placement_commands)?;
            if !matches!(node.outcome, RendererNodeOutcome::Unsupported { .. }) {
                node.outcome = RendererNodeOutcome::Fallback {
                    target: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::PromotionFallback,
                };
                fallbacks.push(RendererFallback {
                    source_order: Some(source_order),
                    node_kind: Some(node.kind),
                    from: selected,
                    target: RendererBackendKind::Cell,
                    reason: RendererFallbackReason::PromotionFallback,
                });
            }
            continue;
        }
        if !placement.is_visible() {
            retire_placement(*placement, cleanup_supported, placement_commands)?;
            continue;
        }
        let geometry = input.graphics.geometry();
        let offset_required = geometry.is_none_or(|identity| {
            let cell = identity.cell_dimensions();
            let destination = placement.visible_destination().unwrap_or(placement.destination());
            destination.x.rem_euclid(i32::try_from(cell.width()).unwrap_or(i32::MAX)) != 0
                || destination.y.rem_euclid(i32::try_from(cell.height()).unwrap_or(i32::MAX)) != 0
        });
        let feature_missing = (visible_placements > 1
            && admitted_visible > 0
            && !profile.supports(RendererCapabilityFeature::StaticComposition, session_generation))
            || !profile.supports(RendererCapabilityFeature::Cleanup, session_generation)
            || (placement
                .visible_destination()
                .is_some_and(|visible| visible != placement.destination())
                && !profile.supports(RendererCapabilityFeature::Crop, session_generation))
            || (offset_required
                && !profile.supports(RendererCapabilityFeature::Offset, session_generation))
            || (placement.z_index() != 0
                && !profile.supports(RendererCapabilityFeature::ZOrder, session_generation))
            || !profile.supports(RendererCapabilityFeature::TextCoexistence, session_generation)
            || !cleanup_supported;
        if feature_missing {
            retire_placement(*placement, cleanup_supported, placement_commands)?;
            node.outcome = RendererNodeOutcome::Fallback {
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            };
            fallbacks.push(RendererFallback {
                source_order: Some(source_order),
                node_kind: Some(node.kind),
                from: selected,
                target: RendererBackendKind::Cell,
                reason: RendererFallbackReason::PromotionFallback,
            });
            continue;
        }
        let resource = input
            .graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .ok_or_else(|| {
                RendererBackendError::stale(
                    "graphics placement resource disappeared during lowering",
                )
            })?;
        push_resource_request(
            resource_requests,
            RendererResourceRequest {
                resource: resource.resource(),
                class: RendererResourceClass::Graphics,
                dimensions: Some((resource.width(), resource.height())),
            },
        )?;
        placement_commands.push(RendererPlacementCommand::Place { placement: *placement });
        node.outcome = RendererNodeOutcome::Graphics;
        admitted_visible = admitted_visible.saturating_add(1);
    }
    Ok(())
}

fn retire_placement(
    placement: GraphicsFramePlacement,
    cleanup_supported: bool,
    placement_commands: &mut Vec<RendererPlacementCommand>,
) -> Result<(), RendererBackendError> {
    if !cleanup_supported {
        return Err(RendererBackendError::invalid(
            "renderer placement fallback requires current Cleanup capability support",
        ));
    }
    placement_commands.push(RendererPlacementCommand::Retire {
        id: placement.id(),
        resource: placement.resource(),
        source_order: placement.source_order(),
    });
    Ok(())
}

fn push_resource_request(
    requests: &mut Vec<RendererResourceRequest>,
    request: RendererResourceRequest,
) -> Result<(), RendererBackendError> {
    if requests.iter().any(|current| *current == request) {
        return Ok(());
    }
    if requests.len() >= MAX_RENDERER_RESOURCE_REQUESTS {
        return Err(RendererBackendError::limit("renderer resource requests exceed their bound"));
    }
    requests.push(request);
    Ok(())
}

fn map_cell_error(error: &CellLoweringError) -> RendererBackendError {
    let message = error.message().to_owned();
    match error.kind() {
        CellLoweringErrorKind::LimitExceeded => RendererBackendError::limit(message),
        CellLoweringErrorKind::InvalidInput
        | CellLoweringErrorKind::PaintOrder
        | CellLoweringErrorKind::MissingResource => RendererBackendError::cell_lowering(message),
    }
}

fn cell_alpha(opacity: CellOpacityFallback) -> CellAlpha {
    match opacity {
        CellOpacityFallback::Opaque => CellAlpha::Opaque,
        CellOpacityFallback::Preblend(value) => CellAlpha::Preblend(value),
    }
}

fn cell_fallback_reason(reason: CellOmissionReason) -> CellFallbackReason {
    match reason {
        CellOmissionReason::CustomPaint => CellFallbackReason::CustomPaint,
        CellOmissionReason::Image => CellFallbackReason::Image,
        CellOmissionReason::BlurredShadow => CellFallbackReason::BlurredShadow,
        CellOmissionReason::Transform => CellFallbackReason::Transform,
        CellOmissionReason::Opacity => CellFallbackReason::Opacity,
        CellOmissionReason::EmptyClip => CellFallbackReason::EmptyClip,
        CellOmissionReason::ProtectedNativeText => CellFallbackReason::ProtectedNativeText,
        CellOmissionReason::RoundedStroke => CellFallbackReason::RoundedStroke,
    }
}

fn unsupported_reason(reason: CellFallbackReason) -> RendererUnsupportedReason {
    match reason {
        CellFallbackReason::CustomPaint => RendererUnsupportedReason::CustomPaint,
        CellFallbackReason::Image => RendererUnsupportedReason::Image,
        CellFallbackReason::BlurredShadow => RendererUnsupportedReason::BlurredShadow,
        CellFallbackReason::Transform => RendererUnsupportedReason::Transform,
        CellFallbackReason::Opacity => RendererUnsupportedReason::Opacity,
        CellFallbackReason::EmptyClip => RendererUnsupportedReason::EmptyClip,
        CellFallbackReason::ProtectedNativeText => RendererUnsupportedReason::ProtectedNativeText,
        CellFallbackReason::RoundedStroke => RendererUnsupportedReason::RoundedStroke,
    }
}
