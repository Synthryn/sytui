//! Native ownership for capability-gated RGBA pixel surfaces.

use std::collections::BTreeMap;
use std::sync::{Mutex, atomic::AtomicU64};

use napi::bindgen_prelude::{ExternalRef, Uint8Array};
use napi_derive::napi;
use sytui_engine::{
    MAX_RGBA_SURFACE_BYTES, MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_PIXELS,
    RGBA_BYTES_PER_PIXEL,
};

use crate::{BindingError, BindingResult};

const CONTRACT_ID: &str = "sytui.pixel-surface";
const REVISION: &str = "0.1";
const FORMAT: &str = "rgba8";
const PROFILE: &str = "kitty";
const STATE_SUPPORTED: &str = "supported";
const BYTES_PER_PIXEL: usize = RGBA_BYTES_PER_PIXEL;
const MAX_DIMENSION: u32 = MAX_RGBA_SURFACE_DIMENSION;
const MAX_PIXELS: usize = MAX_RGBA_SURFACE_PIXELS;
const MAX_BYTES: usize = MAX_RGBA_SURFACE_BYTES;
const MAX_SEMANTIC_BYTES: usize = 16_384;
const MAX_SOURCE_ORDER: u64 = 65_536;
const MAX_UPDATE_RATE: u64 = 60;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativePixelSurfaceResource {
    pub id: f64,
    pub generation: f64,
}

#[derive(Debug, Clone, Copy)]
#[napi(object)]
pub struct NativePixelSurfaceRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativePixelSurfaceSemantic {
    pub display_text: Option<String>,
    pub semantic_text: String,
    pub copy_text: Option<String>,
    pub search_text: Option<String>,
}

