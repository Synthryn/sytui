use super::{
    types::{
        MAX_PAINT_CLIPS, MAX_PAINT_DIMENSION, PAINT_TRANSFORM_IDENTITY, PaintError, PaintLimits,
    },
    validation::{admit_clip_entries, validate_point, validate_rect, validate_transform},
};

/// A signed point in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintPoint {
    /// Horizontal coordinate.
    pub x: i32,
    /// Vertical coordinate.
    pub y: i32,
}

impl PaintPoint {
    /// Construct a point without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }

    /// Validate this point against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either coordinate is outside the paint bound.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_point(self, MAX_PAINT_DIMENSION, "paint point")
    }
}

/// A non-empty signed rectangle in renderer-neutral coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct PaintRect {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PaintRect {
    /// Construct a rectangle without applying admission limits.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Construct and validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn try_new(x: i32, y: i32, width: u32, height: u32) -> Result<Self, PaintError> {
        let rect = Self::new(x, y, width, height);
        rect.validate()?;
        Ok(rect)
    }

    /// Validate against default paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the rectangle is empty or exceeds paint bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_rect(self, MAX_PAINT_DIMENSION, "paint rectangle")
    }
}

/// A color the author named from the terminal's own palette.
///
/// RGBA cannot say "the terminal's blue" or "the terminal's foreground", so a
/// color keeps the name next to the RGB it resolves to; backends that can
/// address the palette use it, the rest paint the RGB.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum PaletteColor {
    /// The terminal's own foreground or background; no RGB is known.
    Default,
    /// One of the sixteen base ANSI colors.
    Ansi16(u8),
    /// One of the 256 indexed ANSI colors.
    Ansi256(u8),
}

/// An RGBA color independent of terminal color depth.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct PaintColor {
    /// Red channel.
    pub red: u8,
    /// Green channel.
    pub green: u8,
    /// Blue channel.
    pub blue: u8,
    /// Alpha channel (0 is transparent and 255 is opaque).
    pub alpha: u8,
    /// The terminal palette entry the author named, when there was one.
    ///
    /// [`PaletteColor::Default`] colors carry no RGBA: pixel paint draws
    /// nothing for them. Cell paint fills with the terminal's own background,
    /// clearing what lies beneath, and draws a border in the terminal's own
    /// foreground.
    pub palette: Option<PaletteColor>,
}

impl PaintColor {
    /// Construct an opaque RGB color.
    #[must_use]
    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: u8::MAX, palette: None }
    }

    /// Construct an RGBA color.
    #[must_use]
    pub const fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> Self {
        Self { red, green, blue, alpha, palette: None }
    }

    /// The terminal's own foreground or background, as authored with `default`.
    #[must_use]
    pub const fn terminal_default() -> Self {
        Self { red: 0, green: 0, blue: 0, alpha: 0, palette: Some(PaletteColor::Default) }
    }

    /// Record the palette entry this color was named by.
    #[must_use]
    pub const fn with_palette(mut self, palette: PaletteColor) -> Self {
        self.palette = Some(palette);
        self
    }
}

/// One normalized color stop in a gradient.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GradientStop {
    /// Position in the inclusive range `0..=10_000`.
    pub position: u16,
    /// Color at this position.
    pub color: PaintColor,
}

impl GradientStop {
    /// Construct a gradient stop. Position validation occurs on node admission.
    #[must_use]
    pub const fn new(position: u16, color: PaintColor) -> Self {
        Self { position, color }
    }
}

/// Affine transform with integer coefficients.
///
/// A point (x, y) maps to (m11*x + m21*y + tx, m12*x + m22*y + ty).
/// Integer coefficients keep cell and graphics lowerers deterministic.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PaintTransform {
    /// Horizontal contribution from x.
    pub m11: i32,
    /// Vertical contribution from x.
    pub m12: i32,
    /// Horizontal contribution from y.
    pub m21: i32,
    /// Vertical contribution from y.
    pub m22: i32,
    /// Horizontal translation.
    pub tx: i32,
    /// Vertical translation.
    pub ty: i32,
}

impl PaintTransform {
    /// Construct an affine transform without applying admission limits.
    #[must_use]
    pub const fn new(m11: i32, m12: i32, m21: i32, m22: i32, tx: i32, ty: i32) -> Self {
        Self { m11, m12, m21, m22, tx, ty }
    }

