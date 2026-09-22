//! Native ownership for capability-gated RGBA pixel surfaces.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, atomic::AtomicU64};

#[cfg(feature = "napi")]
use napi::bindgen_prelude::{ExternalRef, Uint8Array};
#[cfg(feature = "napi")]
use napi_derive::napi;
#[cfg(not(feature = "napi"))]
type Uint8Array = Vec<u8>;
#[cfg(not(feature = "napi"))]
type ExternalRef<T> = T;
use sytui_engine::{
    GraphicsBudget, GraphicsFrameResource, LayoutResult, LayoutViewport, MAX_RGBA_SURFACE_BYTES,
    MAX_RGBA_SURFACE_DIMENSION, PaintResourceRef, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness,
    RendererBackendKind, RendererCapabilities, RendererCapabilityEvidence,
    RendererCapabilityVector,
};
use sytui_terminal::{KittyFrameGeometry, KittyGraphicsCapabilities, KittyStaticFeature};

use crate::{BindingError, BindingResult};

const CONTRACT_ID: &str = "sytui.pixel-surface";
const REVISION: &str = "0.1";
const FORMAT: &str = "rgba8";
const PROFILE: &str = "kitty";
const STATE_SUPPORTED: &str = "supported";
const MAX_DIMENSION: u32 = MAX_RGBA_SURFACE_DIMENSION;
const MAX_BYTES: usize = MAX_RGBA_SURFACE_BYTES;
const MAX_SEMANTIC_BYTES: usize = 16_384;
const MAX_SOURCE_ORDER: u64 = 65_536;
const MAX_UPDATE_RATE: u64 = 60;
const MAX_REPLAY_TOMBSTONES: usize = 256;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceResource {
    pub id: f64,
    pub generation: f64,
}

#[derive(Debug, Clone, Copy)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceSemantic {
    pub display_text: Option<String>,
    pub semantic_text: String,
    pub copy_text: Option<String>,
    pub search_text: Option<String>,
}

#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceRequest {
    pub contract_id: String,
    pub revision: String,
    pub id: String,
    pub resource: NativePixelSurfaceResource,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub rgba: Uint8Array,
    pub bounds: NativePixelSurfaceRect,
    pub damage: NativePixelSurfaceRect,
    pub source_order: f64,
    pub placement_id: f64,
    pub z_index: i32,
    pub semantic: NativePixelSurfaceSemantic,
    pub update_rate: f64,
    pub frame: f64,
    pub profile: String,
    pub state: String,
    pub session_generation: String,
    pub route_generation: String,
    pub resize_generation: String,
    pub columns: u32,
    pub rows: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub window_width: u32,
    pub window_height: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceRaster {
    pub kind: String,
    pub resource: NativePixelSurfaceResource,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bounds: NativePixelSurfaceRect,
    pub damage: NativePixelSurfaceRect,
    pub profile: String,
    pub state: String,
    pub session_generation: String,
    pub route_generation: String,
    pub resize_generation: String,
    pub columns: u32,
    pub rows: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub window_width: u32,
    pub window_height: u32,
}

/// Opaque native ownership data retained inside a N-API external.
#[derive(Debug)]
pub struct NativePixelSurfaceReceipt {
    session_id: u64,
    token: u64,
    kind: ReceiptKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ReceiptKind {
    Surface,
    Cleanup,
}

pub struct NativePixelSurfaceAdmission {
    pub receipt: NativePixelSurfaceReceipt,
    pub output: NativePixelSurfaceRaster,
}

#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceAdmissionOutput {
    pub receipt: ExternalRef<NativePixelSurfaceReceipt>,
    pub output: NativePixelSurfaceRaster,
}

#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceCapability {
    pub profile: String,
    pub state: String,
    pub session_generation: String,
    pub route_generation: String,
    pub resize_generation: String,
    pub columns: u32,
    pub rows: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub window_width: u32,
    pub window_height: u32,
}

