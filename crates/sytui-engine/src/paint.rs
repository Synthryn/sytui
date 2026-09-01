//! Bounded, renderer-neutral paint intermediate representation.
//!
//! Paint nodes contain no terminal protocol values, terminal handles, or
//! escape bytes. Native text and cells refer to caller-owned resources by
//! stable identities; raster-capable nodes carry only geometry and paint
//! values. Clip and transform nodes retain children so every renderer can
//! consume one canonical preorder stream.

use std::{collections::BTreeSet, fmt, num::NonZeroU64, slice::Iter};

use crate::layout::{MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES};

/// Maximum nodes in one list, including nested children.
pub const MAX_PAINT_NODES: usize = MAX_LAYOUT_NODES;
/// Maximum nested clip/transform depth.
pub const MAX_PAINT_DEPTH: usize = MAX_LAYOUT_DEPTH;
/// Maximum absolute coordinate and dimension.
pub const MAX_PAINT_DIMENSION: u32 = MAX_LAYOUT_DIMENSION;
/// Maximum gradient stops in one gradient.
pub const MAX_PAINT_GRADIENT_STOPS: usize = 256;
/// Maximum affine coefficient magnitude.
pub const MAX_PAINT_TRANSFORM_COMPONENT: i32 = 1_000_000;
/// Integer coefficient used by identity transforms.
pub const PAINT_TRANSFORM_IDENTITY: i32 = 1;
/// Maximum normalized gradient position.
pub const MAX_GRADIENT_POSITION: u16 = 10_000;

/// Classification for paint admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintErrorKind {
    /// A value violates the paint schema.
    InvalidInput,
    /// Geometry is outside the bounded paint coordinate space.
    InvalidGeometry,
    /// A resource reference is invalid.
    InvalidResource,
    /// A node, depth, or collection bound was exceeded.
    LimitExceeded,
    /// Checked geometry arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned when paint data cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintError {
    kind: PaintErrorKind,
    message: String,
}

impl PaintError {
    fn new(kind: PaintErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidInput, message)
    }

    fn geometry(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidGeometry, message)
    }

    fn resource(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::InvalidResource, message)
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::LimitExceeded, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self::new(PaintErrorKind::ArithmeticOverflow, message)
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> PaintErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for PaintError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PaintError {}

/// Bounds applied while admitting one paint list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintLimits {
    /// Maximum total nodes, including nested children.
    pub max_nodes: usize,
    /// Maximum clip/transform nesting depth.
    pub max_depth: usize,
    /// Maximum absolute coordinate and dimension.
    pub max_dimension: u32,
}

impl PaintLimits {
    /// Construct and validate paint limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds the engine-wide bound.
    pub fn new(max_nodes: usize, max_depth: usize, max_dimension: u32) -> Result<Self, PaintError> {
        let limits = Self { max_nodes, max_depth, max_dimension };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate limits against engine-wide paint bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a limit is zero or exceeds the engine-wide bound.
    pub fn validate(self) -> Result<(), PaintError> {
        if self.max_nodes == 0 {
            return Err(PaintError::invalid("paint node limit must be non-zero"));
        }
        if self.max_nodes > MAX_PAINT_NODES {
            return Err(PaintError::limit(format!(
                "paint node limit {} exceeds maximum {}",
                self.max_nodes, MAX_PAINT_NODES
            )));
        }
        if self.max_depth == 0 {
            return Err(PaintError::invalid("paint depth limit must be non-zero"));
        }
        if self.max_depth > MAX_PAINT_DEPTH {
            return Err(PaintError::limit(format!(
                "paint depth limit {} exceeds maximum {}",
                self.max_depth, MAX_PAINT_DEPTH
            )));
        }
        if self.max_dimension == 0 {
            return Err(PaintError::invalid("paint dimension limit must be non-zero"));
        }
        if self.max_dimension > MAX_PAINT_DIMENSION {
            return Err(PaintError::limit(format!(
                "paint dimension limit {} exceeds maximum {}",
                self.max_dimension, MAX_PAINT_DIMENSION
            )));
        }
        Ok(())
    }
}

impl Default for PaintLimits {
    fn default() -> Self {
        Self {
            max_nodes: MAX_PAINT_NODES,
            max_depth: MAX_PAINT_DEPTH,
            max_dimension: MAX_PAINT_DIMENSION,
        }
    }
}

/// Stable renderer-neutral identity for a retained paint resource.
///
/// This identity names caller-owned data such as a text frame, cell surface,
/// or image. It is not a terminal resource ID.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintResourceRef(NonZeroU64);

impl PaintResourceRef {
    /// Construct a non-zero resource reference.
    ///
    /// # Errors
    ///
    /// Returns an error when value is zero.
    pub fn new(value: u64) -> Result<Self, PaintError> {
        NonZeroU64::new(value)
            .map(Self)
            .ok_or_else(|| PaintError::resource("paint resource reference must be non-zero"))
    }

