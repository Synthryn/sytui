use super::{
    MAX_PAINT_CLIPS, PaintClip, PaintClipChainBuilder, PaintClipId, PaintError, PaintLimits,
    PaintRect, admit_clip_entries,
};

/// An immutable, bounded chain of rectangular or rounded clips.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChain {
    clips: Box<[PaintClip]>,
    effective_per_clip: Box<[Option<PaintRect>]>,
    effective_bounds: Option<PaintRect>,
    depth: usize,
    limits: PaintLimits,
}

impl PaintClipChain {
    pub(crate) fn owned_storage_bytes(&self) -> Option<usize> {
        self.clips.len().checked_mul(core::mem::size_of::<PaintClip>())?.checked_add(
            self.effective_per_clip.len().checked_mul(core::mem::size_of::<Option<PaintRect>>())?,
        )
    }

    /// Construct an unconstrained empty chain.
    #[must_use]
    pub fn new() -> Self {
        Self {
            clips: Box::new([]),
            effective_per_clip: Box::new([]),
            effective_bounds: None,
            depth: 0,
            limits: PaintLimits::default(),
        }
    }

    /// Construct a chain from admitted clip entries with default limits.
    ///
    /// Parent links must point to an earlier entry. Entries without parents
    /// are roots; use [`PaintClipChainBuilder::push`] for implicit linear
    /// nesting.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn from_clips<I>(clips: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        Self::from_clips_with_limits_iter(clips, PaintLimits::default())
    }

    /// Construct a chain from clip entries.
    ///
    /// This is an explicit fallible spelling of [`Self::from_clips`].
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn try_from_clips<I>(clips: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        Self::from_clips(clips)
    }

    /// Construct a chain from one clip entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip is invalid.
    pub fn from_clip(clip: PaintClip) -> Result<Self, PaintError> {
        let limits = PaintLimits::default();
        limits.validate()?;
        let (effective_per_clip, effective_bounds, depth) =
            admit_clip_entries(core::slice::from_ref(&clip), &limits)?;
        Ok(Self {
            clips: Box::new([clip]),
            effective_per_clip: effective_per_clip.into_boxed_slice(),
            effective_bounds,
            depth,
            limits,
        })
    }

    /// Construct an empty chain with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self {
            clips: Box::new([]),
            effective_per_clip: Box::new([]),
            effective_bounds: None,
            depth: 0,
            limits,
        })
    }

    /// Construct a chain from entries with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn from_clips_with_limits(
        clips: Vec<PaintClip>,
        limits: PaintLimits,
    ) -> Result<Self, PaintError> {
        Self::from_clips_with_limits_iter(clips, limits)
    }

    fn from_clips_with_limits_iter<I>(clips: I, limits: PaintLimits) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = PaintClip>,
    {
        limits.validate()?;
        let mut entries = Vec::new();
        for clip in clips {
            if entries.len() >= limits.max_nodes || entries.len() >= MAX_PAINT_CLIPS {
                return Err(PaintError::limit(format!(
                    "paint clip chain exceeds maximum {} entries",
                    limits.max_nodes.min(MAX_PAINT_CLIPS)
                )));
            }
            entries.push(clip);
        }
        let (effective_per_clip, effective_bounds, depth) = admit_clip_entries(&entries, &limits)?;
        Ok(Self {
            clips: entries.into_boxed_slice(),
            effective_per_clip: effective_per_clip.into_boxed_slice(),
            effective_bounds,
            depth,
            limits,
        })
    }

    /// Construct a builder with default limits.
    #[must_use]
    pub fn builder() -> PaintClipChainBuilder {
        PaintClipChainBuilder::new()
    }

    /// Construct a builder with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn builder_with_limits(limits: PaintLimits) -> Result<PaintClipChainBuilder, PaintError> {
        PaintClipChainBuilder::with_limits(limits)
    }

    /// Append one entry and return a new immutable chain.
    ///
    /// An entry without an explicit parent inherits the previous entry. Use
    /// [`Self::with_root_clip`] to append a root entry instead.
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn with_clip(&self, clip: PaintClip) -> Result<Self, PaintError> {
        let parent = if clip.parent().is_none() && !self.clips.is_empty() {
            Some(self.clips.len().saturating_sub(1))
        } else {
            clip.parent()
        };
        let mut clips = self.clips.to_vec();
        clips.push(clip.with_parent_option(parent));
        Self::from_clips_with_limits(clips, self.limits)
    }

    /// Append one root entry and return a new immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn with_root_clip(&self, clip: PaintClip) -> Result<Self, PaintError> {
        let mut clips = self.clips.to_vec();
        clips.push(clip.without_parent());
        Self::from_clips_with_limits(clips, self.limits)
    }

    /// Alias for [`Self::with_clip`].
    ///
    /// # Errors
    ///
    /// Returns an error when the resulting chain is invalid.
    pub fn append(&self, clip: PaintClip) -> Result<Self, PaintError> {
        self.with_clip(clip)
    }

    /// Return entries in deterministic source order.
    #[must_use]
    pub fn clips(&self) -> &[PaintClip] {
        &self.clips
    }

    /// Return an iterator over entries in source order.
    pub fn iter(&self) -> std::slice::Iter<'_, PaintClip> {
        self.clips.iter()
    }

    /// Return configured admission limits.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }

    /// Return the number of entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.clips.len()
    }

    /// Return whether no entries or visible intersection were admitted.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.effective_bounds.is_none()
    }

    /// Return whether this chain has no clip entries and therefore imposes no
    /// clipping restriction.
    #[must_use]
    pub const fn is_unbounded(&self) -> bool {
        self.clips.is_empty()
    }

    /// Return whether the admitted entries have an empty intersection.
    #[must_use]
    pub const fn is_effectively_empty(&self) -> bool {
        !self.clips.is_empty() && self.effective_bounds.is_none()
    }

    /// Return the maximum parent depth in the chain.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the conservative effective bounds of the full chain.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return the conservative bounds used by allocation and cell fallback.
    #[must_use]
    pub const fn bounds(&self) -> Option<PaintRect> {
        self.effective_bounds()
    }

    /// Return the conservative effective bounds for one entry.
    #[must_use]
    pub fn effective_bounds_for(&self, id: PaintClipId) -> Option<PaintRect> {
        self.effective_per_clip.get(id).copied().flatten()
    }

    /// Return the parent entry for one clip.
    #[must_use]
    pub fn parent(&self, id: PaintClipId) -> Option<PaintClipId> {
        self.clips.get(id).and_then(|clip| clip.parent())
    }

    /// Validate retained metadata and geometry without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when retained metadata no longer matches the bounded
    /// entries. The private entries make this an invariant check for callers.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let (effective_per_clip, effective_bounds, depth) =
            admit_clip_entries(&self.clips, &self.limits)?;
        if effective_per_clip.as_slice() != self.effective_per_clip.as_ref()
            || effective_bounds != self.effective_bounds
            || depth != self.depth
        {
            return Err(PaintError::invalid("paint clip chain admission metadata is inconsistent"));
        }
        Ok(())
    }

    /// Validate this chain under another paint limit set.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain exceeds the supplied limits.
    pub fn validate_with_limits(&self, limits: PaintLimits) -> Result<(), PaintError> {
        self.effective_bounds_for_limits(limits).map(|_| ())
    }

    /// Recalculate effective bounds under another paint limit set.
    ///
    /// This is used when a chain is embedded in a list with stricter limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain exceeds the supplied limits.
    pub fn effective_bounds_for_limits(
        &self,
        limits: PaintLimits,
    ) -> Result<Option<PaintRect>, PaintError> {
        let (_, effective_bounds, _) = admit_clip_entries(&self.clips, &limits)?;
        Ok(effective_bounds)
    }

    /// Return the conservative effective bounds for one entry.
    #[must_use]
    pub fn bounds_for(&self, id: PaintClipId) -> Option<PaintRect> {
        self.effective_bounds_for(id)
    }
}

impl Default for PaintClipChain {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> IntoIterator for &'a PaintClipChain {
    type Item = &'a PaintClip;
    type IntoIter = std::slice::Iter<'a, PaintClip>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl TryFrom<Vec<PaintClip>> for PaintClipChain {
    type Error = PaintError;

    fn try_from(clips: Vec<PaintClip>) -> Result<Self, Self::Error> {
        Self::from_clips(clips)
    }
}