#[cfg_attr(feature = "napi", napi(object))]
pub struct NativePixelSurfaceSwapAcknowledgement {
    pub prepared: bool,
    pub committed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SurfaceState {
    Active,
    Prepared,
}

#[derive(Debug)]
struct SurfaceEntry {
    id: String,
    resource: GraphicsFrameResource,
    authority: PixelGeometryIdentity,
    frame: u64,
    state: SurfaceState,
    prepared_for: Option<SurfaceOwner>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SurfaceOwner {
    token: u64,
    resource: PaintResourceRef,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PixelSurfaceAuthority {
    geometry: KittyFrameGeometry,
    identity: PixelGeometryIdentity,
    capabilities: RendererCapabilities,
}

#[derive(Debug)]
struct PixelSurfaceState {
    next_token: u64,
    resident_bytes: usize,
    authority_epoch: u64,
    outstanding_authority_operations: BTreeSet<u64>,
    authority: Option<PixelSurfaceAuthority>,
    entries: BTreeMap<u64, SurfaceEntry>,
    cleanup_tombstones: VecDeque<(u64, u64)>,
}

/// Session-owned ledger for native pixel resources and two-phase replacement.
#[derive(Clone, Debug)]
pub(crate) struct PixelSurfaceLedger {
    session_id: u64,
    state: Arc<Mutex<PixelSurfaceState>>,
    #[cfg(test)]
    fail_next_clear: Arc<AtomicBool>,
}

impl PixelSurfaceLedger {
    pub(crate) fn new(session_id: u64) -> Self {
        Self {
            session_id,
            state: Arc::new(Mutex::new(PixelSurfaceState {
                next_token: 1,
                resident_bytes: 0,
                authority_epoch: 0,
                outstanding_authority_operations: BTreeSet::new(),
                authority: None,
                entries: BTreeMap::new(),
                cleanup_tombstones: VecDeque::new(),
            })),
            #[cfg(test)]
            fail_next_clear: Arc::new(AtomicBool::new(false)),
        }
    }

    #[cfg(test)]
    pub(crate) fn fail_next_clear(&self) {
        self.fail_next_clear.store(true, Ordering::Release);
    }

    pub(crate) fn capability(&self) -> BindingResult<NativePixelSurfaceCapability> {
        let state = self.lock_state()?;
        let authority = state.authority.as_ref().ok_or_else(|| {
            BindingError::unsupported(
                "pixel surface requires current composited Kitty and observed geometry evidence",
            )
        })?;
        Ok(capability(&authority.geometry))
    }

    pub(crate) fn invalidate_authority(&self, count: usize) -> BindingResult<u64> {
        let count = u64::try_from(count).map_err(|_| {
            BindingError::invalid_state("pixel surface authority epoch count was exhausted")
        })?;
        if count == 0 {
            return Err(BindingError::invalid_input(
                "pixel surface authority invalidation count must be positive",
            ));
        }
        let mut state = self.lock_state()?;
        let first = state.authority_epoch.checked_add(1).ok_or_else(|| {
            BindingError::invalid_state("pixel surface authority epoch was exhausted")
        })?;
        let last = state.authority_epoch.checked_add(count).ok_or_else(|| {
            BindingError::invalid_state("pixel surface authority epoch was exhausted")
        })?;
        state.authority_epoch = last;
        state.outstanding_authority_operations.extend(first..=last);
        state.authority = None;
        Ok(first)
    }

    pub(crate) fn clear_authority(&self) -> BindingResult<()> {
        self.lock_state()?.authority = None;
        Ok(())
    }

    pub(crate) fn complete_authority_operation(
        &self,
        epoch: u64,
        authority: Option<(KittyFrameGeometry, KittyGraphicsCapabilities)>,
    ) -> BindingResult<bool> {
        // Optional graphics evidence must fail closed without taking down the cell session.
        let authority = authority.and_then(|(geometry, graphics)| {
            PixelSurfaceAuthority::try_from(geometry, graphics).ok()
        });
        let mut state = self.lock_state()?;
        if !state.outstanding_authority_operations.remove(&epoch) {
            return Err(BindingError::invalid_state(
                "pixel surface authority operation was stale or already completed",
            ));
        }
        if !state.outstanding_authority_operations.is_empty() {
            return Ok(false);
        }
        state.authority = authority;
        Ok(true)
    }

    #[cfg(test)]
    pub(crate) fn update_authority(
        &self,
        geometry: Option<KittyFrameGeometry>,
    ) -> BindingResult<()> {
        let epoch = self.invalidate_authority(1)?;
        let authority = geometry.map(|geometry| {
            let generation = sytui_terminal::ProbeGeneration::new(
                geometry.session_generation,
                geometry.route_generation.clone(),
            )
            .unwrap_or_else(|_| unreachable!("test geometry generation"));
            let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
                sytui_terminal::CapabilityEvidence::Supported,
                sytui_terminal::CapabilityEvidenceSource::ProbeReply,
                sytui_terminal::CapabilityConfidence::Confirmed,
                generation.session(),
                1,
            );
            let mut graphics = KittyGraphicsCapabilities::supported(
                generation.clone(),
                sytui_terminal::TransferRouteEvidence::new(
                    sytui_terminal::TransferRoute::Local,
                    evidence,
                ),
            );
            graphics.encoding =
                sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
            graphics.static_profile = KittyStaticFeature::ALL.into_iter().fold(
                sytui_terminal::KittyStaticProfile::unknown(generation),
                |profile, feature| profile.with_evidence(feature, evidence),
            );
            (geometry, graphics)
        });
        let _ = self.complete_authority_operation(epoch, authority)?;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn authority_epoch_for_test(&self) -> BindingResult<u64> {
        Ok(self.lock_state()?.authority_epoch)
    }

    #[cfg(test)]
    pub(crate) fn outstanding_authority_operations_for_test(&self) -> BindingResult<usize> {
        Ok(self.lock_state()?.outstanding_authority_operations.len())
    }

    pub(crate) const fn max_resident_bytes(&self) -> u32 {
        MAX_BYTES as u32
    }

    pub(crate) fn next_session_id() -> u64 {
        NEXT_SESSION_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) fn admit(
        &self,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        let mut state = self.lock_state()?;
        let authority = current_authority(&state)?;
        validate_request(&request, authority)?;
        let authority_identity = authority.identity.clone();
        let reference = resource_reference(&request)?;
        let resource = admit_resource(&request, reference)?;
        let bytes = resource.byte_len();
        let frame = bounded_number(request.frame, 0, u64::MAX, "pixel surface frame")?;
        ensure_capacity(state.resident_bytes, bytes)?;
        let token = next_token(&mut state)?;
        state.resident_bytes += bytes;
        state.entries.insert(
            token,
            SurfaceEntry {
                id: request.id.clone(),
                resource,
                authority: authority_identity,
                frame,
                state: SurfaceState::Active,
                prepared_for: None,
            },
        );
        Ok(NativePixelSurfaceAdmission {
            receipt: self.receipt(token, ReceiptKind::Surface),
            output: raster(&request),
        })
    }

    pub(crate) fn prepare_replace(
        &self,
        current: &NativePixelSurfaceReceipt,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        let mut state = self.lock_state()?;
        let authority = current_authority(&state)?;
        validate_request(&request, authority)?;
        if current.session_id != self.session_id || current.kind != ReceiptKind::Surface {
            return Err(BindingError::invalid_state(
                "pixel surface replacement receipt belonged to another session",
            ));
        }
        let current_entry = state.entries.get(&current.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement owner was not found")
        })?;
        if current_entry.state != SurfaceState::Active {
            return Err(BindingError::invalid_state("pixel surface replacement owner was stale"));
        }
        if current_entry.authority != authority.identity {
            return Err(BindingError::invalid_state(
                "pixel surface replacement owner capability was stale",
            ));
        }
        let authority_identity = authority.identity.clone();
        let requested_resource = resource_reference(&request)?;
        let current_resource = current_entry.resource.resource();
        let frame = bounded_number(request.frame, 0, u64::MAX, "pixel surface frame")?;
        if request.id != current_entry.id
            || requested_resource.get() != current_resource.get()
            || requested_resource.generation() <= current_resource.generation()
            || frame < current_entry.frame
        {
            return Err(BindingError::invalid_state(
                "pixel surface replacement generation was stale",
            ));
        }
        let resource = admit_resource(&request, requested_resource)?;
        let owner = SurfaceOwner { token: current.token, resource: current_resource };
        let bytes = resource.byte_len();
        ensure_capacity(state.resident_bytes, bytes)?;
        let token = next_token(&mut state)?;
        state.resident_bytes += bytes;
        state.entries.insert(
            token,
            SurfaceEntry {
                id: request.id.clone(),
                resource,
                authority: authority_identity,
                frame,
                state: SurfaceState::Prepared,
                prepared_for: Some(owner),
            },
        );
        Ok(NativePixelSurfaceAdmission {
            receipt: self.receipt(token, ReceiptKind::Surface),
            output: raster(&request),
        })
    }

    pub(crate) fn commit_replace(
        &self,
        current: &NativePixelSurfaceReceipt,
        replacement: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceSwapAcknowledgement> {
        let mut state = self.lock_state()?;
        if current.session_id != self.session_id
            || replacement.session_id != self.session_id
            || current.kind != ReceiptKind::Surface
            || replacement.kind != ReceiptKind::Surface
        {
            return Err(BindingError::invalid_state(
                "pixel surface replacement receipt belonged to another session",
            ));
        }
        if current.token == replacement.token {
            return Err(BindingError::invalid_state(
                "pixel surface replacement receipt was reused",
            ));
        }
        let authority = state.authority.as_ref().ok_or_else(|| {
            BindingError::unsupported(
                "pixel surface replacement requires current composited Kitty evidence",
            )
        })?;
        let current_entry = state.entries.get(&current.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement owner was not found")
        })?;
        if current_entry.state != SurfaceState::Active {
            return Err(BindingError::invalid_state("pixel surface replacement owner was stale"));
        }
        if current_entry.authority != authority.identity {
            return Err(BindingError::invalid_state(
                "pixel surface replacement owner capability was stale",
            ));
        }
        let current_owner =
            SurfaceOwner { token: current.token, resource: current_entry.resource.resource() };
        let replacement_entry = state.entries.get(&replacement.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement candidate was not prepared")
        })?;
        if replacement_entry.state != SurfaceState::Prepared
            || replacement_entry.prepared_for != Some(current_owner)
            || replacement_entry.authority != authority.identity
        {
            return Err(BindingError::invalid_state(
                "pixel surface replacement candidate belonged to another owner",
            ));
        }
        let resident_bytes =
            state.resident_bytes.checked_sub(current_entry.resource.byte_len()).ok_or_else(
                || BindingError::internal("pixel surface resident-byte accounting underflowed"),
            )?;
        state.entries.remove(&current.token);
        let replacement_entry = state
            .entries
            .get_mut(&replacement.token)
            .ok_or_else(|| BindingError::internal("pixel surface replacement candidate changed"))?;
        replacement_entry.state = SurfaceState::Active;
        replacement_entry.prepared_for = None;
        state.resident_bytes = resident_bytes;
        Ok(NativePixelSurfaceSwapAcknowledgement { prepared: true, committed: true })
    }

