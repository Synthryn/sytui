//! Clip shapes, coordinate spaces and corner radii for paint clipping.

use super::{MAX_PAINT_CLIPS, PaintClipChain, PaintError, PaintLimits, PaintRect, PaintTransform};

/// Coordinate space a clip shape is expressed in.
///
/// Metadata only: the clip transform already maps the shape into the chain's shared space.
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

/// One corner: the horizontal and vertical radius of its quarter ellipse.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct CornerRadius {
    /// Radius along the horizontal edge.
    pub x: u32,
    /// Radius along the vertical edge.
    pub y: u32,
}

impl CornerRadius {
    /// A circular corner.
    #[must_use]
    pub const fn circle(radius: u32) -> Self {
        Self { x: radius, y: radius }
    }

    /// Whether the corner is square: CSS needs both radii to round it.
    #[must_use]
    pub const fn is_zero(self) -> bool {
        self.x == 0 || self.y == 0
    }

    /// The radii of the edge `across` and `down` device pixels inside this one.
    #[must_use]
    pub const fn inset(self, across: u32, down: u32) -> Self {
        Self { x: self.x.saturating_sub(across), y: self.y.saturating_sub(down) }
    }

    /// The radii `by` device pixels outside (or, negative, inside) this one; a square corner
    /// stays square.
    #[must_use]
    pub fn grown(self, by: i64) -> Self {
        if self.is_zero() {
            return Self::default();
        }
        let grow = |radius: u32| u32::try_from((i64::from(radius) + by).max(0)).unwrap_or(u32::MAX);
        Self { x: grow(self.x), y: grow(self.y) }
    }
}

/// Corner radii of a rounded rectangle, clockwise from the top-left.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct CornerRadii {
    /// Top-left corner.
    pub top_left: CornerRadius,
    /// Top-right corner.
    pub top_right: CornerRadius,
    /// Bottom-right corner.
    pub bottom_right: CornerRadius,
    /// Bottom-left corner.
    pub bottom_left: CornerRadius,
}

impl CornerRadii {
    /// The same circular radius on every corner.
    #[must_use]
    pub const fn uniform(radius: u32) -> Self {
        Self::circles([radius; 4])
    }

    /// Circular corners, clockwise from the top-left.
    #[must_use]
    pub const fn circles([top_left, top_right, bottom_right, bottom_left]: [u32; 4]) -> Self {
        Self {
            top_left: CornerRadius::circle(top_left),
            top_right: CornerRadius::circle(top_right),
            bottom_right: CornerRadius::circle(bottom_right),
            bottom_left: CornerRadius::circle(bottom_left),
        }
    }

    /// Whether every corner is square.
    #[must_use]
    pub const fn is_zero(self) -> bool {
        self.top_left.is_zero()
            && self.top_right.is_zero()
            && self.bottom_right.is_zero()
            && self.bottom_left.is_zero()
    }

    /// The radii in clockwise order from the top-left.
    #[must_use]
    pub const fn to_array(self) -> [CornerRadius; 4] {
        [self.top_left, self.top_right, self.bottom_right, self.bottom_left]
    }

    /// Change every corner.
    #[must_use]
    pub fn map(self, change: impl Fn(CornerRadius) -> CornerRadius) -> Self {
        Self {
            top_left: change(self.top_left),
            top_right: change(self.top_right),
            bottom_right: change(self.bottom_right),
            bottom_left: change(self.bottom_left),
        }
    }

    /// The radii of the edge inside `top`, `right`, `bottom` and `left` widths of this one, as
    /// CSS curves the inner edge of a border.
    #[must_use]
    pub const fn inset(self, [top, right, bottom, left]: [u32; 4]) -> Self {
        Self {
            top_left: self.top_left.inset(left, top),
            top_right: self.top_right.inset(right, top),
            bottom_right: self.bottom_right.inset(right, bottom),
            bottom_left: self.bottom_left.inset(left, bottom),
        }
    }

    /// The sides of a `width` x `height` box and the radii that lie along each.
    const fn sides(self, width: u32, height: u32) -> [(u32, u32, u32); 4] {
        [
            (width, self.top_left.x, self.top_right.x),
            (height, self.top_right.y, self.bottom_right.y),
            (width, self.bottom_right.x, self.bottom_left.x),
            (height, self.bottom_left.y, self.top_left.y),
        ]
    }

    /// Whether adjacent corners overlap on a side of a `width` x `height` box.
    #[must_use]
    pub fn overlaps(self, width: u32, height: u32) -> bool {
        self.sides(width, height)
            .into_iter()
            .any(|(length, first, second)| u64::from(first) + u64::from(second) > u64::from(length))
    }

    /// Scale the radii down, as CSS does, so adjacent corners on one side
    /// never overlap within a `width` x `height` box.
    #[must_use]
    pub fn fitted(self, width: u32, height: u32) -> Self {
        let mut factor = 1.0_f64;
        for (length, first, second) in self.sides(width, height) {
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
        self.map(|corner| CornerRadius { x: scale(corner.x), y: scale(corner.y) })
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

/// Position of an entry in a [`PaintClipChain`].
pub type PaintClipId = usize;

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