    /// Return the stable numeric identity.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

impl TryFrom<u64> for PaintResourceRef {
    type Error = PaintError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

/// Short spelling for `PaintResourceRef`.
pub type ResourceRef = PaintResourceRef;
/// Identity spelling for `PaintResourceRef`.
pub type PaintResourceId = PaintResourceRef;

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
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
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
}

impl PaintColor {
    /// Construct an opaque RGB color.
    #[must_use]
    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: u8::MAX }
    }

    /// Construct an RGBA color.
    #[must_use]
    pub const fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> Self {
        Self { red, green, blue, alpha }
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

/// Paint-prefixed spelling for `StackingMetadata`.
pub type PaintStacking = StackingMetadata;

/// A reference to native text positioned in the paint stream.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeTextAnchor {
    /// Stable text resource reference.
    pub resource: PaintResourceRef,
    /// Bounds reserved by the text resource.
    pub bounds: PaintRect,
    /// Baseline in paint coordinates.
    pub baseline: i32,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl NativeTextAnchor {
    /// Construct an anchor with default baseline and stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            baseline: 0,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace the baseline.
    #[must_use]
    pub const fn with_baseline(mut self, baseline: i32) -> Self {
        self.baseline = baseline;
        self
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A native cell surface referenced from the paint stream.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellSurface {
    /// Stable cell-surface resource reference.
    pub resource: PaintResourceRef,
    /// Bounds reserved by the surface.
    pub bounds: PaintRect,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl CellSurface {
    /// Construct a cell surface with default stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A solid rectangle paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rect {
    /// Rectangle geometry.
    pub bounds: PaintRect,
    /// Fill color.
    pub fill: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Rect {
    /// Construct a rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, fill: PaintColor) -> Self {
        Self { bounds, fill, stacking: StackingMetadata { z_index: 0, order: 0, context: false } }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A rounded solid rectangle paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundedRect {
    /// Rectangle geometry.
    pub bounds: PaintRect,
    /// Radius shared by all four corners.
    pub radius: u32,
    /// Fill color.
    pub fill: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl RoundedRect {
    /// Construct a rounded rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, radius: u32, fill: PaintColor) -> Self {
        Self {
            bounds,
            radius,
            fill,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A linear gradient paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Gradient {
    /// Gradient output geometry.
    pub bounds: PaintRect,
    /// Start point.
    pub start: PaintPoint,
    /// End point.
    pub end: PaintPoint,
    /// Ordered normalized stops.
    pub stops: Vec<GradientStop>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Gradient {
    /// Construct a linear gradient with default stacking metadata.
    #[must_use]
    pub fn new(
        bounds: PaintRect,
        start: PaintPoint,
        end: PaintPoint,
        stops: Vec<GradientStop>,
    ) -> Self {
        Self { bounds, start, end, stops, stacking: StackingMetadata::default() }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A shadow paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Shadow {
    /// Source geometry to shadow.
    pub bounds: PaintRect,
    /// Signed shadow translation.
    pub offset: PaintPoint,
    /// Blur radius in paint units.
    pub blur_radius: u32,
    /// Expansion around source geometry.
    pub spread: u32,
    /// Shadow color.
    pub color: PaintColor,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Shadow {
    /// Construct a shadow with default stacking metadata.
    #[must_use]
    pub const fn new(
        bounds: PaintRect,
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: PaintColor,
    ) -> Self {
        Self {
            bounds,
            offset,
            blur_radius,
            spread,
            color,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Paint-prefixed spelling for Shadow.
pub type PaintShadow = Shadow;

/// An image resource paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Image {
    /// Stable image resource reference.
    pub resource: PaintResourceRef,
    /// Destination geometry.
    pub bounds: PaintRect,
    /// Optional source crop in resource coordinates.
    pub source: Option<PaintRect>,
    /// Opacity (0 is transparent and 255 is opaque).
    pub opacity: u8,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Image {
    /// Construct an image with full opacity and default stacking metadata.
    #[must_use]
    pub const fn new(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self {
            resource,
            bounds,
            source: None,
            opacity: u8::MAX,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Set an optional source crop.
    #[must_use]
    pub const fn with_source(mut self, source: PaintRect) -> Self {
        self.source = Some(source);
        self
    }

    /// Set opacity.
    #[must_use]
    pub const fn with_opacity(mut self, opacity: u8) -> Self {
        self.opacity = opacity;
        self
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A clip node containing an ordered child sequence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Clip {
    /// Clip rectangle.
    pub rect: PaintRect,
    /// Nodes painted within the clip.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Clip {
    /// Construct a clip with default stacking metadata.
    #[must_use]
    pub fn new(rect: PaintRect, children: Vec<PaintNode>) -> Self {
        Self { rect, children, stacking: StackingMetadata { z_index: 0, order: 0, context: false } }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// A transform node containing an ordered child sequence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transform {
    /// Bounds reserved by transformed content.
    pub bounds: PaintRect,
    /// Affine transform applied to children.
    pub transform: PaintTransform,
    /// Nodes painted under the transform.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Transform {
    /// Construct a transform with default stacking metadata.
    #[must_use]
    pub fn new(bounds: PaintRect, transform: PaintTransform, children: Vec<PaintNode>) -> Self {
        Self {
            bounds,
            transform,
            children,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Kinds of nodes admitted by `PaintList`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintNodeKind {
    /// A native text resource anchor.
    NativeTextAnchor,
    /// A native cell surface resource.
    CellSurface,
    /// A solid rectangle.
    Rect,
    /// A rounded solid rectangle.
    RoundedRect,
    /// A linear gradient.
    Gradient,
    /// A shadow.
    Shadow,
    /// An image resource.
    Image,
    /// A clip containing child nodes.
    Clip,
    /// An affine transform containing child nodes.
    Transform,
}

/// One renderer-neutral paint operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PaintNode {
    /// Position a native text resource.
    NativeTextAnchor(NativeTextAnchor),
    /// Paint a native cell surface resource.
    CellSurface(CellSurface),
    /// Paint a solid rectangle.
    Rect(Rect),
    /// Paint a rounded rectangle.
    RoundedRect(RoundedRect),
    /// Paint a linear gradient.
    Gradient(Gradient),
    /// Paint a shadow.
    Shadow(Shadow),
    /// Paint an image resource.
    Image(Image),
    /// Restrict child painting to a rectangle.
    Clip(Clip),
    /// Apply an affine transform to child painting.
    Transform(Transform),
}

impl PaintNode {
    /// Construct a native text anchor node.
    #[must_use]
    pub const fn native_text_anchor(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::NativeTextAnchor(NativeTextAnchor::new(resource, bounds))
    }

    /// Construct a native cell surface node.
    #[must_use]
    pub const fn cell_surface(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::CellSurface(CellSurface::new(resource, bounds))
    }

    /// Construct a solid rectangle node.
    #[must_use]
    pub const fn rect(bounds: PaintRect, fill: PaintColor) -> Self {
        Self::Rect(Rect::new(bounds, fill))
    }

    /// Construct a rounded rectangle node.
    #[must_use]
    pub const fn rounded_rect(bounds: PaintRect, radius: u32, fill: PaintColor) -> Self {
        Self::RoundedRect(RoundedRect::new(bounds, radius, fill))
    }

    /// Construct a linear gradient node.
    #[must_use]
    pub fn gradient(
        bounds: PaintRect,
        start: PaintPoint,
        end: PaintPoint,
        stops: Vec<GradientStop>,
    ) -> Self {
        Self::Gradient(Gradient::new(bounds, start, end, stops))
    }

    /// Construct a shadow node.
    #[must_use]
    pub const fn shadow(
        bounds: PaintRect,
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: PaintColor,
    ) -> Self {
        Self::Shadow(Shadow::new(bounds, offset, blur_radius, spread, color))
    }

    /// Construct an image node.
    #[must_use]
    pub const fn image(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::Image(Image::new(resource, bounds))
    }

    /// Construct a clip node.
    #[must_use]
    pub fn clip(rect: PaintRect, children: Vec<Self>) -> Self {
        Self::Clip(Clip::new(rect, children))
    }

    /// Construct a transform node.
    #[must_use]
    pub fn transform(bounds: PaintRect, transform: PaintTransform, children: Vec<Self>) -> Self {
        Self::Transform(Transform::new(bounds, transform, children))
    }

    /// Return this node's stable kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        match self {
            Self::NativeTextAnchor(_) => PaintNodeKind::NativeTextAnchor,
            Self::CellSurface(_) => PaintNodeKind::CellSurface,
            Self::Rect(_) => PaintNodeKind::Rect,
            Self::RoundedRect(_) => PaintNodeKind::RoundedRect,
            Self::Gradient(_) => PaintNodeKind::Gradient,
            Self::Shadow(_) => PaintNodeKind::Shadow,
            Self::Image(_) => PaintNodeKind::Image,
            Self::Clip(_) => PaintNodeKind::Clip,
            Self::Transform(_) => PaintNodeKind::Transform,
        }
    }

    /// Return this node's output bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        match self {
            Self::NativeTextAnchor(node) => node.bounds,
            Self::CellSurface(node) => node.bounds,
            Self::Rect(node) => node.bounds,
            Self::RoundedRect(node) => node.bounds,
            Self::Gradient(node) => node.bounds,
            Self::Shadow(node) => node.bounds,
            Self::Image(node) => node.bounds,
            Self::Clip(node) => node.rect,
            Self::Transform(node) => node.bounds,
        }
    }

    /// Return this node's stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        match self {
            Self::NativeTextAnchor(node) => node.stacking,
            Self::CellSurface(node) => node.stacking,
            Self::Rect(node) => node.stacking,
            Self::RoundedRect(node) => node.stacking,
            Self::Gradient(node) => node.stacking,
            Self::Shadow(node) => node.stacking,
            Self::Image(node) => node.stacking,
            Self::Clip(node) => node.stacking,
            Self::Transform(node) => node.stacking,
        }
    }

    /// Return direct child nodes, if this is a clip or transform.
    #[must_use]
    pub fn children(&self) -> &[Self] {
        match self {
            Self::Clip(node) => &node.children,
            Self::Transform(node) => &node.children,
            _ => &[],
        }
    }

    /// Validate this node and descendants against default limits.
    ///
    /// # Errors
    ///
    /// Returns an error when this node, geometry, or descendants are invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.validate_with_limits(&PaintLimits::default(), 1)
    }

    fn validate_with_limits(&self, limits: &PaintLimits, depth: usize) -> Result<(), PaintError> {
        if depth > limits.max_depth {
            return Err(PaintError::limit(format!(
                "paint nesting depth {} exceeds maximum {}",
                depth, limits.max_depth
            )));
        }
        let dimension = limits.max_dimension;
        match self {
            Self::NativeTextAnchor(node) => {
                validate_resource(node.resource)?;
                validate_rect(node.bounds, dimension, "native text bounds")?;
                validate_coordinate(node.baseline, dimension, "native text baseline")?;
            }
            Self::CellSurface(node) => {
                validate_resource(node.resource)?;
                validate_rect(node.bounds, dimension, "cell surface bounds")?;
            }
            Self::Rect(node) => validate_rect(node.bounds, dimension, "rect bounds")?,
            Self::RoundedRect(node) => {
                validate_rect(node.bounds, dimension, "rounded rect bounds")?;
                let max_radius = node.bounds.width.min(node.bounds.height) / 2;
                if node.radius > max_radius {
                    return Err(PaintError::geometry(format!(
                        "rounded rect radius {} exceeds maximum {}",
                        node.radius, max_radius
                    )));
                }
            }
            Self::Gradient(node) => {
                validate_rect(node.bounds, dimension, "gradient bounds")?;
                validate_point(node.start, dimension, "gradient start")?;
                validate_point(node.end, dimension, "gradient end")?;
                if node.stops.is_empty() {
                    return Err(PaintError::invalid("gradient must contain at least one stop"));
                }
                if node.stops.len() > MAX_PAINT_GRADIENT_STOPS {
                    return Err(PaintError::limit(format!(
                        "gradient has {} stops; maximum is {}",
                        node.stops.len(),
                        MAX_PAINT_GRADIENT_STOPS
                    )));
                }
                let mut previous = 0;
                for (index, stop) in node.stops.iter().enumerate() {
                    if stop.position > MAX_GRADIENT_POSITION {
                        return Err(PaintError::invalid(format!(
                            "gradient stop {index} has position {} outside 0..={}",
                            stop.position, MAX_GRADIENT_POSITION
                        )));
                    }
                    if index > 0 && stop.position < previous {
                        return Err(PaintError::invalid("gradient stops must be ordered"));
                    }
                    previous = stop.position;
                }
            }
            Self::Shadow(node) => {
                validate_rect(node.bounds, dimension, "shadow bounds")?;
                validate_point(node.offset, dimension, "shadow offset")?;
                if node.blur_radius > dimension || node.spread > dimension {
                    return Err(PaintError::geometry(
                        "shadow blur and spread must remain within paint dimensions",
                    ));
                }
                translate_rect(node.bounds, node.offset, dimension, "shadow bounds")?;
            }
            Self::Image(node) => {
                validate_resource(node.resource)?;
                validate_rect(node.bounds, dimension, "image bounds")?;
                if let Some(source) = node.source {
                    validate_rect(source, dimension, "image source bounds")?;
                    if source.x < 0 || source.y < 0 {
                        return Err(PaintError::geometry(
                            "image source origin must not be negative",
                        ));
                    }
                }
            }
            Self::Clip(node) => {
                validate_rect(node.rect, dimension, "clip bounds")?;
                for child in &node.children {
                    child.validate_with_limits(limits, depth.saturating_add(1))?;
                }
            }
            Self::Transform(node) => {
                validate_rect(node.bounds, dimension, "transform bounds")?;
                validate_transform(node.transform, dimension)?;
                validate_transformed_bounds(node.transform, node.bounds, dimension)?;
                for child in &node.children {
                    child.validate_with_limits(limits, depth.saturating_add(1))?;
                }
            }
        }
        Ok(())
    }

    fn collect_resources(&self, resources: &mut BTreeSet<PaintResourceRef>) {
        match self {
            Self::NativeTextAnchor(node) => {
                resources.insert(node.resource);
            }
            Self::CellSurface(node) => {
                resources.insert(node.resource);
            }
            Self::Image(node) => {
                resources.insert(node.resource);
            }
            Self::Clip(node) => {
                for child in &node.children {
                    child.collect_resources(resources);
                }
            }
            Self::Transform(node) => {
                for child in &node.children {
                    child.collect_resources(resources);
                }
            }
            Self::Rect(_) | Self::RoundedRect(_) | Self::Gradient(_) | Self::Shadow(_) => {}
        }
    }
}

/// Canonical ordered sequence of paint nodes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintList {
    nodes: Vec<PaintNode>,
    limits: PaintLimits,
}

/// Alias spelling for the paint intermediate representation.
pub type PaintIr = PaintList;
/// Contract spelling for the paint intermediate representation.
pub type PaintIR = PaintList;

impl PaintList {
    /// Construct an empty list with default bounds.
    #[must_use]
    pub fn new() -> Self {
        Self { nodes: Vec::new(), limits: PaintLimits::default() }
    }

    /// Construct an empty list with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self { nodes: Vec::new(), limits })
    }

    /// Construct by admitting nodes in source order.
    ///
    /// # Errors
    ///
    /// Returns an error when a node or list budget is invalid.
    pub fn from_nodes(nodes: Vec<PaintNode>) -> Result<Self, PaintError> {
        let mut list = Self::new();
        for node in nodes {
            list.push(node)?;
        }
        Ok(list)
    }

    /// Return the limits enforced by this list.
    #[must_use]
    pub const fn limits(&self) -> PaintLimits {
        self.limits
    }

    /// Return top-level nodes in source order.
    #[must_use]
    pub fn nodes(&self) -> &[PaintNode] {
        &self.nodes
    }

    /// Return an iterator over canonical preorder paint order.
    ///
    /// Cell and graphics lowerers should consume this iterator rather than
    /// inventing a backend-specific traversal.
    #[must_use]
    pub fn iter(&self) -> PaintNodeIter<'_> {
        PaintNodeIter { pending: vec![self.nodes.iter()], max_depth: self.limits.max_depth }
    }

    /// Alias for iter.
    #[must_use]
    pub fn ordered(&self) -> PaintNodeIter<'_> {
        self.iter()
    }

    /// Admit one node at the end of the list.
    ///
    /// Validation occurs before mutation, so rejection leaves order unchanged.
    ///
    /// # Errors
    ///
    /// Returns an error when the node or resulting list exceeds a bound.
    pub fn push(&mut self, node: PaintNode) -> Result<usize, PaintError> {
        node.validate_with_limits(&self.limits, 1)?;
        let node_count = count_nodes(&node, self.limits.max_depth)?;
        let next_count = self
            .node_count()
            .checked_add(node_count)
            .ok_or_else(|| PaintError::overflow("paint node count overflowed"))?;
        if next_count > self.limits.max_nodes {
            return Err(PaintError::limit(format!(
                "paint list has {} nodes; maximum is {}",
                next_count, self.limits.max_nodes
            )));
        }
        let mut resources = self.resource_set();
        node.collect_resources(&mut resources);
        if resources.len() > self.limits.max_nodes {
            return Err(PaintError::limit(format!(
                "paint list has {} resources; maximum is {}",
                resources.len(),
                self.limits.max_nodes
            )));
        }
        let index = self.nodes.len();
        self.nodes.push(node);
        Ok(index)
    }

    /// Return the number of top-level nodes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Return whether the list has no top-level nodes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return the number of nodes in canonical preorder, including children.
    #[must_use]
    pub fn node_count(&self) -> usize {
        self.iter().count()
    }

    /// Return the number of distinct resource references.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resource_set().len()
    }

    /// Validate every node and list budget without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when a node, geometry, or list budget is invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let mut node_count = 0_usize;
        let mut resources = BTreeSet::new();
        for node in &self.nodes {
            node.validate_with_limits(&self.limits, 1)?;
            node_count = node_count
                .checked_add(count_nodes(node, self.limits.max_depth)?)
                .ok_or_else(|| PaintError::overflow("paint node count overflowed"))?;
            node.collect_resources(&mut resources);
        }
        if node_count > self.limits.max_nodes {
            return Err(PaintError::limit(format!(
                "paint list has {} nodes; maximum is {}",
                node_count, self.limits.max_nodes
            )));
        }
        if resources.len() > self.limits.max_nodes {
            return Err(PaintError::limit(format!(
                "paint list has {} resources; maximum is {}",
                resources.len(),
                self.limits.max_nodes
            )));
        }
        Ok(())
    }

    /// Return deterministic diagnostic serialization.
    ///
    /// This is a Rust debug representation, not a wire format. Renderers
    /// consume iter instead.
    #[must_use]
    pub fn serialize_debug(&self) -> String {
        format!("{self:?}")
    }

    /// Alias for `serialize_debug`.
    #[must_use]
    pub fn debug_string(&self) -> String {
        self.serialize_debug()
    }

    fn resource_set(&self) -> BTreeSet<PaintResourceRef> {
        let mut resources = BTreeSet::new();
        for node in &self.nodes {
            node.collect_resources(&mut resources);
        }
        resources
    }
}

impl Default for PaintList {
    fn default() -> Self {
        Self::new()
    }
}

impl<'a> IntoIterator for &'a PaintList {
    type Item = &'a PaintNode;
    type IntoIter = PaintNodeIter<'a>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

/// Bounded preorder iterator for one paint list.
pub struct PaintNodeIter<'a> {
    pending: Vec<Iter<'a, PaintNode>>,
    max_depth: usize,
}

impl<'a> Iterator for PaintNodeIter<'a> {
    type Item = &'a PaintNode;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let iterator = self.pending.last_mut()?;
            let Some(node) = iterator.next() else {
                self.pending.pop();
                continue;
            };
            if !node.children().is_empty() && self.pending.len() < self.max_depth {
                self.pending.push(node.children().iter());
            }
            return Some(node);
        }
    }
}

impl fmt::Debug for PaintNodeIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PaintNodeIter").field("max_depth", &self.max_depth).finish()
    }
}

fn validate_resource(resource: PaintResourceRef) -> Result<(), PaintError> {
    if resource.get() == 0 {
        return Err(PaintError::resource("paint resource reference must be non-zero"));
    }
    Ok(())
}

fn validate_point(point: PaintPoint, dimension: u32, label: &str) -> Result<(), PaintError> {
    if i64::from(point.x).abs() > i64::from(dimension)
        || i64::from(point.y).abs() > i64::from(dimension)
    {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

fn validate_coordinate(value: i32, dimension: u32, label: &str) -> Result<(), PaintError> {
    if i64::from(value).abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} is outside paint bounds")));
    }
    Ok(())
}

fn validate_rect(rect: PaintRect, dimension: u32, label: &str) -> Result<(), PaintError> {
    if rect.width == 0 || rect.height == 0 {
        return Err(PaintError::geometry(format!("{label} must be non-empty")));
    }
    if rect.width > dimension || rect.height > dimension {
        return Err(PaintError::geometry(format!("{label} exceeds paint dimensions")));
    }
    validate_coordinate(rect.x, dimension, label)?;
    validate_coordinate(rect.y, dimension, label)?;
    let right = i64::from(rect.x)
        .checked_add(i64::from(rect.width))
        .ok_or_else(|| PaintError::overflow(format!("{label} horizontal extent overflowed")))?;
    let bottom = i64::from(rect.y)
        .checked_add(i64::from(rect.height))
        .ok_or_else(|| PaintError::overflow(format!("{label} vertical extent overflowed")))?;
    if right.abs() > i64::from(dimension) || bottom.abs() > i64::from(dimension) {
        return Err(PaintError::geometry(format!("{label} extent is outside paint bounds")));
    }
    Ok(())
}

fn translate_rect(
    rect: PaintRect,
    offset: PaintPoint,
    dimension: u32,
    label: &str,
) -> Result<(), PaintError> {
    let translated = PaintRect::new(
        rect.x.checked_add(offset.x).ok_or_else(|| {
            PaintError::overflow(format!("{label} horizontal translation overflowed"))
        })?,
        rect.y.checked_add(offset.y).ok_or_else(|| {
            PaintError::overflow(format!("{label} vertical translation overflowed"))
        })?,
        rect.width,
        rect.height,
    );
    validate_rect(translated, dimension, label)
}

fn validate_transform(transform: PaintTransform, dimension: u32) -> Result<(), PaintError> {
    for (value, label) in [
        (transform.m11, "m11"),
        (transform.m12, "m12"),
        (transform.m21, "m21"),
        (transform.m22, "m22"),
    ] {
        if value.unsigned_abs() > MAX_PAINT_TRANSFORM_COMPONENT as u32 {
            return Err(PaintError::geometry(format!(
                "paint transform {label} exceeds coefficient bound"
            )));
        }
    }
    validate_coordinate(transform.tx, dimension, "paint transform tx")?;
    validate_coordinate(transform.ty, dimension, "paint transform ty")?;
    Ok(())
}

fn validate_transformed_bounds(
    transform: PaintTransform,
    bounds: PaintRect,
    dimension: u32,
) -> Result<(), PaintError> {
    let right =
        bounds
            .x
            .checked_add(i32::try_from(bounds.width).map_err(|_| {
                PaintError::overflow("transform bounds width exceeds coordinate range")
            })?)
            .ok_or_else(|| PaintError::overflow("transform bounds horizontal extent overflowed"))?;
    let bottom = bounds
        .y
        .checked_add(i32::try_from(bounds.height).map_err(|_| {
            PaintError::overflow("transform bounds height exceeds coordinate range")
        })?)
        .ok_or_else(|| PaintError::overflow("transform bounds vertical extent overflowed"))?;
    for point in [
        PaintPoint::new(bounds.x, bounds.y),
        PaintPoint::new(right, bounds.y),
        PaintPoint::new(bounds.x, bottom),
        PaintPoint::new(right, bottom),
    ] {
        validate_point(transform.apply(point)?, dimension, "transformed paint bounds")?;
    }
    Ok(())
}

fn count_nodes(node: &PaintNode, max_depth: usize) -> Result<usize, PaintError> {
    let mut count = 0_usize;
    let mut stack = vec![(node, 1_usize)];
    while let Some((node, depth)) = stack.pop() {
        if depth > max_depth {
            return Err(PaintError::limit(format!(
                "paint nesting depth {depth} exceeds maximum {max_depth}"
            )));
        }
        count = count
            .checked_add(1)
            .ok_or_else(|| PaintError::overflow("paint node count overflowed"))?;
        for child in node.children() {
            stack.push((child, depth.saturating_add(1)));
        }
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resource(value: u64) -> PaintResourceRef {
        PaintResourceRef::new(value).expect("resource")
    }

    fn rect() -> PaintRect {
        PaintRect::new(0, 0, 8, 4)
    }

    #[test]
    fn constructs_every_node_kind_and_preserves_preorder() {
        let color = PaintColor::rgba(10, 20, 30, 255);
        let child = PaintNode::rect(rect(), color);
        let nodes = vec![
            PaintNode::native_text_anchor(resource(1), rect()),
            PaintNode::cell_surface(resource(2), rect()),
            PaintNode::rect(rect(), color),
            PaintNode::rounded_rect(rect(), 1, color),
            PaintNode::gradient(
                rect(),
                PaintPoint::new(0, 0),
                PaintPoint::new(8, 0),
                vec![GradientStop::new(0, color), GradientStop::new(10_000, color)],
            ),
            PaintNode::shadow(rect(), PaintPoint::new(1, 1), 2, 0, color),
            PaintNode::image(resource(3), rect()),
            PaintNode::clip(rect(), vec![child.clone()]),
            PaintNode::transform(rect(), PaintTransform::identity(), vec![child]),
        ];
        let list = PaintList::from_nodes(nodes).expect("all nodes are valid");
        let kinds = list.ordered().map(PaintNode::kind).collect::<Vec<_>>();
        assert_eq!(kinds.len(), 11);
        assert_eq!(kinds[0], PaintNodeKind::NativeTextAnchor);
        assert_eq!(kinds[7], PaintNodeKind::Clip);
        assert_eq!(kinds[8], PaintNodeKind::Rect);
        assert_eq!(kinds[9], PaintNodeKind::Transform);
        assert_eq!(kinds[10], PaintNodeKind::Rect);
        assert_eq!(list.resource_count(), 3);
    }

    #[test]
    fn rejected_nodes_do_not_change_order_or_counts() {
        let limits = PaintLimits::new(2, 2, 32).expect("limits");
        let mut list = PaintList::with_limits(limits).expect("list");
        assert_eq!(list.push(PaintNode::rect(rect(), PaintColor::rgb(1, 2, 3))), Ok(0));
        let error = list
            .push(PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]))
            .expect_err("third node exceeds list limit");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);
        assert_eq!(list.node_count(), 1);
        assert_eq!(list.nodes()[0].kind(), PaintNodeKind::Rect);
    }

    #[test]
    fn geometry_and_recursion_limits_reject_malformed_nodes() {
        let bad_rect = PaintNode::rect(PaintRect::new(0, 0, 0, 2), PaintColor::default());
        let error = PaintList::from_nodes(vec![bad_rect]).expect_err("empty geometry is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);

        let limits = PaintLimits::new(8, 1, 32).expect("limits");
        let nested = PaintNode::clip(rect(), vec![PaintNode::rect(rect(), PaintColor::default())]);
        let mut list = PaintList::with_limits(limits).expect("list");
        let error = list.push(nested).expect_err("nested depth exceeds one");
        assert_eq!(error.kind(), PaintErrorKind::LimitExceeded);

        let unsorted = PaintNode::gradient(
            rect(),
            PaintPoint::new(0, 0),
            PaintPoint::new(8, 0),
            vec![
                GradientStop::new(9_000, PaintColor::default()),
                GradientStop::new(1, PaintColor::default()),
            ],
        );
        let error = PaintList::from_nodes(vec![unsorted]).expect_err("stop order is invalid");
        assert_eq!(error.kind(), PaintErrorKind::InvalidInput);
    }

    #[test]
    fn debug_serialization_is_deterministic_and_renderer_neutral() {
        let list = PaintList::from_nodes(vec![PaintNode::image(resource(7), rect())])
            .expect("image is valid");
        let debug = list.serialize_debug();
        assert_eq!(debug, list.debug_string());
        assert!(!debug.contains('\u{1b}'));
        assert!(debug.contains("PaintResourceRef"));
        assert!(debug.contains("Image"));
    }

    #[test]
    fn transform_and_resource_validation_are_bounded() {
        assert_eq!(
            PaintResourceRef::new(0).expect_err("zero is malformed").kind(),
            PaintErrorKind::InvalidResource
        );
        assert!(PaintTransform::translation(1, 2).validate().is_ok());
        let node = PaintNode::transform(
            PaintRect::new(0, 0, MAX_PAINT_DIMENSION, 1),
            PaintTransform::scale(2, 2),
            vec![PaintNode::rect(rect(), PaintColor::default())],
        );
        let error = PaintList::from_nodes(vec![node]).expect_err("transformed bounds exceed limit");
        assert_eq!(error.kind(), PaintErrorKind::InvalidGeometry);
    }
}