#[napi(object)]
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
    pub session_generation: String,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativePixelSurfaceRaster {
    pub kind: String,
    pub resource: NativePixelSurfaceResource,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bounds: NativePixelSurfaceRect,
    pub damage: NativePixelSurfaceRect,
    pub session_generation: String,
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

pub(crate) struct NativePixelSurfaceAdmission {
    pub receipt: NativePixelSurfaceReceipt,
    pub output: NativePixelSurfaceRaster,
}

#[napi(object)]
pub struct NativePixelSurfaceAdmissionOutput {
    pub receipt: ExternalRef<NativePixelSurfaceReceipt>,
    pub output: NativePixelSurfaceRaster,
}

#[napi(object)]
pub struct NativePixelSurfaceCapability {
    pub profile: String,
    pub state: String,
    pub session_generation: String,
}

#[napi(object)]
pub struct NativePixelSurfaceSwapAcknowledgement {
    pub prepared: bool,
    pub committed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SurfaceState {
    Active,
    Prepared,
    Cleaned,
}

#[derive(Debug)]
struct SurfaceEntry {
    id: String,
    resource_id: u64,
    resource_generation: u64,
    frame: u64,
    rgba: Vec<u8>,
    state: SurfaceState,
    cleanup_token: Option<u64>,
}

#[derive(Debug)]
struct PixelSurfaceState {
    next_token: u64,
    resident_bytes: usize,
    entries: BTreeMap<u64, SurfaceEntry>,
}

/// Session-owned ledger for native pixel resources and two-phase replacement.
#[derive(Debug)]
pub(crate) struct PixelSurfaceLedger {
    session_id: u64,
    state: Mutex<PixelSurfaceState>,
}

impl PixelSurfaceLedger {
    pub(crate) fn new(session_id: u64) -> Self {
        Self {
            session_id,
            state: Mutex::new(PixelSurfaceState {
                next_token: 1,
                resident_bytes: 0,
                entries: BTreeMap::new(),
            }),
        }
    }

    pub(crate) fn capability(&self) -> NativePixelSurfaceCapability {
        NativePixelSurfaceCapability {
            profile: PROFILE.to_owned(),
            state: STATE_SUPPORTED.to_owned(),
            session_generation: self.session_id.to_string(),
        }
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
        validate_request(&request, self.session_id)?;
        let mut state = self.lock_state()?;
        let bytes = rgba_bytes(&request)?;
        let rgba = request.rgba.to_vec();
        let resource_id = positive_number(request.resource.id, "pixel surface resource ID")?;
        let resource_generation =
            positive_number(request.resource.generation, "pixel surface resource generation")?;
        let frame = bounded_number(request.frame, 0, u64::MAX, "pixel surface frame")?;
        ensure_capacity(state.resident_bytes, bytes)?;
        let token = next_token(&mut state)?;
        state.resident_bytes += bytes;
        state.entries.insert(
            token,
            SurfaceEntry {
                id: request.id.clone(),
                resource_id,
                resource_generation,
                frame,
                rgba,
                state: SurfaceState::Active,
                cleanup_token: None,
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
        validate_request(&request, self.session_id)?;
        let mut state = self.lock_state()?;
        let current_entry = state.entries.get(&current.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement owner was not found")
        })?;
        if current.session_id != self.session_id
            || current.kind != ReceiptKind::Surface
            || current_entry.state != SurfaceState::Active
        {
            return Err(BindingError::invalid_state("pixel surface replacement owner was stale"));
        }
        let resource_id = positive_number(request.resource.id, "pixel surface resource ID")?;
        let resource_generation =
            positive_number(request.resource.generation, "pixel surface resource generation")?;
        let frame = bounded_number(request.frame, 0, u64::MAX, "pixel surface frame")?;
        if request.id != current_entry.id
            || resource_id != current_entry.resource_id
            || resource_generation <= current_entry.resource_generation
            || frame < current_entry.frame
        {
            return Err(BindingError::invalid_state(
                "pixel surface replacement generation was stale",
            ));
        }
        let bytes = rgba_bytes(&request)?;
        let rgba = request.rgba.to_vec();
        ensure_capacity(state.resident_bytes, bytes)?;
        let token = next_token(&mut state)?;
        state.resident_bytes += bytes;
        state.entries.insert(
            token,
            SurfaceEntry {
                id: request.id.clone(),
                resource_id,
                resource_generation,
                frame,
                rgba,
                state: SurfaceState::Prepared,
                cleanup_token: None,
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
        let current_entry = state.entries.get(&current.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement owner was not found")
        })?;
        if current_entry.state != SurfaceState::Active {
            return Err(BindingError::invalid_state("pixel surface replacement owner was stale"));
        }
        let replacement_entry = state.entries.get_mut(&replacement.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface replacement candidate was not prepared")
        })?;
        if replacement_entry.state != SurfaceState::Prepared {
            return Err(BindingError::invalid_state(
                "pixel surface replacement candidate was not prepared",
            ));
        }
        replacement_entry.state = SurfaceState::Active;
        let old = state
            .entries
            .remove(&current.token)
            .ok_or_else(|| BindingError::internal("pixel surface replacement owner changed"))?;
        state.resident_bytes =
            state.resident_bytes.checked_sub(old.rgba.len()).ok_or_else(|| {
                BindingError::internal("pixel surface resident-byte accounting underflowed")
            })?;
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
        let cleanup_token = next_token(&mut state)?;
        let entry = state.entries.get_mut(&receipt.token).ok_or_else(|| {
            BindingError::invalid_state("pixel surface cleanup owner was not found")
        })?;
        if entry.state == SurfaceState::Cleaned {
            let token = entry
                .cleanup_token
                .ok_or_else(|| BindingError::internal("pixel surface cleanup token was missing"))?;
            return Ok(self.receipt(token, ReceiptKind::Cleanup));
        }
        if entry.state != SurfaceState::Active {
            return Err(BindingError::invalid_state("pixel surface cleanup owner was not active"));
        }
        let bytes = entry.rgba.len();
        entry.state = SurfaceState::Cleaned;
        entry.cleanup_token = Some(cleanup_token);
        state.resident_bytes = state
            .resident_bytes
            .checked_sub(bytes)
            .ok_or_else(|| BindingError::internal("pixel surface cleanup residency underflowed"))?;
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
            state.resident_bytes.checked_sub(entry.rgba.len()).ok_or_else(|| {
                BindingError::internal("pixel surface rollback residency underflowed")
            })?;
        Ok(())
    }

    pub(crate) fn clear(&self) -> BindingResult<()> {
        let mut state = self.lock_state()?;
        state.resident_bytes = 0;
        state.entries.clear();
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

fn validate_request(request: &NativePixelSurfaceRequest, session_id: u64) -> BindingResult<()> {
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
    if request.session_generation != session_id.to_string() {
        return Err(BindingError::invalid_state("pixel surface session generation was stale"));
    }
    bounded_text(&request.id, 128, "pixel surface identity")?;
    positive_number(request.resource.id, "pixel surface resource ID")?;
    positive_number(request.resource.generation, "pixel surface resource generation")?;
    validate_dimensions(request.width, request.height)?;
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
    let expected = expected_bytes(request.width, request.height)?;
    if request.rgba.len() != expected {
        return Err(BindingError::invalid_input(format!(
            "pixel surface RGBA bytes {} did not match expected {expected}",
            request.rgba.len()
        )));
    }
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

fn validate_dimensions(width: u32, height: u32) -> BindingResult<()> {
    if width == 0 || height == 0 || width > MAX_DIMENSION || height > MAX_DIMENSION {
        return Err(BindingError::invalid_input("pixel surface dimensions exceeded native limits"));
    }
    let _ = expected_bytes(width, height)?;
    Ok(())
}

fn expected_bytes(width: u32, height: u32) -> BindingResult<usize> {
    let pixels = usize::try_from(width)
        .ok()
        .and_then(|width| usize::try_from(height).ok().and_then(|height| width.checked_mul(height)))
        .ok_or_else(|| BindingError::invalid_input("pixel surface pixel count overflowed"))?;
    if pixels > MAX_PIXELS {
        return Err(BindingError::invalid_input(
            "pixel surface pixel count exceeded native limits",
        ));
    }
    pixels.checked_mul(BYTES_PER_PIXEL).filter(|bytes| *bytes <= MAX_BYTES).ok_or_else(|| {
        BindingError::invalid_input("pixel surface byte count exceeded native limits")
    })
}

fn rgba_bytes(request: &NativePixelSurfaceRequest) -> BindingResult<usize> {
    expected_bytes(request.width, request.height)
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
        session_generation: request.session_generation.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            session_generation: String::from(session_generation),
        }
    }

    #[test]
    fn replacement_keeps_native_ownership_two_phase_and_cleanup_is_idempotent() {
        let ledger = PixelSurfaceLedger::new(7);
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
        assert!(ledger.abort(&prepared.receipt).is_err());
    }

    #[test]
    fn request_validation_rejects_oversized_or_incomplete_damage() {
        let ledger = PixelSurfaceLedger::new(3);
        let mut invalid = request("3", 1.0);
        invalid.damage.width = 1;
        assert!(ledger.admit(invalid).is_err());

        let mut invalid = request("3", 1.0);
        invalid.width = MAX_DIMENSION + 1;
        assert!(ledger.admit(invalid).is_err());
    }
}
