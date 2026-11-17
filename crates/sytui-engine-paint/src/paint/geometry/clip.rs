use super::{MAX_PAINT_CLIPS, PaintClipChain, PaintError, PaintLimits, PaintRect, PaintTransform};

/// Coordinate space from which a clip shape is expressed.
///
/// The clip transform maps the shape into the chain's shared coordinate
/// space. The space is retained as semantic metadata so a later lowerer can
/// distinguish local, parent, and viewport ownership without changing the
/// bounded geometry calculations performed here.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub enum PaintClipSpace {
    /// Coordinates local to the node that owns the clip.
    #[default]
    Local,
    /// Coordinates inherited from the clip's parent.
    Parent,
    /// Coordinates in the root viewport.
    Viewport,
}

/// Alias for callers using the shorter coordinate-space spelling.
pub type ClipSpace = PaintClipSpace;

/// Alias for callers using the generic paint coordinate-space spelling.
pub type PaintCoordinateSpace = PaintClipSpace;

/// Corner radii of a rounded rectangle, clockwise from the top-left.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct CornerRadii {
    /// Top-left corner radius.
    pub top_left: u32,
    /// Top-right corner radius.
    pub top_right: u32,
    /// Bottom-right corner radius.
    pub bottom_right: u32,
    /// Bottom-left corner radius.
    pub bottom_left: u32,
}

impl CornerRadii {
    /// The same radius on every corner.
    #[must_use]
    pub const fn uniform(radius: u32) -> Self {
        Self { top_left: radius, top_right: radius, bottom_right: radius, bottom_left: radius }
    }

    /// Whether every corner is square.
    #[must_use]
    pub const fn is_zero(self) -> bool {
        self.top_left == 0 && self.top_right == 0 && self.bottom_right == 0 && self.bottom_left == 0
    }

    /// The largest corner radius.
    #[must_use]
    pub const fn max(self) -> u32 {
        let top = if self.top_left > self.top_right { self.top_left } else { self.top_right };
        let bottom =
            if self.bottom_left > self.bottom_right { self.bottom_left } else { self.bottom_right };
        if top > bottom { top } else { bottom }
    }

    /// The radii in clockwise order from the top-left.
    #[must_use]
    pub const fn to_array(self) -> [u32; 4] {
        [self.top_left, self.top_right, self.bottom_right, self.bottom_left]
    }

    /// Scale the radii down, as CSS does, so adjacent corners on one side
    /// never overlap within a `width` x `height` box.
    #[must_use]
    pub fn fitted(self, width: u32, height: u32) -> Self {
        let sides = [
            (width, self.top_left, self.top_right),
            (height, self.top_right, self.bottom_right),
            (width, self.bottom_right, self.bottom_left),
            (height, self.bottom_left, self.top_left),
        ];
        let mut factor = 1.0_f64;
        for (length, first, second) in sides {
            let sum = u64::from(first) + u64::from(second);
            if sum > u64::from(length) {
                #[expect(clippy::cast_precision_loss, reason = "radii and sides are small")]
                let ratio = f64::from(length) / sum as f64;
                factor = factor.min(ratio);
            }
        }
        if factor >= 1.0 {
            return self;
        }
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a scaled radius is non-negative and no larger than the original"
        )]
        let scale = |radius: u32| (f64::from(radius) * factor).floor() as u32;
        Self {
            top_left: scale(self.top_left),
            top_right: scale(self.top_right),
            bottom_right: scale(self.bottom_right),
            bottom_left: scale(self.bottom_left),
        }
    }
}

/// Conservative shape retained by an immutable clip chain.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintClipShape {
    /// An axis-aligned rectangular clip.
    Rect(PaintRect),
    /// A rounded rectangular clip. Its outer rectangle is used for bounds.
    RoundedRect {
        /// Outer rectangle of the rounded clip.
        bounds: PaintRect,
        /// Corner radii.
        radii: CornerRadii,
    },
    /// A clip that contains no points.
    Empty,
}

impl PaintClipShape {
    /// Construct an axis-aligned rectangular shape.
    #[must_use]
    pub const fn rect(bounds: PaintRect) -> Self {
        Self::Rect(bounds)
    }