    pub(crate) fn cleanup(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceReceipt> {
        let mut state = self.lock_state()?;
        if receipt.session_id != self.session_id || receipt.kind != ReceiptKind::Surface {
            return Err(BindingError::invalid_state(
                "pixel surface cleanup receipt belonged to another session",
            ));
        }
        if let Some((_, token)) = state
            .cleanup_tombstones
            .iter()
            .find(|(surface_token, _)| *surface_token == receipt.token)
        {
            return Ok(self.receipt(*token, ReceiptKind::Cleanup));
        }
        let entry = state.entries.get(&receipt.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface cleanup owner was not found")
        })?;
        if entry.state != SurfaceState::Active {
            return Err(BindingError::invalid_state("pixel surface cleanup owner was not active"));
        }
        let resident_bytes = state
            .resident_bytes
            .checked_sub(entry.resource.byte_len())
            .ok_or_else(|| BindingError::internal("pixel surface cleanup residency underflowed"))?;
        let cleanup_token = next_token(&mut state)?;
        state.entries.remove(&receipt.token);
        state.resident_bytes = resident_bytes;
        if state.cleanup_tombstones.len() == MAX_REPLAY_TOMBSTONES {
            state.cleanup_tombstones.pop_front();
        }
        state.cleanup_tombstones.push_back((receipt.token, cleanup_token));
        Ok(self.receipt(cleanup_token, ReceiptKind::Cleanup))
    }

