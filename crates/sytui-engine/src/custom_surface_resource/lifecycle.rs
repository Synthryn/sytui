use std::{collections::HashMap, num::NonZeroU64};

use super::model::{
    CustomCellSurface, CustomRasterSurface, CustomSurfaceInstanceId, CustomSurfaceLedger,
    CustomSurfaceResourceError, DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND,
    MAX_CUSTOM_SURFACE_REGISTRATIONS, MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES,
    MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND, SurfaceKey, SurfaceLedgerEntry,
};
use crate::{CustomPaintNode, PaintResourceRef};

/// Deterministic update-rate budget for one custom surface.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomSurfaceUpdateRate {
    max_updates: u32,
    window_frames: u32,
}

impl CustomSurfaceUpdateRate {
    /// Construct a rate measured over a nominal 60-frame second.
    ///
    /// # Errors
    ///
    /// Returns an error when the rate is zero or exceeds the native bound.
    pub fn new(max_updates_per_second: u32) -> Result<Self, CustomSurfaceResourceError> {
        Self::with_window_frames(max_updates_per_second, MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES)
    }

    /// Construct a rate over an explicit bounded frame window.
    ///
    /// # Errors
    ///
    /// Returns an error when either value is zero or exceeds its native bound.
    pub fn with_window_frames(
        max_updates: u32,
        window_frames: u32,
    ) -> Result<Self, CustomSurfaceResourceError> {
        if max_updates == 0 || max_updates > MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND {
            return Err(CustomSurfaceResourceError::invalid(
                "custom surface update rate is outside the native bound",
            ));
        }
        if window_frames == 0 || window_frames > MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES {
            return Err(CustomSurfaceResourceError::invalid(
                "custom surface update window is outside the native bound",
            ));
        }
        Ok(Self { max_updates, window_frames })
    }

    /// Construct the default nominal 60 Hz budget.
    #[must_use]
    pub const fn default_rate() -> Self {
        Self {
            max_updates: DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND,
            window_frames: MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES,
        }
    }

    /// Construct a one-update-per-frame budget.
    #[must_use]
    pub const fn per_frame() -> Self {
        Self { max_updates: 1, window_frames: 1 }
    }

    /// Return the maximum updates in the frame window.
    #[must_use]
    pub const fn max_updates(self) -> u32 {
        self.max_updates
    }

    /// Return the configured nominal per-second update ceiling.
    #[must_use]
    pub const fn max_updates_per_second(self) -> u32 {
        self.max_updates
    }

    /// Return the frame window used by this budget.
    #[must_use]
    pub const fn window_frames(self) -> u32 {
        self.window_frames
    }

    pub(super) fn validate(self) -> Result<(), CustomSurfaceResourceError> {
        Self::with_window_frames(self.max_updates, self.window_frames).map(|_| ())
    }

    pub(super) fn stricter(self, other: Self) -> Self {
        let left = u64::from(self.max_updates).saturating_mul(u64::from(other.window_frames));
        let right = u64::from(other.max_updates).saturating_mul(u64::from(self.window_frames));
        if left < right || (left == right && self.max_updates <= other.max_updates) {
            self
        } else {
            other
        }
    }
}

