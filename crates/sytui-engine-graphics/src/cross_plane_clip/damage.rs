use super::geometry::damage_from_visible;
use super::{CrossPlaneClipError, CrossPlaneClipResult, MAX_CROSS_PLANE_DAMAGE_REGIONS, PaintRect};

/// Damage resulting from replacing one resolved visible rectangle with another.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamage {
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
    bounds: Option<PaintRect>,
    regions: [PaintRect; MAX_CROSS_PLANE_DAMAGE_REGIONS],
    region_count: u8,
    changed: bool,
}

impl CrossPlaneDamage {
    /// Return an unchanged damage result.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            previous: None,
            current: None,
            bounds: None,
            regions: [PaintRect::new(0, 0, 0, 0); MAX_CROSS_PLANE_DAMAGE_REGIONS],
            region_count: 0,
            changed: false,
        }
    }

    /// Compute damage between two resolved visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the union cannot be represented safely.
    pub fn between(
        previous: CrossPlaneClipResult,
        current: CrossPlaneClipResult,
    ) -> Result<Self, CrossPlaneClipError> {
        let bounds = damage_from_visible(previous.visible, current.visible)?.or_else(|| {
            if previous.shape_generation == current.shape_generation {
                None
            } else {
                previous.visible.or(current.visible)
            }
        });
        Ok(Self::new_with_changed(
            previous.visible,
            current.visible,
            bounds,
            previous.visible != current.visible
                || previous.shape_generation != current.shape_generation,
        ))
    }

    pub(super) fn new(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
    ) -> Self {
        Self::new_with_changed(previous, current, bounds, previous != current)
    }

    pub(super) fn new_with_changed(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
        changed: bool,
    ) -> Self {
        let mut regions = [PaintRect::default(); MAX_CROSS_PLANE_DAMAGE_REGIONS];
        let mut region_count = 0_u8;
        if changed {
            if let Some(previous) = previous {
                regions[usize::from(region_count)] = previous;
                region_count = region_count.saturating_add(1);
            }
            if let Some(current) = current {
                regions[usize::from(region_count)] = current;
                region_count = region_count.saturating_add(1);
            }
        }
        Self { previous, current, bounds, regions, region_count, changed }
    }

    /// Return the previous visible bounds.
    #[must_use]
    pub const fn previous(self) -> Option<PaintRect> {
        self.previous
    }

    /// Return the current visible bounds.
    #[must_use]
    pub const fn current(self) -> Option<PaintRect> {
        self.current
    }

    /// Return the union that must be repainted or cleared.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return the bounded old/new repaint regions in deterministic order.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions[..usize::from(self.region_count)]
    }

    /// Return the number of bounded old/new repaint regions.
    #[must_use]
    pub const fn region_count(self) -> usize {
        self.region_count as usize
    }

    /// Return whether the replacement produces no damage.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.bounds.is_none()
    }

    /// Return whether the replacement is a no-op.
    #[must_use]
    pub const fn is_noop(self) -> bool {
        !self.changed
    }

    /// Return whether old pixels must be cleared because visibility shrank or
    /// moved away.
    #[must_use]
    pub fn clears_stale_pixels(self) -> bool {
        self.previous.is_some() && self.changed
    }
}

impl Default for CrossPlaneDamage {
    fn default() -> Self {
        Self::empty()
    }
}