    pub(crate) fn abort(&self, receipt: &NativePixelSurfaceReceipt) -> BindingResult<()> {
        let mut state = self.lock_state()?;
        if receipt.session_id != self.session_id || receipt.kind != ReceiptKind::Surface {
            return Err(BindingError::invalid_state(
                "pixel surface rollback receipt belonged to another session",
            ));
        }
        let entry = state.entries.get(&receipt.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface rollback owner was not found")
        })?;
        if entry.state != SurfaceState::Prepared {
            return Err(BindingError::invalid_state(
                "pixel surface rollback owner was not prepared",
            ));
        }
        let entry = state
            .entries
            .remove(&receipt.token)
            .ok_or_else(|| BindingError::internal("pixel surface rollback owner changed"))?;
        state.resident_bytes =
            state.resident_bytes.checked_sub(entry.resource.byte_len()).ok_or_else(|| {
                BindingError::internal("pixel surface rollback residency underflowed")
            })?;
        Ok(())
    }

    pub(crate) fn clear(&self) -> BindingResult<()> {
        #[cfg(test)]
        if self.fail_next_clear.swap(false, Ordering::AcqRel) {
            return Err(BindingError::internal("injected pixel surface cleanup failure"));
        }
        let mut state = self.lock_state()?;
        state.resident_bytes = 0;
        state.authority = None;
        state.outstanding_authority_operations.clear();
        state.entries.clear();
        state.cleanup_tombstones.clear();
        Ok(())
    }

    fn receipt(&self, token: u64, kind: ReceiptKind) -> NativePixelSurfaceReceipt {
        NativePixelSurfaceReceipt { session_id: self.session_id, token, kind }
    }

    fn lock_state(&self) -> BindingResult<std::sync::MutexGuard<'_, PixelSurfaceState>> {
        self.state
            .lock()
            .map_err(|_| BindingError::internal("pixel surface native ledger lock is poisoned"))
    }
}

impl PixelSurfaceAuthority {
    fn try_from(
        geometry: KittyFrameGeometry,
        graphics: KittyGraphicsCapabilities,
    ) -> BindingResult<Self> {
        let generation = sytui_terminal::ProbeGeneration::new(
            geometry.session_generation,
            geometry.route_generation.clone(),
        )
        .map_err(|error| {
            BindingError::invalid_state(format!(
                "pixel surface capability generation was invalid: {error}"
            ))
        })?;
        if graphics.generation != generation
            || !graphics.supports_rgba()
            || !graphics.supports_direct_transfer()
            || !KittyStaticFeature::ALL
                .into_iter()
                .all(|feature| graphics.supports_static_feature(feature))
        {
            return Err(BindingError::unsupported(
                "pixel surface requires current per-feature Kitty evidence",
            ));
        }
        let viewport =
            LayoutViewport { columns: u32::from(geometry.columns), rows: u32::from(geometry.rows) };
        let pixel_generation = PixelGeometryGeneration::new(
            geometry.session_generation,
            geometry.route_generation.clone(),
            geometry.resize_generation,
        )
        .map_err(|error| {
            BindingError::invalid_state(format!(
                "pixel surface capability generation was invalid: {error}"
            ))
        })?;
        let cell = PixelDimensions::try_new(geometry.cell_width, geometry.cell_height).map_err(
            |error| {
                BindingError::invalid_state(format!(
                    "pixel surface capability cell geometry was invalid: {error}"
                ))
            },
        )?;
        let window = PixelDimensions::try_new(geometry.window_width, geometry.window_height)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "pixel surface capability window geometry was invalid: {error}"
                ))
            })?;
        let witness = PixelGeometryWitness::try_new(
            viewport,
            pixel_generation.clone(),
            PixelGeometryEvidence::observed(cell, pixel_generation.clone()),
            PixelGeometryEvidence::observed(window, pixel_generation.clone()),
        )
        .map_err(|error| {
            BindingError::invalid_state(format!(
                "pixel surface capability geometry was invalid: {error}"
            ))
        })?;
        let layout =
            LayoutResult { viewport, placements: Vec::new(), active_conditions: Vec::new() };
        let pixel_geometry =
            PixelGeometry::from_observed(&layout, Some(&witness), &pixel_generation)
                .map_err(|error| {
                    BindingError::invalid_state(format!(
                        "pixel surface capability projection was invalid: {error}"
                    ))
                })?
                .ok_or_else(|| {
                    BindingError::unsupported("pixel surface geometry evidence was not current")
                })?;
        let session = geometry.session_generation;
        let evidence = RendererCapabilityEvidence::supported(session);
        let profile = sytui_engine::RendererCapabilityFeature::ALL
            .into_iter()
            .fold(RendererCapabilityVector::unknown(session), |profile, feature| {
                profile.with(feature, evidence)
            });
        let capabilities = RendererCapabilities::new(session)
            .with_kitty(evidence)
            .with_kitty_profile(profile)
            .with_geometry_identity(pixel_geometry.identity());
        if !capabilities.supports(RendererBackendKind::KittyGraphics) {
            return Err(BindingError::unsupported(
                "pixel surface requires current Kitty capability evidence",
            ));
        }
        Ok(Self { geometry, identity: pixel_geometry.identity(), capabilities })
    }
}

