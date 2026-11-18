use super::{
    commands::PaintNode,
    geometry::{
        CornerRadii, GradientStop, PaintClipChain, PaintColor, PaintPoint, PaintRect,
        PaintTransform, StackingMetadata,
    },
    text::{NativeTextPolicy, NativeTextSource, RasterPromotionMetadata, RasterPromotionReason},
    types::{PaintError, PaintResourceRef},
};

/// A reference to native text positioned in the paint stream.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NativeTextAnchor {
    /// Stable text resource reference.
    pub resource: PaintResourceRef,
    /// Bounds reserved by the text resource.
    pub bounds: PaintRect,
    /// Baseline in paint coordinates.
    pub baseline: i32,
    /// Native-versus-raster policy for this text.
    pub policy: NativeTextPolicy,
    /// Semantic text retained separately from native glyphs or raster pixels.
    pub source: Option<NativeTextSource>,
    /// Explicit reason data supplied when this text is raster-promoted.
    pub promotion: Option<RasterPromotionMetadata>,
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
            policy: NativeTextPolicy::Preferred,
            source: None,
            promotion: None,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Replace the baseline.
    #[must_use]
    pub const fn with_baseline(mut self, baseline: i32) -> Self {
        self.baseline = baseline;
        self
    }

    /// Replace the native-versus-raster policy.
    #[must_use]
    pub const fn with_policy(mut self, policy: NativeTextPolicy) -> Self {
        self.policy = policy;
        self
    }

    /// Alias for [`Self::with_policy`].
    #[must_use]
    pub const fn with_native_policy(self, policy: NativeTextPolicy) -> Self {
        self.with_policy(policy)
    }

    /// Alias for [`Self::with_policy`].
    #[must_use]
    pub const fn with_preference(self, preference: NativeTextPolicy) -> Self {
        self.with_policy(preference)
    }

    /// Attach semantic/source text metadata.
    #[must_use]
    pub fn with_source(mut self, source: NativeTextSource) -> Self {
        self.source = Some(source);
        self
    }

    /// Alias for [`Self::with_source`].
    #[must_use]
    pub fn with_text_source(self, source: NativeTextSource) -> Self {
        self.with_source(source)
    }

    /// Attach semantic, copy, and search text inherited from one source string.
    ///
    /// # Errors
    ///
    /// Returns an error when the source text exceeds the retained metadata
    /// bound.
    pub fn with_source_text<T: AsRef<str>>(mut self, source_text: T) -> Result<Self, PaintError> {
        self.source = Some(NativeTextSource::new(source_text)?);
        Ok(self)
    }

    /// Attach explicit raster-promotion metadata.
    #[must_use]
    pub fn with_promotion(mut self, promotion: RasterPromotionMetadata) -> Self {
        self.promotion = Some(promotion);
        self
    }

    /// Alias for [`Self::with_promotion`].
    #[must_use]
    pub fn with_raster_promotion(self, promotion: RasterPromotionMetadata) -> Self {
        self.with_promotion(promotion)
    }

    /// Attach one raster-promotion reason.
    #[must_use]
    pub fn with_promotion_reason(mut self, reason: RasterPromotionReason) -> Self {
        let promotion = self.promotion.take().unwrap_or_default().with_reason(reason);
        self.promotion = Some(promotion);
        self
    }

    /// Attach bounded promotion metadata from a reason sequence.
    ///
    /// # Errors
    ///
    /// Returns an error when the reason sequence exceeds its bound.
    pub fn with_promotion_reasons<I>(mut self, reasons: I) -> Result<Self, PaintError>
    where
        I: IntoIterator<Item = RasterPromotionReason>,
    {
        self.promotion = Some(RasterPromotionMetadata::from_reasons(reasons)?);
        Ok(self)
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }

    /// Return this text's native-versus-raster policy.
    #[must_use]
    pub const fn policy(&self) -> NativeTextPolicy {
        self.policy
    }

    /// Alias for [`Self::policy`].
    #[must_use]
    pub const fn native_policy(&self) -> NativeTextPolicy {
        self.policy()
    }

    /// Return semantic/source text metadata, if supplied.
    #[must_use]
    pub const fn source(&self) -> Option<&NativeTextSource> {
        self.source.as_ref()
    }

    /// Return explicit raster-promotion metadata, if supplied.
    #[must_use]
    pub const fn promotion(&self) -> Option<&RasterPromotionMetadata> {
        self.promotion.as_ref()
    }

    /// Alias for [`Self::promotion`].
    #[must_use]
    pub const fn raster_promotion(&self) -> Option<&RasterPromotionMetadata> {
        self.promotion()
    }

    /// Return whether this anchor carries an explicit raster-promotion reason.
    #[must_use]
    pub fn is_promoted(&self) -> bool {
        self.promotion.as_ref().is_some_and(RasterPromotionMetadata::is_promoted)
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

/// The side of a node's box a border rectangle covers.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum BorderEdge {
    /// The edge along the top of the box.
    Top,
    /// The edge along the right of the box.
    Right,
    /// The edge along the bottom of the box.
    Bottom,
    /// The edge along the left of the box.
    Left,
}

