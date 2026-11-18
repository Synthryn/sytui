//! Bounded retained-tree invalidation state.

/// The largest revision representable by the native invalidation boundary.
pub const MAX_INVALIDATION_REVISION: u64 = u64::MAX;

/// A monotonically increasing committed engine revision.
pub type InvalidationRevision = u64;

/// Alias used by consumers that treat invalidation as the engine revision.
pub type EngineRevision = InvalidationRevision;

/// One retained work category that can be invalidated independently.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DirtyKind {
    /// Retained parent/child and sibling relationships changed.
    Structural,
    /// Geometry or ancestor-dependent layout inputs changed.
    Layout,
    /// Text content or text-derived measurements changed.
    Text,
    /// Visible styling or paint inputs changed.
    Paint,
    /// Accessibility and semantic metadata changed.
    Semantics,
    /// Pointer-target and interaction geometry inputs changed.
    HitTest,
}

impl DirtyKind {
    /// Returns every category in stable order.
    pub const ALL: [Self; 6] =
        [Self::Structural, Self::Layout, Self::Text, Self::Paint, Self::Semantics, Self::HitTest];

    /// Returns the flag corresponding to this category.
    #[must_use]
    pub const fn flag(self) -> DirtyFlags {
        match self {
            Self::Structural => DirtyFlags::STRUCTURAL,
            Self::Layout => DirtyFlags::LAYOUT,
            Self::Text => DirtyFlags::TEXT,
            Self::Paint => DirtyFlags::PAINT,
            Self::Semantics => DirtyFlags::SEMANTICS,
            Self::HitTest => DirtyFlags::HIT_TEST,
        }
    }
}

/// A compact set of retained work categories.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct DirtyFlags(u8);

impl DirtyFlags {
    /// No retained work is dirty.
    pub const NONE: Self = Self(0);
    /// Structural relationships need rebuilding.
    pub const STRUCTURAL: Self = Self(1 << 0);
    /// Layout inputs need recomputation.
    pub const LAYOUT: Self = Self(1 << 1);
    /// Text inputs need recomputation.
    pub const TEXT: Self = Self(1 << 2);
    /// Paint inputs need recomputation.
    pub const PAINT: Self = Self(1 << 3);
    /// Semantic inputs need recomputation.
    pub const SEMANTICS: Self = Self(1 << 4);
    /// Hit-test inputs need rebuilding.
    pub const HIT_TEST: Self = Self(1 << 5);
    /// Every retained work category.
    pub const ALL: Self = Self(
        Self::STRUCTURAL.0
            | Self::LAYOUT.0
            | Self::TEXT.0
            | Self::PAINT.0
            | Self::SEMANTICS.0
            | Self::HIT_TEST.0,
    );

    /// Creates a set containing one category.
    #[must_use]
    pub const fn from_kind(kind: DirtyKind) -> Self {
        kind.flag()
    }

    /// Returns whether no category is present.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// Returns whether all categories in `other` are present.
    #[must_use]
    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    /// Returns whether at least one category in `other` is present.
    #[must_use]
    pub const fn intersects(self, other: Self) -> bool {
        self.0 & other.0 != 0
    }

    /// Returns the union of two category sets.
    #[must_use]
    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    /// Returns the categories in `self` but not in `other`.
    #[must_use]
    pub const fn difference(self, other: Self) -> Self {
        Self(self.0 & !other.0)
    }

    /// Inserts all categories in `other`.
    #[must_use]
    pub const fn with(self, other: Self) -> Self {
        self.union(other)
    }

    /// Iterates categories in stable order.
    pub fn iter(self) -> impl Iterator<Item = DirtyKind> {
        DirtyKind::ALL.into_iter().filter(move |kind| self.contains(kind.flag()))
    }
}

impl std::ops::BitOr for DirtyFlags {
    type Output = Self;

    fn bitor(self, rhs: Self) -> Self::Output {
        self.union(rhs)
    }
}

impl std::ops::BitOrAssign for DirtyFlags {
    fn bitor_assign(&mut self, rhs: Self) {
        *self = self.union(rhs);
    }
}

impl std::ops::BitAnd for DirtyFlags {
    type Output = Self;

    fn bitand(self, rhs: Self) -> Self::Output {
        Self(self.0 & rhs.0)
    }
}