fn current_authority(state: &PixelSurfaceState) -> BindingResult<&PixelSurfaceAuthority> {
    let authority = state.authority.as_ref().ok_or_else(|| {
        BindingError::unsupported(
            "pixel surface requires current composited Kitty and observed geometry evidence",
        )
    })?;
    if !authority.capabilities.supports(RendererBackendKind::KittyGraphics)
        || authority.capabilities.geometry_identity() != Some(&authority.identity)
    {
        return Err(BindingError::invalid_state(
            "pixel surface capability or geometry witness was stale",
        ));
    }
    Ok(authority)
}

fn validate_request(
    request: &NativePixelSurfaceRequest,
    authority: &PixelSurfaceAuthority,
) -> BindingResult<()> {
    if request.contract_id != CONTRACT_ID {
        return Err(BindingError::invalid_input("pixel surface contract ID was unsupported"));
    }
    if request.revision != REVISION {
        return Err(BindingError::invalid_input("pixel surface revision was unsupported"));
    }
    if request.format != FORMAT {
        return Err(BindingError::invalid_input("pixel surface format was unsupported"));
    }
    if request.profile != PROFILE {
        return Err(BindingError::unsupported("pixel surface requires Kitty capability"));
    }
    if request.state != STATE_SUPPORTED {
        return Err(BindingError::unsupported(
            "pixel surface requires supported capability evidence",
        ));
    }
    if !matches_geometry(request, &authority.geometry) {
        return Err(BindingError::invalid_state(
            "pixel surface capability or geometry witness was stale",
        ));
    }
    bounded_text(&request.id, 128, "pixel surface identity")?;
    positive_number(request.resource.id, "pixel surface resource ID")?;
    positive_number(request.resource.generation, "pixel surface resource generation")?;
    validate_rect(request.bounds, "pixel surface bounds")?;
    validate_rect(request.damage, "pixel surface damage")?;
    if !contains(request.damage, request.bounds) {
        return Err(BindingError::invalid_input("pixel surface damage must contain its bounds"));
    }
    bounded_number(request.source_order, 0, MAX_SOURCE_ORDER, "pixel surface source order")?;
    positive_number(request.placement_id, "pixel surface placement ID")?;
    bounded_number(request.update_rate, 1, MAX_UPDATE_RATE, "pixel surface update rate")?;
    bounded_number(request.frame, 0, u64::MAX, "pixel surface frame")?;
    validate_semantic(&request.semantic)?;
    Ok(())
}

fn validate_semantic(semantic: &NativePixelSurfaceSemantic) -> BindingResult<()> {
    bounded_text(&semantic.semantic_text, MAX_SEMANTIC_BYTES, "pixel surface semantic text")?;
    for (value, label) in [
        (semantic.display_text.as_deref(), "pixel surface display text"),
        (semantic.copy_text.as_deref(), "pixel surface copy text"),
        (semantic.search_text.as_deref(), "pixel surface search text"),
    ] {
        if let Some(value) = value {
            bounded_text(value, MAX_SEMANTIC_BYTES, label)?;
        }
    }
    Ok(())
}

fn bounded_text(value: &str, maximum: usize, label: &str) -> BindingResult<()> {
    if value.is_empty() {
        return Err(BindingError::invalid_input(format!("{label} was empty")));
    }
    if value.len() > maximum {
        return Err(BindingError::invalid_input(format!("{label} exceeded its byte limit")));
    }
    if value.chars().any(char::is_control) {
        return Err(BindingError::invalid_input(format!("{label} contained a control character")));
    }
    Ok(())
}

fn resource_reference(request: &NativePixelSurfaceRequest) -> BindingResult<PaintResourceRef> {
    let id = positive_number(request.resource.id, "pixel surface resource ID")?;
    let generation =
        positive_number(request.resource.generation, "pixel surface resource generation")?;
    PaintResourceRef::image(id, generation).map_err(|error| {
        BindingError::invalid_input(format!("pixel surface resource identity was invalid: {error}"))
    })
}

fn admit_resource(
    request: &NativePixelSurfaceRequest,
    reference: PaintResourceRef,
) -> BindingResult<GraphicsFrameResource> {
    GraphicsFrameResource::new_with_budget(
        reference,
        request.width,
        request.height,
        &request.rgba,
        GraphicsBudget::default_budget(),
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("pixel surface resource admission failed: {error}"))
    })
}

