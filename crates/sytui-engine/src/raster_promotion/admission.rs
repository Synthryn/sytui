//! Bounded input admission and accounting for promotion planning.

use std::mem::size_of;

use super::{
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_COMPARISONS, MAX_RASTER_PROMOTION_CONTEXTS,
    MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_TEXT, MAX_RASTER_PROMOTION_TEXT_BYTES,
    MAX_RASTER_PROMOTION_WORK, RasterPromotionError, RasterPromotionLimits,
};
use crate::{NativeTextSource, PaintContextId, PaintRect};

impl RasterPromotionLimits {
    /// Validate plan-wide ceilings against the engine hard bounds.
    ///
    /// # Errors
    ///
    /// Returns a limit error when any ceiling is zero or exceeds its hard
    /// bound.
    pub fn validate(self) -> Result<(), RasterPromotionError> {
        if self.max_contexts == 0 || self.max_contexts > MAX_RASTER_PROMOTION_CONTEXTS {
            return Err(RasterPromotionError::limit("invalid raster promotion context limit"));
        }
        if self.max_text == 0 || self.max_text > MAX_RASTER_PROMOTION_TEXT {
            return Err(RasterPromotionError::limit("invalid raster promotion text limit"));
        }
        if self.max_text_bytes == 0 || self.max_text_bytes > MAX_RASTER_PROMOTION_TEXT_BYTES {
            return Err(RasterPromotionError::limit("invalid raster promotion text-byte limit"));
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_RASTER_PROMOTION_PIXELS {
            return Err(RasterPromotionError::limit("invalid raster promotion pixel limit"));
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_RASTER_PROMOTION_BYTES {
            return Err(RasterPromotionError::limit("invalid raster promotion byte limit"));
        }
        if self.max_work == 0 || self.max_work > MAX_RASTER_PROMOTION_WORK {
            return Err(RasterPromotionError::limit("invalid raster promotion work limit"));
        }
        if self.max_comparisons == 0 || self.max_comparisons > MAX_RASTER_PROMOTION_COMPARISONS {
            return Err(RasterPromotionError::limit("invalid raster promotion comparison limit"));
        }
        Ok(())
    }
}
/// Explicit modal-context marker consumed by the promotion planner.
///
/// Generic isolated stacking contexts are not treated as modal. Callers mark
/// the analyzed context identities that carry modal semantics here.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RasterPromotionModalMarker {
    contexts: Vec<PaintContextId>,
}

impl RasterPromotionModalMarker {
    /// Construct a bounded marker from context identities.
    ///
    /// # Errors
    ///
    /// Returns a limit error when too many modal contexts are supplied.
    pub fn new<I>(input: I) -> Result<Self, RasterPromotionError>
    where
        I: IntoIterator<Item = PaintContextId>,
    {
        let mut contexts = Vec::new();
        for context in input {
            if contexts.len() >= MAX_RASTER_PROMOTION_CONTEXTS {
                return Err(RasterPromotionError::limit(
                    "raster promotion modal-context limit exceeded",
                ));
            }
            contexts.push(context);
        }
        contexts.sort_unstable();
        contexts.dedup();
        Ok(Self { contexts })
    }

    /// Return marked modal contexts in deterministic identity order.
    #[must_use]
    pub fn contexts(&self) -> &[PaintContextId] {
        &self.contexts
    }

    pub(super) fn contains(&self, context: PaintContextId) -> bool {
        self.contexts.binary_search(&context).is_ok()
    }
}
#[derive(Clone, Copy)]
pub(super) struct PlanBudget {
    limits: RasterPromotionLimits,
    contexts: usize,
    text: usize,
    text_bytes: usize,
    pixels: usize,
    bytes: usize,
    work: usize,
    comparisons: usize,
}

impl PlanBudget {
    pub(super) const fn new(limits: RasterPromotionLimits) -> Self {
        Self {
            limits,
            contexts: 0,
            text: 0,
            text_bytes: 0,
            pixels: 0,
            bytes: 0,
            work: 0,
            comparisons: 0,
        }
    }

    pub(super) fn work(&mut self, amount: usize) -> Result<(), RasterPromotionError> {
        self.work = self.work.checked_add(amount).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion work counter overflowed")
        })?;
        if self.work > self.limits.max_work {
            return Err(RasterPromotionError::limit("raster promotion work limit exceeded"));
        }
        Ok(())
    }

    pub(super) fn comparison(&mut self) -> Result<(), RasterPromotionError> {
        self.comparisons = self.comparisons.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion comparison counter overflowed")
        })?;
        if self.comparisons > self.limits.max_comparisons {
            return Err(RasterPromotionError::limit("raster promotion comparison limit exceeded"));
        }
        self.work(1)
    }

    pub(super) fn text(&mut self, source: &NativeTextSource) -> Result<(), RasterPromotionError> {
        self.anchor()?;
        self.source_bytes(source)
    }

    pub(super) fn anchor(&mut self) -> Result<(), RasterPromotionError> {
        self.text = self.text.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion text counter overflowed")
        })?;
        if self.text > self.limits.max_text {
            return Err(RasterPromotionError::limit("raster promotion text limit exceeded"));
        }
        self.work(1)
    }

    pub(super) fn source_bytes(
        &mut self,
        source: &NativeTextSource,
    ) -> Result<(), RasterPromotionError> {
        let bytes = [
            source.display_text.len(),
            source.semantic_text.len(),
            source.copy_text.len(),
            source.search_text.len(),
        ]
        .into_iter()
        .try_fold(0_usize, usize::checked_add)
        .and_then(|bytes| {
            source
                .source_ranges
                .len()
                .checked_mul(size_of::<crate::PaintTextRange>())
                .and_then(|ranges| bytes.checked_add(ranges))
        })
        .ok_or_else(|| RasterPromotionError::limit("raster promotion text bytes overflowed"))?;
        self.text_bytes = self
            .text_bytes
            .checked_add(bytes)
            .ok_or_else(|| RasterPromotionError::limit("raster promotion text bytes overflowed"))?;
        if self.text_bytes > self.limits.max_text_bytes {
            return Err(RasterPromotionError::limit("raster promotion text-byte limit exceeded"));
        }
        Ok(())
    }

    pub(super) fn footprint(&mut self, bounds: PaintRect) -> Result<(), RasterPromotionError> {
        let pixels = usize::try_from(bounds.width)
            .ok()
            .and_then(|width| {
                usize::try_from(bounds.height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                RasterPromotionError::limit("raster promotion pixel count overflowed")
            })?;
        self.pixels = self.pixels.checked_add(pixels).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion pixel counter overflowed")
        })?;
        if self.pixels > self.limits.max_pixels {
            return Err(RasterPromotionError::limit("raster promotion pixel limit exceeded"));
        }
        let bytes = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion byte counter overflowed")
        })?;
        self.bytes = self.bytes.checked_add(bytes).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion byte counter overflowed")
        })?;
        if self.bytes > self.limits.max_bytes {
            return Err(RasterPromotionError::limit("raster promotion byte limit exceeded"));
        }
        self.work(1)
    }

    pub(super) fn context(&mut self) -> Result<(), RasterPromotionError> {
        self.contexts = self.contexts.checked_add(1).ok_or_else(|| {
            RasterPromotionError::limit("raster promotion context counter overflowed")
        })?;
        if self.contexts > self.limits.max_contexts {
            return Err(RasterPromotionError::limit("raster promotion context limit exceeded"));
        }
        self.work(1)
    }
}
