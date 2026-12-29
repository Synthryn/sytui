use super::{core, napi};

/// Host-selected route identity bound to one native graphics probe.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeHostRouteWitness {
    /// Host-selected route name.
    pub route: String,
    /// Host-owned generation for the selected route.
    pub route_generation: String,
    /// Host-owned epoch for the selected route binding.
    pub epoch: String,
}

/// Native evidence about whether terminal mouse reporting was restored.
///
/// `Unknown` leaves any terminal recovery remedy to the caller; successful
/// disposal does not imply restoration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[napi(string_enum)]
pub enum NativeMouseModeRestoreStatus {
    /// The native worker confirmed terminal mouse reporting was restored.
    ConfirmedRestored,
    /// The native worker could not confirm restoration; the caller owns recovery.
    Unknown,
}

impl From<core::NativeMouseModeRestoreStatus> for NativeMouseModeRestoreStatus {
    fn from(status: core::NativeMouseModeRestoreStatus) -> Self {
        match status {
            core::NativeMouseModeRestoreStatus::ConfirmedRestored => Self::ConfirmedRestored,
            core::NativeMouseModeRestoreStatus::Unknown => Self::Unknown,
        }
    }
}

/// Non-overlapping Rust worker phase durations for one accepted commit.
///
/// Durations are decimal microsecond strings measured on one Rust monotonic
/// clock; they carry no relation to any JavaScript clock.
#[expect(
    clippy::struct_field_names,
    reason = "the unit suffix is part of the JavaScript field names"
)]
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeCompletionReceipt {
    /// Style-state evidence and the accepted mutation batch.
    pub apply_micros: String,
    /// Resolving retained style into the frame's paint list.
    pub style_micros: String,
    /// Layout solve, interaction geometry, and hit regions.
    pub layout_micros: String,
    /// Graphics planning and lowering paint to the composed screen.
    pub composition_micros: String,
    /// Selection overlay and the screen diff against the previous frame.
    pub damage_micros: String,
    /// ANSI encoding and the terminal write.
    pub output_micros: String,
    /// Event, applied-frame, and observable assembly with resident accounting.
    pub receipt_micros: String,
    /// Output-queue waits, publication, and ready signaling.
    pub scheduling_micros: String,
    /// Sum of the eight phases.
    pub total_micros: String,
    /// Bytes this commit's frame sent to the terminal.
    pub output_bytes: String,
    /// Pixel cache counters since the session started, read after this frame.
    pub caches: NativePixelCacheStats,
}

/// How the shaped-line memo, the glyph atlas and the raster cache were used.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativePixelCacheStats {
    /// Lines of text already shaped.
    pub lines: NativeCacheCounters,
    /// Glyphs already rasterized.
    pub glyphs: NativeCacheCounters,
    /// Surfaces already rasterized.
    pub rasters: NativeCacheCounters,
}

/// Decimal strings like the phases.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeCacheCounters {
    /// Lookups that found their entry.
    pub hits: String,
    /// Lookups that had to build it.
    pub misses: String,
    /// Entries dropped to stay within the bounds.
    pub evictions: String,
}

impl From<core::CacheCounters> for NativeCacheCounters {
    fn from(counters: core::CacheCounters) -> Self {
        Self {
            hits: counters.hits.to_string(),
            misses: counters.misses.to_string(),
            evictions: counters.evictions.to_string(),
        }
    }
}

impl From<core::NativeWorkerCompletionReceipt> for NativeCompletionReceipt {
    fn from(receipt: core::NativeWorkerCompletionReceipt) -> Self {
        Self {
            apply_micros: receipt.apply_micros.to_string(),
            style_micros: receipt.style_micros.to_string(),
            layout_micros: receipt.layout_micros.to_string(),
            composition_micros: receipt.composition_micros.to_string(),
            damage_micros: receipt.damage_micros.to_string(),
            output_micros: receipt.output_micros.to_string(),
            receipt_micros: receipt.receipt_micros.to_string(),
            scheduling_micros: receipt.scheduling_micros.to_string(),
            total_micros: receipt.total_micros().to_string(),
            output_bytes: receipt.output_bytes.to_string(),
            caches: NativePixelCacheStats {
                lines: receipt.caches.lines.into(),
                glyphs: receipt.caches.glyphs.into(),
                rasters: receipt.caches.rasters.into(),
            },
        }
    }
}

impl From<NativeHostRouteWitness> for core::NativeHostRouteWitness {
    fn from(witness: NativeHostRouteWitness) -> Self {
        Self {
            route: witness.route,
            route_generation: witness.route_generation,
            epoch: witness.epoch,
        }
    }
}

/// Positive native graphics evidence for the exact bound host route.
///
/// `None` from `NativeSession::native_vector_graphics_evidence` means
/// unknown, not an explicit negative proof.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeVectorGraphicsEvidence {
    /// Exact host-selected route name.
    pub route: String,
    /// Exact host-owned route generation.
    pub route_generation: String,
    /// Exact host-owned route epoch.
    pub epoch: String,
    /// Native probe session generation that produced this proof.
    pub native_session_generation: String,
    /// Native probe route generation that produced this proof.
    pub native_route_generation: String,
    /// Native terminal resize generation that produced this proof.
    pub resize_generation: String,
}

impl From<core::NativeVectorGraphicsEvidence> for NativeVectorGraphicsEvidence {
    fn from(evidence: core::NativeVectorGraphicsEvidence) -> Self {
        Self {
            route: evidence.route,
            route_generation: evidence.route_generation,
            epoch: evidence.epoch,
            native_session_generation: evidence.native_session_generation,
            native_route_generation: evidence.native_route_generation,
            resize_generation: evidence.resize_generation,
        }
    }
}