/// The line a cell renderer draws for a border or outline side.
///
/// Pixel renderers fill every side solid; the style only changes the glyphs a
/// one-cell side is drawn with.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum BorderLineStyle {
    /// A continuous line.
    #[default]
    Solid,
    /// Short dashes.
    Dashed,
    /// Dots.
    Dotted,
    /// Two parallel lines.
    Double,
}

/// A solid rectangle paint node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rect {
    /// Rectangle geometry.
    pub bounds: PaintRect,
    /// Fill color.
    pub fill: PaintColor,
    /// Which border edge this rectangle paints, when it is not a plain fill.
    ///
    /// Renderers that cannot draw a pixel-wide edge, such as the cell backend,
    /// use the role to draw a line instead of filling the rectangle.
    pub border_edge: Option<BorderEdge>,
    /// Whether a cell renderer draws this border's lines from ASCII only.
    pub ascii_lines: bool,
    /// The line style a cell renderer draws this side with.
    pub line_style: BorderLineStyle,
    /// Whether this edge belongs to the node's outline rather than its border: an
    /// outline paints outside the border box and is gathered apart from the border.
    pub outline: bool,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl Rect {
    /// Construct a rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, fill: PaintColor) -> Self {
        Self {
            bounds,
            fill,
            border_edge: None,
            ascii_lines: false,
            line_style: BorderLineStyle::Solid,
            outline: false,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Mark this rectangle as one edge of a node's border.
    #[must_use]
    pub const fn with_border_edge(mut self, edge: BorderEdge) -> Self {
        self.border_edge = Some(edge);
        self
    }

    /// Draw this border's cell lines from ASCII only.
    #[must_use]
    pub const fn with_ascii_lines(mut self) -> Self {
        self.ascii_lines = true;
        self
    }

    /// Draw this edge's cell line in `style`.
    #[must_use]
    pub const fn with_line_style(mut self, style: BorderLineStyle) -> Self {
        self.line_style = style;
        self
    }

    /// Mark this edge as part of the node's outline.
    #[must_use]
    pub const fn as_outline(mut self) -> Self {
        self.outline = true;
        self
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
    /// Corner radii.
    pub radii: CornerRadii,
    /// Fill color.
    pub fill: PaintColor,
    /// Ring width painted inside the bounds; zero fills the whole shape.
    pub stroke: u32,
    /// Whether a cell renderer draws a stroked ring's lines from ASCII only.
    pub ascii_lines: bool,
    /// The line style a cell renderer draws the ring with.
    pub line_style: BorderLineStyle,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl RoundedRect {
    /// Construct a rounded rectangle with default stacking metadata.
    #[must_use]
    pub const fn new(bounds: PaintRect, radius: u32, fill: PaintColor) -> Self {
        Self {
            bounds,
            radii: CornerRadii::uniform(radius),
            fill,
            stroke: 0,
            ascii_lines: false,
            line_style: BorderLineStyle::Solid,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Use independent corner radii.
    #[must_use]
    pub const fn with_radii(mut self, radii: CornerRadii) -> Self {
        self.radii = radii;
        self
    }

    /// Paint only a ring `stroke` pixels wide inside the bounds.
    #[must_use]
    pub const fn with_stroke(mut self, stroke: u32) -> Self {
        self.stroke = stroke;
        self
    }

    /// Draw a stroked ring's cell lines from ASCII only.
    #[must_use]
    pub const fn with_ascii_lines(mut self) -> Self {
        self.ascii_lines = true;
        self
    }

    /// Draw the ring's cell line in `style`.
    #[must_use]
    pub const fn with_line_style(mut self, style: BorderLineStyle) -> Self {
        self.line_style = style;
        self
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// How a gradient maps a point of its box to a position among the stops.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub enum GradientShape {
    /// Along the line from `start` to `end`.
    #[default]
    Line,
    /// A CSS radial gradient: an ellipse centered in `bounds` that reaches its farthest
    /// corners.
    Radial,
    /// A CSS conic gradient centered in `bounds`: stops run clockwise through one full turn,
    /// starting `from` whole degrees clockwise from straight up.
    Conic {
        /// Start angle in whole degrees, `0..360`.
        from: u16,
    },
}

/// A gradient paint node: a line, radial or conic gradient over `bounds`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Gradient {
    /// Gradient output geometry.
    pub bounds: PaintRect,
    /// Start point (the line gradient's only; unused by the other shapes).
    pub start: PaintPoint,
    /// End point (the line gradient's only; unused by the other shapes).
    pub end: PaintPoint,
    /// Ordered normalized stops.
    pub stops: Vec<GradientStop>,
    /// How the box maps to the stops.
    pub shape: GradientShape,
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
        Self {
            bounds,
            start,
            end,
            stops,
            shape: GradientShape::Line,
            stacking: StackingMetadata::default(),
        }
    }

    /// Replace the gradient shape.
    #[must_use]
    pub const fn with_shape(mut self, shape: GradientShape) -> Self {
        self.shape = shape;
        self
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
    /// Corner radii of the shadowed shape before spread.
    pub radii: CornerRadii,
    /// Paint inside the shape (CSS `inset`) instead of outside it.
    pub inset: bool,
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
            radii: CornerRadii::uniform(0),
            inset: false,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Follow a rounded source shape.
    #[must_use]
    pub const fn with_radius(mut self, radius: u32) -> Self {
        self.radii = CornerRadii::uniform(radius);
        self
    }

    /// Follow a rounded source shape with independent corners.
    #[must_use]
    pub const fn with_radii(mut self, radii: CornerRadii) -> Self {
        self.radii = radii;
        self
    }

    /// Paint inside the source shape, as CSS `inset` box shadows do.
    #[must_use]
    pub const fn with_inset(mut self, inset: bool) -> Self {
        self.inset = inset;
        self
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
    /// Bounded semantic summary used when pixels cannot be rendered.
    pub alt: Option<String>,
    pub decoded: Option<std::sync::Arc<crate::DecodedImage>>,
    /// Scale with nearest-neighbour sampling (`image-rendering: pixelated`) instead of Lanczos.
    pub pixelated: bool,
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
            alt: None,
            decoded: None,
            pixelated: false,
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

    /// Scale with nearest-neighbour sampling.
    #[must_use]
    pub const fn with_pixelated(mut self, pixelated: bool) -> Self {
        self.pixelated = pixelated;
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

/// A paint node containing children under an immutable clip chain.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintClipChainNode {
    /// Rectangular or rounded clips applied to every child.
    pub chain: PaintClipChain,
    /// Nodes painted under the chain.
    pub children: Vec<PaintNode>,
    /// Metadata for a later stacking resolver.
    pub stacking: StackingMetadata,
}

impl PaintClipChainNode {
    /// Construct a clip-chain node with default stacking metadata.
    #[must_use]
    pub fn new(chain: PaintClipChain, children: Vec<PaintNode>) -> Self {
        Self { chain, children, stacking: StackingMetadata::default() }
    }

    /// Replace stacking metadata.
    #[must_use]
    pub const fn with_stacking(mut self, stacking: StackingMetadata) -> Self {
        self.stacking = stacking;
        self
    }
}

/// Short spelling for [`PaintClipChainNode`].
pub type ClipChainNode = PaintClipChainNode;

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

/// A composited group whose children share one opacity.
///
/// Opacity groups remain structural `PaintIR` nodes. They are not rasterized or
/// lowered here; a renderer can decide whether it supports the group while
/// retaining the ordered child context and its source metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpacityGroup {
    /// Bounds reserved by the group.
    pub bounds: PaintRect,
    /// Group opacity (0 is transparent and 255 is opaque).
    pub opacity: u8,
    /// Nodes composited into the group in source order.
    pub children: Vec<PaintNode>,
    /// Metadata for the group's placement in its parent context.
    pub stacking: StackingMetadata,
}

impl OpacityGroup {
    /// Construct an opacity group with default stacking metadata.
    #[must_use]
    pub fn new(bounds: PaintRect, opacity: u8, children: Vec<PaintNode>) -> Self {
        Self { bounds, opacity, children, stacking: StackingMetadata::default() }
    }

    /// Replace the group opacity.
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

/// Short spelling for [`OpacityGroup`].
pub type Opacity = OpacityGroup;