fn validate_rect(rect: NativePixelSurfaceRect, label: &str) -> BindingResult<()> {
    if rect.width == 0
        || rect.height == 0
        || rect.width > MAX_DIMENSION
        || rect.height > MAX_DIMENSION
    {
        return Err(BindingError::invalid_input(format!("{label} exceeded native limits")));
    }
    let right = i64::from(rect.x) + i64::from(rect.width);
    let bottom = i64::from(rect.y) + i64::from(rect.height);
    if right.abs() > i64::from(MAX_DIMENSION) || bottom.abs() > i64::from(MAX_DIMENSION) {
        return Err(BindingError::invalid_input(format!("{label} exceeded native limits")));
    }
    Ok(())
}

fn contains(outer: NativePixelSurfaceRect, inner: NativePixelSurfaceRect) -> bool {
    i64::from(outer.x) <= i64::from(inner.x)
        && i64::from(outer.y) <= i64::from(inner.y)
        && i64::from(outer.x) + i64::from(outer.width)
            >= i64::from(inner.x) + i64::from(inner.width)
        && i64::from(outer.y) + i64::from(outer.height)
            >= i64::from(inner.y) + i64::from(inner.height)
}

fn positive_number(value: f64, label: &str) -> BindingResult<u64> {
    bounded_number(value, 1, u64::MAX, label)
}

fn bounded_number(value: f64, minimum: u64, maximum: u64, label: &str) -> BindingResult<u64> {
    if !value.is_finite()
        || value.fract() != 0.0
        || value < minimum as f64
        || value > maximum.min(MAX_SAFE_INTEGER) as f64
    {
        return Err(BindingError::invalid_input(format!("{label} was outside native limits")));
    }
    Ok(value as u64)
}

fn ensure_capacity(resident: usize, bytes: usize) -> BindingResult<()> {
    let next = resident
        .checked_add(bytes)
        .ok_or_else(|| BindingError::invalid_input("pixel surface resident bytes overflowed"))?;
    if next > MAX_BYTES {
        return Err(BindingError::invalid_input(
            "pixel surface aggregate resident bytes exceeded native limits",
        ));
    }
    Ok(())
}

fn next_token(state: &mut PixelSurfaceState) -> BindingResult<u64> {
    let token = state.next_token;
    state.next_token = state.next_token.checked_add(1).ok_or_else(|| {
        BindingError::invalid_state("pixel surface receipt identity was exhausted")
    })?;
    Ok(token)
}

fn raster(request: &NativePixelSurfaceRequest) -> NativePixelSurfaceRaster {
    NativePixelSurfaceRaster {
        kind: String::from("raster"),
        resource: request.resource.clone(),
        format: String::from(FORMAT),
        width: request.width,
        height: request.height,
        bounds: request.bounds,
        damage: request.damage,
        profile: String::from(PROFILE),
        state: String::from(STATE_SUPPORTED),
        session_generation: request.session_generation.clone(),
        route_generation: request.route_generation.clone(),
        resize_generation: request.resize_generation.clone(),
        columns: request.columns,
        rows: request.rows,
        cell_width: request.cell_width,
        cell_height: request.cell_height,
        window_width: request.window_width,
        window_height: request.window_height,
    }
}

fn capability(geometry: &KittyFrameGeometry) -> NativePixelSurfaceCapability {
    NativePixelSurfaceCapability {
        profile: PROFILE.to_owned(),
        state: STATE_SUPPORTED.to_owned(),
        session_generation: geometry.session_generation.to_string(),
        route_generation: geometry.route_generation.clone(),
        resize_generation: geometry.resize_generation.to_string(),
        columns: u32::from(geometry.columns),
        rows: u32::from(geometry.rows),
        cell_width: geometry.cell_width,
        cell_height: geometry.cell_height,
        window_width: geometry.window_width,
        window_height: geometry.window_height,
    }
}

fn matches_geometry(request: &NativePixelSurfaceRequest, geometry: &KittyFrameGeometry) -> bool {
    request.session_generation == geometry.session_generation.to_string()
        && request.route_generation == geometry.route_generation
        && request.resize_generation == geometry.resize_generation.to_string()
        && request.columns == u32::from(geometry.columns)
        && request.rows == u32::from(geometry.rows)
        && request.cell_width == geometry.cell_width
        && request.cell_height == geometry.cell_height
        && request.window_width == geometry.window_width
        && request.window_height == geometry.window_height
}

#[cfg(all(test, feature = "napi"))]
mod tests {
    use super::*;
    use crate::TestValueExt;

    fn geometry() -> KittyFrameGeometry {
        KittyFrameGeometry {
            session_generation: 7,
            route_generation: String::from("kitty"),
            resize_generation: 3,
            columns: 80,
            rows: 24,
            cell_width: 8,
            cell_height: 16,
            window_width: 640,
            window_height: 384,
        }
    }