    /// Construct a rounded rectangular shape.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32) -> Self {
        Self::RoundedRect { bounds, radii: CornerRadii::uniform(radius) }
    }

    /// Construct a rounded rectangular shape with independent corners.
    #[must_use]
    pub const fn rounded_rect_corners(bounds: PaintRect, radii: CornerRadii) -> Self {
        Self::RoundedRect { bounds, radii }
    }

    /// Construct an explicitly empty shape.
    #[must_use]
    pub const fn empty() -> Self {
        Self::Empty
    }

    /// Return the shape kind.
    #[must_use]
    pub const fn kind(self) -> PaintClipKind {
        match self {
            Self::Rect(_) => PaintClipKind::Rect,
            Self::RoundedRect { .. } => PaintClipKind::RoundedRect,
            Self::Empty => PaintClipKind::Empty,
        }
    }

    /// Return the conservative outer bounds, if the shape is non-empty.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        match self {
            Self::Rect(bounds) | Self::RoundedRect { bounds, .. } => Some(bounds),
            Self::Empty => None,
        }
    }

    /// Return the corner radii, if this is a rounded rectangle.
    #[must_use]
    pub const fn radii(self) -> Option<CornerRadii> {
        match self {
            Self::RoundedRect { radii, .. } => Some(radii),
            Self::Rect(_) | Self::Empty => None,
        }
    }
}

/// Stable kind of a clip shape.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintClipKind {
    /// An axis-aligned rectangular clip.
    Rect,
    /// A rounded rectangular clip.
    RoundedRect,
    /// An explicitly empty clip.
    Empty,
}

/// Alias for callers using the shorter clip-shape spelling.
pub type ClipShape = PaintClipShape;

/// Alias for callers using the shorter immutable-chain spelling.
pub type ClipChain = PaintClipChain;

/// Alias for callers using the explicit coordinate-space spelling.
pub type ClipCoordinateSpace = PaintClipSpace;

/// Position of an entry in a [`PaintClipChain`].
pub type PaintClipId = usize;

/// Alias for callers using the shorter clip identifier spelling.
pub type ClipId = PaintClipId;

/// Alias for callers using the entry spelling.
pub type PaintClipEntry = PaintClip;

/// Alias for callers using the node spelling.
pub type PaintClipNode = PaintClip;

/// One immutable clip-chain entry.
///
/// A parent is an index into the same chain. Chains only admit parents that
/// have already been written, which makes cycles unrepresentable after
/// admission and keeps effective-bound calculation iterative and bounded.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PaintClip {
    shape: PaintClipShape,
    transform: PaintTransform,
    space: PaintClipSpace,
    parent: Option<PaintClipId>,
}

impl PaintClip {
    /// Construct a clip entry from a shape in local coordinates.
    #[must_use]
    pub const fn new(shape: PaintClipShape) -> Self {
        Self {
            shape,
            transform: PaintTransform::identity(),
            space: PaintClipSpace::Local,
            parent: None,
        }
    }

    /// Construct a rectangular clip entry.
    #[must_use]
    pub const fn rect(bounds: PaintRect) -> Self {
        Self::new(PaintClipShape::rect(bounds))
    }