/// Dirty categories and the committed revision that last changed each one.
///
/// Clearing categories does not rewind their revisions. This makes a cleared
/// snapshot safe to compare with later work while preserving a bounded,
/// monotonic invalidation history for each category.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct DirtyState {
    flags: DirtyFlags,
    structural_revision: InvalidationRevision,
    layout_revision: InvalidationRevision,
    text_revision: InvalidationRevision,
    paint_revision: InvalidationRevision,
    semantics_revision: InvalidationRevision,
    hit_test_revision: InvalidationRevision,
}

impl DirtyState {
    /// Returns the currently uncleared categories.
    #[must_use]
    pub const fn flags(self) -> DirtyFlags {
        self.flags
    }

    /// Alias for [`Self::flags`].
    #[must_use]
    pub const fn dirty_flags(self) -> DirtyFlags {
        self.flags()
    }

    /// Returns whether any retained work is currently dirty.
    #[must_use]
    pub const fn is_dirty(self) -> bool {
        !self.flags.is_empty()
    }

    /// Returns whether one category is currently dirty.
    #[must_use]
    pub const fn is_dirty_kind(self, kind: DirtyKind) -> bool {
        self.flags.contains(kind.flag())
    }

    /// Returns the revision that last dirtied any category in this state.
    #[must_use]
    pub const fn revision(self) -> InvalidationRevision {
        let mut revision = self.structural_revision;
        if self.layout_revision > revision {
            revision = self.layout_revision;
        }
        if self.text_revision > revision {
            revision = self.text_revision;
        }
        if self.paint_revision > revision {
            revision = self.paint_revision;
        }
        if self.semantics_revision > revision {
            revision = self.semantics_revision;
        }
        if self.hit_test_revision > revision {
            revision = self.hit_test_revision;
        }
        revision
    }

    /// Returns the revision that last dirtied `kind`.
    #[must_use]
    pub const fn revision_for(self, kind: DirtyKind) -> InvalidationRevision {
        match kind {
            DirtyKind::Structural => self.structural_revision,
            DirtyKind::Layout => self.layout_revision,
            DirtyKind::Text => self.text_revision,
            DirtyKind::Paint => self.paint_revision,
            DirtyKind::Semantics => self.semantics_revision,
            DirtyKind::HitTest => self.hit_test_revision,
        }
    }

    /// Returns the structural invalidation revision.
    #[must_use]
    pub const fn structural_revision(self) -> InvalidationRevision {
        self.structural_revision
    }

    /// Returns the layout invalidation revision.
    #[must_use]
    pub const fn layout_revision(self) -> InvalidationRevision {
        self.layout_revision
    }

    /// Returns the text invalidation revision.
    #[must_use]
    pub const fn text_revision(self) -> InvalidationRevision {
        self.text_revision
    }

    /// Returns the paint invalidation revision.
    #[must_use]
    pub const fn paint_revision(self) -> InvalidationRevision {
        self.paint_revision
    }

    /// Returns the semantics invalidation revision.
    #[must_use]
    pub const fn semantics_revision(self) -> InvalidationRevision {
        self.semantics_revision
    }

    /// Returns the hit-test invalidation revision.
    #[must_use]
    pub const fn hit_test_revision(self) -> InvalidationRevision {
        self.hit_test_revision
    }

    /// Set `flags` and stamp each flagged kind with `revision`.
    pub fn mark(&mut self, flags: DirtyFlags, revision: InvalidationRevision) {
        self.flags |= flags;
        for kind in flags.iter() {
            match kind {
                DirtyKind::Structural => self.structural_revision = revision,
                DirtyKind::Layout => self.layout_revision = revision,
                DirtyKind::Text => self.text_revision = revision,
                DirtyKind::Paint => self.paint_revision = revision,
                DirtyKind::Semantics => self.semantics_revision = revision,
                DirtyKind::HitTest => self.hit_test_revision = revision,
            }
        }
    }

    /// Clear `flags`; the revisions stay.
    pub fn clear(&mut self, flags: DirtyFlags) {
        self.flags = self.flags.difference(flags);
    }
}

/// Alias emphasizing that this state is attached to one retained node.
pub type NodeInvalidation = DirtyState;

/// Alias for callers that use invalidation rather than dirty terminology.
pub type InvalidationState = DirtyState;