impl Default for CustomSurfaceUpdateRate {
    fn default() -> Self {
        Self::default_rate()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct UpdateTracker {
    pub(super) rate: CustomSurfaceUpdateRate,
    pub(super) window_start: Option<u64>,
    pub(super) updates: u32,
}

impl UpdateTracker {
    pub(super) fn new(rate: CustomSurfaceUpdateRate) -> Result<Self, CustomSurfaceResourceError> {
        rate.validate()?;
        Ok(Self { rate, window_start: None, updates: 0 })
    }

    fn record(&mut self, frame: u64) -> Result<(), CustomSurfaceResourceError> {
        let Some(start) = self.window_start else {
            self.window_start = Some(frame);
            self.updates = 1;
            return Ok(());
        };
        if frame < start {
            return Err(CustomSurfaceResourceError::StaleFrame {
                current: start,
                requested: frame,
            });
        }
        if frame.saturating_sub(start) >= u64::from(self.rate.window_frames) {
            self.window_start = Some(frame);
            self.updates = 1;
            return Ok(());
        }
        if self.updates >= self.rate.max_updates {
            return Err(CustomSurfaceResourceError::UpdateRateExceeded {
                frame,
                maximum: self.rate.max_updates,
                window_frames: self.rate.window_frames,
            });
        }
        self.updates = self.updates.saturating_add(1);
        Ok(())
    }
}

impl Default for CustomSurfaceLedger {
    fn default() -> Self {
        Self { entries: HashMap::new(), next_instance: 1, active_count: 0 }
    }
}

impl CustomSurfaceLedger {
    /// Construct an empty custom-surface ledger.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return the number of logical registrations retained by this ledger.
    ///
    /// Tombstones remain counted so the bound and stale-identity history stay
    /// observable. Use [`Self::active_len`] for live instances only.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return the number of active surface instances.
    #[must_use]
    pub const fn active_len(&self) -> usize {
        self.active_count
    }

    /// Return the number of logical registrations, including tombstones kept
    /// for stale-generation rejection.
    #[must_use]
    pub fn total_len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no logical registrations, including tombstones, exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether an instance is still the active ledger owner.
    #[must_use]
    pub fn is_active(&self, instance: CustomSurfaceInstanceId) -> bool {
        self.entries.values().any(|entry| entry.active && entry.instance == instance)
    }
}

impl CustomSurfaceLedger {
    pub(super) fn reserve(
        &mut self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        requested_rate: CustomSurfaceUpdateRate,
        frame: u64,
    ) -> Result<(UpdateTracker, CustomSurfaceInstanceId), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let (tracker, next_frame, was_active) = if let Some(entry) = self.entries.get(&key).copied()
        {
            if entry.resource.kind() != resource.kind()
                || entry.resource.get() != resource.get()
                || resource.generation() <= entry.resource.generation()
            {
                return Err(CustomSurfaceResourceError::StaleIdentity {
                    current: entry.resource,
                    requested: resource,
                });
            }
            if frame < entry.frame {
                return Err(CustomSurfaceResourceError::StaleFrame {
                    current: entry.frame,
                    requested: frame,
                });
            }
            let mut tracker = entry.tracker;
            tracker.rate = tracker.rate.stricter(requested_rate);
            tracker.record(frame)?;
            (tracker, frame, entry.active)
        } else {
            let mut tracker = UpdateTracker::new(requested_rate)?;
            tracker.record(frame)?;
            (tracker, frame, false)
        };
        if !self.entries.contains_key(&key)
            && self.entries.len() >= MAX_CUSTOM_SURFACE_REGISTRATIONS
        {
            return Err(CustomSurfaceResourceError::limit(format!(
                "custom surface registrations exceed maximum {MAX_CUSTOM_SURFACE_REGISTRATIONS}"
            )));
        }
        let next_active_count = if was_active {
            self.active_count
        } else {
            let active_count = self.active_count.checked_add(1).ok_or_else(|| {
                CustomSurfaceResourceError::limit(
                    "custom surface active registration count overflowed",
                )
            })?;
            if active_count > MAX_CUSTOM_SURFACE_REGISTRATIONS {
                return Err(CustomSurfaceResourceError::limit(format!(
                    "custom surface registrations exceed maximum {MAX_CUSTOM_SURFACE_REGISTRATIONS}"
                )));
            }
            active_count
        };
        let instance = self.issue_instance()?;
        self.active_count = next_active_count;
        self.entries.insert(
            key,
            SurfaceLedgerEntry { resource, frame: next_frame, tracker, instance, active: true },
        );
        Ok((tracker, instance))
    }

    pub(super) fn ensure_current(
        &self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        instance: CustomSurfaceInstanceId,
    ) -> Result<(), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let entry = self.entries.get(&key).ok_or(CustomSurfaceResourceError::StaleIdentity {
            current: resource,
            requested: resource,
        })?;
        if !entry.active || entry.resource != resource || entry.instance != instance {
            return Err(CustomSurfaceResourceError::StaleIdentity {
                current: entry.resource,
                requested: resource,
            });
        }
        Ok(())
    }

    pub(super) fn clone_for_candidate(&self) -> Self {
        Self {
            entries: self.entries.clone(),
            next_instance: self.next_instance,
            active_count: self.active_count,
        }
    }

    pub(super) fn issue_instance(
        &mut self,
    ) -> Result<CustomSurfaceInstanceId, CustomSurfaceResourceError> {
        let instance = NonZeroU64::new(self.next_instance).ok_or_else(|| {
            CustomSurfaceResourceError::limit("custom surface instance identity is exhausted")
        })?;
        self.next_instance = instance.get().checked_add(1).unwrap_or(0);
        Ok(CustomSurfaceInstanceId(instance))
    }

    /// Tombstone one admitted surface after its terminal cleanup commits.
    ///
    /// Tombstones retain the last resource generation, frame, quota, and
    /// instance identity so stale re-admissions cannot reset accounting.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when the handle is not the active owner.
    pub fn teardown(
        &mut self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        instance: CustomSurfaceInstanceId,
    ) -> Result<(), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let entry =
            self.entries.get_mut(&key).ok_or(CustomSurfaceResourceError::StaleIdentity {
                current: resource,
                requested: resource,
            })?;
        if !entry.active || entry.resource != resource || entry.instance != instance {
            return Err(CustomSurfaceResourceError::StaleIdentity {
                current: entry.resource,
                requested: resource,
            });
        }
        let active_count = self.active_count.checked_sub(1).ok_or_else(|| {
            CustomSurfaceResourceError::limit(
                "custom surface active registration accounting is stale",
            )
        })?;
        entry.active = false;
        self.active_count = active_count;
        Ok(())
    }

    /// Tombstone one admitted cell surface after its owner releases it.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when `surface` is not the active owner.
    pub fn teardown_cell_surface(
        &mut self,
        surface: &CustomCellSurface,
    ) -> Result<(), CustomSurfaceResourceError> {
        self.teardown(&surface.node, surface.resource, surface.instance)
    }

    /// Tombstone one admitted raster surface after terminal cleanup commits.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when `surface` is not the active owner.
    pub fn teardown_raster_surface(
        &mut self,
        surface: &CustomRasterSurface,
    ) -> Result<(), CustomSurfaceResourceError> {
        self.teardown(&surface.node, surface.resource(), surface.instance)
    }
}