    fn authority() -> (KittyFrameGeometry, KittyGraphicsCapabilities) {
        let geometry = geometry();
        let generation = sytui_terminal::ProbeGeneration::new(
            geometry.session_generation,
            geometry.route_generation.clone(),
        )
        .assert_value("generation");
        let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
            sytui_terminal::CapabilityEvidence::Supported,
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
            sytui_terminal::CapabilityConfidence::Confirmed,
            generation.session(),
            1,
        );
        let mut graphics = KittyGraphicsCapabilities::supported(
            generation.clone(),
            sytui_terminal::TransferRouteEvidence::new(
                sytui_terminal::TransferRoute::Local,
                evidence,
            ),
        );
        graphics.encoding =
            sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
        graphics.static_profile = KittyStaticFeature::ALL
            .into_iter()
            .fold(sytui_terminal::KittyStaticProfile::unknown(generation), |profile, feature| {
                profile.with_evidence(feature, evidence)
            });
        (geometry, graphics)
    }

    fn authority_without(
        feature: KittyStaticFeature,
    ) -> (KittyFrameGeometry, KittyGraphicsCapabilities) {
        let (geometry, mut graphics) = authority();
        graphics.static_profile = graphics
            .static_profile
            .clone()
            .with_evidence(feature, sytui_terminal::CapabilityEvidenceRecord::unknown(7));
        (geometry, graphics)
    }

    fn request(session_generation: &str, generation: f64) -> NativePixelSurfaceRequest {
        NativePixelSurfaceRequest {
            contract_id: String::from(CONTRACT_ID),
            revision: String::from(REVISION),
            id: String::from("pixel.test"),
            resource: NativePixelSurfaceResource { id: 1.0, generation },
            format: String::from(FORMAT),
            width: 2,
            height: 1,
            rgba: Uint8Array::new(vec![1, 2, 3, 255, 4, 5, 6, 255]),
            bounds: NativePixelSurfaceRect { x: 0, y: 0, width: 2, height: 1 },
            damage: NativePixelSurfaceRect { x: 0, y: 0, width: 2, height: 1 },
            source_order: 0.0,
            placement_id: 1.0,
            z_index: 0,
            semantic: NativePixelSurfaceSemantic {
                display_text: Some(String::from("pixel")),
                semantic_text: String::from("pixel"),
                copy_text: Some(String::from("pixel")),
                search_text: Some(String::from("pixel")),
            },
            update_rate: 60.0,
            frame: 1.0,
            profile: String::from(PROFILE),
            state: String::from(STATE_SUPPORTED),
            session_generation: String::from(session_generation),
            route_generation: String::from("kitty"),
            resize_generation: String::from("3"),
            columns: 80,
            rows: 24,
            cell_width: 8,
            cell_height: 16,
            window_width: 640,
            window_height: 384,
        }
    }

    #[test]
    fn replacement_keeps_native_ownership_two_phase_and_cleanup_is_idempotent() {
        let ledger = PixelSurfaceLedger::new(7);
        ledger.update_authority(Some(geometry())).expect("authority");
        let admitted = ledger.admit(request("7", 1.0)).expect("admit");
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 8);

        let prepared = ledger
            .prepare_replace(&admitted.receipt, request("7", 2.0))
            .expect("prepare replacement");
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 16);
        assert_eq!(prepared.output.resource.generation, 2.0);

        ledger.abort(&prepared.receipt).expect("abort replacement");
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 8);

        let prepared = ledger
            .prepare_replace(&admitted.receipt, request("7", 2.0))
            .expect("prepare replacement");
        let acknowledgement = ledger
            .commit_replace(&admitted.receipt, &prepared.receipt)
            .expect("commit replacement");
        assert!(acknowledgement.prepared && acknowledgement.committed);
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 8);
        assert!(ledger.commit_replace(&admitted.receipt, &prepared.receipt).is_err());

        let cleanup = ledger.cleanup(&prepared.receipt).expect("cleanup");
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 0);
        let replay = ledger.cleanup(&prepared.receipt).expect("cleanup replay");
        assert_eq!(cleanup.token, replay.token);
        assert_eq!(ledger.lock_state().expect("state").entries.len(), 0);
        assert!(ledger.abort(&prepared.receipt).is_err());
    }

    #[test]
    fn request_validation_rejects_oversized_or_incomplete_damage() {
        let ledger = PixelSurfaceLedger::new(3);
        ledger.update_authority(Some(geometry())).expect("authority");
        let mut invalid = request("7", 1.0);
        invalid.damage.width = 1;
        assert!(ledger.admit(invalid).is_err());

        let mut invalid = request("7", 1.0);
        invalid.width = MAX_DIMENSION + 1;
        assert!(ledger.admit(invalid).is_err());
    }

    #[test]
    fn unsupported_or_stale_geometry_cannot_retain_pixels() {
        let ledger = PixelSurfaceLedger::new(7);
        assert!(ledger.capability().is_err());
        assert!(ledger.admit(request("7", 1.0)).is_err());
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 0);

        ledger.update_authority(Some(geometry())).expect("authority");
        let mut stale = request("7", 1.0);
        stale.resize_generation = String::from("2");
        assert!(ledger.admit(stale).is_err());
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 0);
    }

    #[test]
    fn missing_cleanup_evidence_keeps_pixel_surface_cell_only() {
        let ledger = PixelSurfaceLedger::new(7);
        let epoch = ledger.invalidate_authority(1).expect("authority epoch");
        assert!(
            ledger
                .complete_authority_operation(
                    epoch,
                    Some(authority_without(KittyStaticFeature::Cleanup))
                )
                .expect("authority publication")
        );
        assert!(ledger.capability().is_err());
        assert!(ledger.admit(request("7", 1.0)).is_err());
        assert_eq!(ledger.lock_state().expect("state").resident_bytes, 0);
        assert!(ledger.lock_state().expect("state").entries.is_empty());
    }

    #[test]
    fn prepared_replacement_is_bound_to_its_exact_owner() {
        let ledger = PixelSurfaceLedger::new(7);
        ledger.update_authority(Some(geometry())).expect("authority");
        let first = ledger.admit(request("7", 1.0)).expect("first");
        let mut second_request = request("7", 1.0);
        second_request.id = String::from("pixel.other");
        second_request.resource.id = 2.0;
        let second = ledger.admit(second_request).expect("second");
        let replacement =
            ledger.prepare_replace(&first.receipt, request("7", 2.0)).expect("replacement");

        assert!(ledger.commit_replace(&second.receipt, &replacement.receipt).is_err());
        let state = ledger.lock_state().expect("state");
        assert_eq!(state.resident_bytes, 24);
        assert_eq!(
            state.entries.get(&first.receipt.token).expect("first").state,
            SurfaceState::Active
        );
        assert_eq!(
            state.entries.get(&second.receipt.token).expect("second").state,
            SurfaceState::Active
        );
        assert_eq!(
            state.entries.get(&replacement.receipt.token).expect("replacement").state,
            SurfaceState::Prepared
        );
    }

    #[test]
    fn prepared_replacement_cannot_cross_a_capability_generation() {
        let ledger = PixelSurfaceLedger::new(7);
        ledger.update_authority(Some(geometry())).expect("authority");
        let current = ledger.admit(request("7", 1.0)).expect("current");
        let replacement =
            ledger.prepare_replace(&current.receipt, request("7", 2.0)).expect("replacement");
        let mut next_geometry = geometry();
        next_geometry.resize_generation = 4;
        ledger.update_authority(Some(next_geometry)).expect("next authority");

        assert!(ledger.commit_replace(&current.receipt, &replacement.receipt).is_err());
        let state = ledger.lock_state().expect("state");
        assert_eq!(state.resident_bytes, 16);
        assert_eq!(
            state.entries.get(&current.receipt.token).expect("current").state,
            SurfaceState::Active
        );
        assert_eq!(
            state.entries.get(&replacement.receipt.token).expect("replacement").state,
            SurfaceState::Prepared
        );
    }

    #[test]
    fn replacement_prepare_rejects_rollover_before_allocation_or_mutation() {
        let ledger = PixelSurfaceLedger::new(7);
        ledger.update_authority(Some(geometry())).expect("authority");
        let current = ledger.admit(request("7", 1.0)).expect("current");
        let mut next_geometry = geometry();
        next_geometry.resize_generation = 4;
        ledger.update_authority(Some(next_geometry)).expect("next authority");
        let mut replacement = request("7", 2.0);
        replacement.resize_generation = String::from("4");

        assert!(ledger.prepare_replace(&current.receipt, replacement).is_err());
        let state = ledger.lock_state().expect("state");
        assert_eq!(state.resident_bytes, 8);
        assert_eq!(state.entries.len(), 1);
        assert_eq!(
            state.entries.get(&current.receipt.token).expect("current").state,
            SurfaceState::Active
        );
        assert_eq!(state.next_token, 2);
    }

    #[test]
    fn authority_publishes_only_after_all_operations_execute() {
        let ledger = PixelSurfaceLedger::new(7);
        let current_authority = || Some(authority());
        let commit = ledger.invalidate_authority(1).expect("commit epoch");
        let queued = ledger.invalidate_authority(3).expect("queued epochs");
        assert!(
            !ledger
                .complete_authority_operation(commit, current_authority())
                .expect("commit publication")
        );
        assert!(
            !ledger
                .complete_authority_operation(queued + 2, current_authority())
                .expect("out-of-order recovery publication")
        );
        assert!(
            !ledger
                .complete_authority_operation(queued, current_authority())
                .expect("first queued publication")
        );
        assert!(
            ledger
                .complete_authority_operation(queued + 1, current_authority())
                .expect("last executed publication")
        );
        assert!(ledger.capability().is_ok());
        assert!(ledger.complete_authority_operation(queued + 1, current_authority()).is_err());
    }

    #[test]
    fn cleanup_drops_resources_and_bounds_replay_tombstones() {
        let ledger = PixelSurfaceLedger::new(7);
        ledger.update_authority(Some(geometry())).expect("authority");
        let mut oldest = None;
        for id in 1..=MAX_REPLAY_TOMBSTONES + 1 {
            let mut next = request("7", 1.0);
            next.id = format!("pixel.{id}");
            next.resource.id = id as f64;
            let admitted = ledger.admit(next).expect("admit");
            let cleanup = ledger.cleanup(&admitted.receipt).expect("cleanup");
            if oldest.is_none() {
                oldest = Some((admitted.receipt, cleanup));
            }
        }
        let state = ledger.lock_state().expect("state");
        assert_eq!(state.resident_bytes, 0);
        assert!(state.entries.is_empty());
        assert_eq!(state.cleanup_tombstones.len(), MAX_REPLAY_TOMBSTONES);
        drop(state);
        let (oldest, _) = oldest.expect("oldest");
        assert!(ledger.cleanup(&oldest).is_err());
    }
}