    /// Return the identity transform.
    #[must_use]
    pub const fn identity() -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, 0, 0)
    }

    /// Return an integer translation transform.
    #[must_use]
    pub const fn translation(x: i32, y: i32) -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, x, y)
    }

    /// Return an integer scale transform.
    #[must_use]
    pub const fn scale(x: i32, y: i32) -> Self {
        Self::new(x, 0, 0, y, 0, 0)
    }

    /// Validate coefficients and translations against default bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a coefficient or translation is outside bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_transform(self, MAX_PAINT_DIMENSION)
    }

    /// Apply with checked arithmetic.
    ///
    /// # Errors
    ///
    /// Returns an error when the transformed point cannot be represented.
    pub fn apply(self, point: PaintPoint) -> Result<PaintPoint, PaintError> {
        let x = i64::from(self.m11)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m21) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.tx)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform horizontal coordinate overflowed")
            })?;
        let y = i64::from(self.m12)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m22) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.ty)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform vertical coordinate overflowed")
            })?;
        let x = i32::try_from(x).map_err(|_| {
            PaintError::overflow("paint transform horizontal coordinate overflowed")
        })?;
        let y = i32::try_from(y)
            .map_err(|_| PaintError::overflow("paint transform vertical coordinate overflowed"))?;
        Ok(PaintPoint::new(x, y))
    }
}

impl Default for PaintTransform {
    fn default() -> Self {
        Self::identity()
    }
}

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

/// Metadata retained for later stacking resolution.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct StackingMetadata {
    /// Author-provided z-index.
    pub z_index: i32,
    /// Stable source order used to break equal z-indices.
    pub order: u64,
    /// Whether this node starts an isolated stacking context.
    pub context: bool,
}

impl StackingMetadata {
    /// Construct stacking metadata for a paint node.
    #[must_use]
    pub const fn new(z_index: i32, order: u64, context: bool) -> Self {
        Self { z_index, order, context }
    }

    /// Construct metadata for an isolated stacking context.
    #[must_use]
    pub const fn isolated(z_index: i32, order: u64) -> Self {
        Self::new(z_index, order, true)
    }

    /// Replace the signed z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace the stable source-order hint.
    #[must_use]
    pub const fn with_order(mut self, order: u64) -> Self {
        self.order = order;
        self
    }

    /// Alias for [`Self::with_order`].
    #[must_use]
    pub const fn with_source_order(self, order: u64) -> Self {
        self.with_order(order)
    }

    /// Replace the isolation flag.
    #[must_use]
    pub const fn with_isolation(mut self, isolated: bool) -> Self {
        self.context = isolated;
        self
    }

    /// Return whether the metadata starts an isolated context.
    #[must_use]
    pub const fn is_isolated(self) -> bool {
        self.context
    }

    /// Alias for [`Self::is_isolated`].
    #[must_use]
    pub const fn isolation(self) -> bool {
        self.is_isolated()
    }
}

/// Paint-prefixed spelling for `StackingMetadata`.
pub type PaintStacking = StackingMetadata;

/// The square each rounded corner of `bounds` occupies, with the radius the
/// rasterizer uses (clamped to half the shorter side).
pub(crate) fn corner_squares(
    bounds: PaintRect,
    radii: CornerRadii,
) -> impl Iterator<Item = PaintRect> {
    let limit = bounds.width.min(bounds.height).div_ceil(2);
    [
        (radii.top_left, false, false),
        (radii.top_right, true, false),
        (radii.bottom_right, true, true),
        (radii.bottom_left, false, true),
    ]
    .into_iter()
    .filter_map(move |(radius, at_right, at_bottom)| {
        let radius = radius.min(limit);
        if radius == 0 {
            return None;
        }
        let inset = |length: u32| i32::try_from(length - radius).ok();
        let x = if at_right { bounds.x.checked_add(inset(bounds.width)?)? } else { bounds.x };
        let y = if at_bottom { bounds.y.checked_add(inset(bounds.height)?)? } else { bounds.y };
        Some(PaintRect::new(x, y, radius, radius))
    })
}