    /// Construct a rounded rectangular clip entry.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32) -> Self {
        Self::new(PaintClipShape::rounded_rect(bounds, radius))
    }

    /// Construct a rounded rectangular clip entry with independent corners.
    #[must_use]
    pub const fn rounded_rect_corners(bounds: PaintRect, radii: CornerRadii) -> Self {
        Self::new(PaintClipShape::rounded_rect_corners(bounds, radii))
    }

    /// Construct an explicitly empty clip entry.
    #[must_use]
    pub const fn empty() -> Self {
        Self::new(PaintClipShape::empty())
    }

    /// Replace the parent entry.
    #[must_use]
    pub const fn with_parent(mut self, parent: PaintClipId) -> Self {
        self.parent = Some(parent);
        self
    }

    /// Replace the optional parent entry.
    #[must_use]
    pub const fn with_parent_option(mut self, parent: Option<PaintClipId>) -> Self {
        self.parent = parent;
        self
    }

    /// Make this entry a root entry.
    #[must_use]
    pub const fn without_parent(mut self) -> Self {
        self.parent = None;
        self
    }

    /// Replace the shape-to-chain transform.
    #[must_use]
    pub const fn with_transform(mut self, transform: PaintTransform) -> Self {
        self.transform = transform;
        self
    }

    /// Replace the source coordinate space.
    #[must_use]
    pub const fn with_space(mut self, space: PaintClipSpace) -> Self {
        self.space = space;
        self
    }

    /// Replace the source coordinate space.
    #[must_use]
    pub const fn with_coordinate_space(self, space: PaintClipSpace) -> Self {
        self.with_space(space)
    }

    /// Return the retained shape.
    #[must_use]
    pub const fn shape(self) -> PaintClipShape {
        self.shape
    }

    /// Return the conservative source bounds, if non-empty.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        self.shape.bounds()
    }

    /// Return the shape kind.
    #[must_use]
    pub const fn kind(self) -> PaintClipKind {
        self.shape.kind()
    }

    /// Return the source coordinate space.
    #[must_use]
    pub const fn space(self) -> PaintClipSpace {
        self.space
    }

    /// Return the source coordinate space.
    #[must_use]
    pub const fn coordinate_space(self) -> PaintClipSpace {
        self.space()
    }

    /// Return the shape-to-chain transform.
    #[must_use]
    pub const fn transform(self) -> PaintTransform {
        self.transform
    }

    /// Return the optional parent entry.
    #[must_use]
    pub const fn parent(self) -> Option<PaintClipId> {
        self.parent
    }
}

/// A bounded builder for immutable clip chains.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChainBuilder {
    clips: Vec<PaintClip>,
    limits: PaintLimits,
}

impl PaintClipChainBuilder {
    /// Construct a builder with default paint limits.
    #[must_use]
    pub fn new() -> Self {
        Self { clips: Vec::new(), limits: PaintLimits::default() }
    }

    /// Construct a builder with explicit paint limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self { clips: Vec::new(), limits })
    }

    /// Append a clip below the current last entry when it has no parent.
    ///
    /// Explicit parents are preserved. This is the compact form for the
    /// common linear nested chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push(&mut self, clip: PaintClip) -> Result<PaintClipId, PaintError> {
        let clip = if clip.parent().is_none() && !self.clips.is_empty() {
            clip.with_parent(self.clips.len().saturating_sub(1))
        } else {
            clip
        };
        self.push_with_parent(clip, clip.parent())
    }

    /// Append a root clip without inheriting the current last entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push_root(&mut self, clip: PaintClip) -> Result<PaintClipId, PaintError> {
        self.push_with_parent(clip, None)
    }

    /// Append a clip with an explicit parent.
    ///
    /// # Errors
    ///
    /// Returns an error when the clip bound is exceeded.
    pub fn push_with_parent(
        &mut self,
        clip: PaintClip,
        parent: Option<PaintClipId>,
    ) -> Result<PaintClipId, PaintError> {
        if self.clips.len() >= self.limits.max_nodes || self.clips.len() >= MAX_PAINT_CLIPS {
            return Err(PaintError::limit(format!(
                "paint clip chain exceeds maximum {} entries",
                self.limits.max_nodes.min(MAX_PAINT_CLIPS)
            )));
        }
        let index = self.clips.len();
        self.clips.push(clip.with_parent_option(parent));
        Ok(index)
    }

    /// Finish admission and return an immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when a clip, parent, transform, or depth is invalid.
    pub fn finish(self) -> Result<PaintClipChain, PaintError> {
        PaintClipChain::from_clips_with_limits(self.clips, self.limits)
    }

    /// Return the number of pending entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.clips.len()
    }

    /// Return whether no entries are pending.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.clips.is_empty()
    }

    /// Return the configured limits.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }
}

impl Default for PaintClipChainBuilder {
    fn default() -> Self {
        Self::new()
    }
}