/// Sub-pixel units per device pixel in the arc test: quarters keep the
/// half-pixel radius clamp exact and leave room for the slack.
const ARC_UNITS: i64 = 4;

/// Whether a `bounds` box rounded by `radii` contains `inner`, which lies
/// within `bounds`: a rounded clip then cuts `inner` exactly as its bounding
/// rectangle does. A crossing of up to a quarter pixel counts as inside: no
/// glyph inks the very corner of its cell.
pub(crate) fn arcs_clear_of(bounds: PaintRect, radii: CornerRadii, inner: PaintRect) -> bool {
    let scaled = |origin: i32, extent: u32| {
        let start = ARC_UNITS * i64::from(origin);
        (start, start + ARC_UNITS * i64::from(extent))
    };
    let ((left, right), (top, bottom)) =
        (scaled(bounds.x, bounds.width), scaled(bounds.y, bounds.height));
    let ((inner_left, inner_right), (inner_top, inner_bottom)) =
        (scaled(inner.x, inner.width), scaled(inner.y, inner.height));
    // The rasterizer clamps a radius to half the shorter side.
    let limit = ARC_UNITS / 2 * i64::from(bounds.width.min(bounds.height));
    // A convex shape contains a rectangle when it contains its corners, and
    // only the corner of `inner` nearest an arc can lie beyond it.
    [
        (radii.top_left, left, top, 1, 1, inner_left, inner_top),
        (radii.top_right, right, top, -1, 1, inner_right, inner_top),
        (radii.bottom_right, right, bottom, -1, -1, inner_right, inner_bottom),
        (radii.bottom_left, left, bottom, 1, -1, inner_left, inner_bottom),
    ]
    .into_iter()
    .all(|(radius, corner_x, corner_y, toward_x, toward_y, x, y)| {
        let radius = (ARC_UNITS * i64::from(radius)).min(limit);
        let (center_x, center_y) = (corner_x + toward_x * radius, corner_y + toward_y * radius);
        let (beyond_x, beyond_y) = ((center_x - x) * toward_x, (center_y - y) * toward_y);
        if beyond_x <= 0 || beyond_y <= 0 {
            return true;
        }
        let reach = radius + 1;
        beyond_x * beyond_x + beyond_y * beyond_y <= reach * reach
    })
}

#[cfg(test)]
mod arc_tests {
    use super::{CornerRadii, PaintRect, arcs_clear_of};

    const BOX: PaintRect = PaintRect::new(0, 0, 100, 40);

    #[test]
    fn a_rectangle_is_inside_until_its_nearest_corner_passes_the_arc() {
        let radii = CornerRadii::uniform(20);
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(20, 0, 60, 40)), "between the arcs");
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(6, 6, 10, 10)), "tucked under the arc");
        assert!(!arcs_clear_of(BOX, radii, PaintRect::new(2, 2, 10, 10)), "past the top-left arc");
        assert!(
            !arcs_clear_of(BOX, radii, PaintRect::new(88, 28, 10, 10)),
            "past the bottom-right arc"
        );
    }

    #[test]
    fn only_a_rounded_corner_can_cut() {
        let radii = CornerRadii { top_left: 20, top_right: 0, bottom_right: 0, bottom_left: 0 };
        assert!(arcs_clear_of(BOX, radii, PaintRect::new(90, 0, 10, 10)), "a square corner");
        assert!(!arcs_clear_of(BOX, radii, PaintRect::new(0, 0, 10, 10)), "the rounded one");
    }

    #[test]
    fn a_crossing_of_a_fraction_of_a_pixel_counts_as_inside() {
        // A 38-pixel-tall pill has 19-pixel arcs; a cell starting 18 pixels in
        // crosses the arc by a fraction of a pixel at its corner.
        let pill = PaintRect::new(0, 0, 180, 38);
        let radii = CornerRadii::uniform(19);
        assert!(arcs_clear_of(pill, radii, PaintRect::new(18, 0, 18, 38)));
        assert!(
            !arcs_clear_of(pill, radii, PaintRect::new(12, 0, 18, 38)),
            "where the arc is a pixel deep"
        );
        let hairline = CornerRadii::uniform(1);
        assert!(!arcs_clear_of(BOX, hairline, BOX), "a one-pixel radius still cuts the box corner");
    }
}
