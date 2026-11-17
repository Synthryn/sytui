use super::super::super::Path;
use crate::custom_paint::CustomPaintNode;

use super::super::super::{
    geometry::{
        GradientStop, PaintClipChain, PaintColor, PaintPoint, PaintRect, PaintTransform,
        StackingMetadata,
    },
    surfaces::{
        CellSurface, Clip, Gradient, Image, NativeTextAnchor, OpacityGroup, PaintClipChainNode,
        Rect, RoundedRect, Shadow, Transform,
    },
    text::{NativeTextPolicy, NativeTextSource, RasterPromotionMetadata, RasterPromotionReason},
    types::{PaintError, PaintResourceRef},
};

/// Kinds of nodes admitted by `PaintList`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintNodeKind {
    /// A vector path.
    Path,
    /// A registered extension-owned typed paint node.
    Custom,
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
    /// An immutable rectangular or rounded clip chain containing child nodes.
    ClipChain,
    /// An affine transform containing child nodes.
    Transform,
    /// A group whose children are composited with one opacity.
    OpacityGroup,
}

/// One renderer-neutral paint operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PaintNode {
    /// Paint a vector path.
    Path(Path),
    /// Paint one registered extension-owned typed node.
    Custom(CustomPaintNode),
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
    /// Restrict child painting to an immutable clip chain.
    ClipChain(PaintClipChainNode),
    /// Apply an affine transform to child painting.
    Transform(Transform),
    /// Composite child painting with one opacity.
    OpacityGroup(OpacityGroup),
}

impl PaintNode {
    /// Construct a registered custom paint node.
    #[must_use]
    pub const fn custom(node: CustomPaintNode) -> Self {
        Self::Custom(node)
    }

    /// Alias for [`Self::custom`].
    #[must_use]
    pub const fn custom_paint(node: CustomPaintNode) -> Self {
        Self::Custom(node)
    }

    /// Construct a native text anchor node.
    #[must_use]
    pub const fn native_text_anchor(resource: PaintResourceRef, bounds: PaintRect) -> Self {
        Self::NativeTextAnchor(NativeTextAnchor::new(resource, bounds))
    }

    /// Construct a native text anchor with semantic/source metadata.
    #[must_use]
    pub fn native_text_with_source(
        resource: PaintResourceRef,
        bounds: PaintRect,
        source: NativeTextSource,
    ) -> Self {
        Self::NativeTextAnchor(NativeTextAnchor::new(resource, bounds).with_source(source))
    }

    /// Replace the policy on a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_native_text_policy(mut self, policy: NativeTextPolicy) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.policy = policy;
        }
        self
    }

    /// Alias for [`Self::with_native_text_policy`].
    #[must_use]
    pub fn with_policy(self, policy: NativeTextPolicy) -> Self {
        self.with_native_text_policy(policy)
    }

    /// Attach semantic/source metadata to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_text_source(mut self, source: NativeTextSource) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.source = Some(source);
        }
        self
    }

    /// Attach one source string to a native text anchor, leaving other nodes intact.
    ///
    /// # Errors
    ///
    /// Returns an error when the source text exceeds the retained metadata
    /// bound.
    pub fn with_source_text<T: AsRef<str>>(mut self, source_text: T) -> Result<Self, PaintError> {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.source = Some(NativeTextSource::new(source_text)?);
        }
        Ok(self)
    }

    /// Attach promotion metadata to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_raster_promotion(mut self, promotion: RasterPromotionMetadata) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.promotion = Some(promotion);
        }
        self
    }

    /// Attach one promotion reason to a native text anchor, leaving other nodes intact.
    #[must_use]
    pub fn with_promotion_reason(mut self, reason: RasterPromotionReason) -> Self {
        if let Self::NativeTextAnchor(node) = &mut self {
            node.promotion = Some(node.promotion.take().unwrap_or_default().with_reason(reason));
        }
        self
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

    /// Construct a node with an immutable clip chain.
    #[must_use]
    pub fn clip_chain(chain: PaintClipChain, children: Vec<Self>) -> Self {
        Self::ClipChain(PaintClipChainNode::new(chain, children))
    }

    /// Apply an immutable clip chain to one existing node.
    #[must_use]
    pub fn with_clip_chain(self, chain: PaintClipChain) -> Self {
        Self::clip_chain(chain, vec![self])
    }

    /// Construct a transform node.
    #[must_use]
    pub fn transform(bounds: PaintRect, transform: PaintTransform, children: Vec<Self>) -> Self {
        Self::Transform(Transform::new(bounds, transform, children))
    }

    /// Construct an opacity group.
    #[must_use]
    pub fn opacity_group(bounds: PaintRect, opacity: u8, children: Vec<Self>) -> Self {
        Self::OpacityGroup(OpacityGroup::new(bounds, opacity, children))
    }

    /// Alias for [`Self::opacity_group`].
    #[must_use]
    pub fn opacity(bounds: PaintRect, opacity: u8, children: Vec<Self>) -> Self {
        Self::opacity_group(bounds, opacity, children)
    }

    /// Replace this node's stacking metadata without changing its paint data.
    #[must_use]
    pub fn with_stacking(self, stacking: StackingMetadata) -> Self {
        match self {
            Self::Path(mut node) => {
                node.stacking = stacking;
                Self::Path(node)
            }
            Self::Custom(node) => Self::Custom(node.with_stacking(stacking)),
            Self::NativeTextAnchor(mut node) => {
                node.stacking = stacking;
                Self::NativeTextAnchor(node)
            }
            Self::CellSurface(mut node) => {
                node.stacking = stacking;
                Self::CellSurface(node)
            }
            Self::Rect(mut node) => {
                node.stacking = stacking;
                Self::Rect(node)
            }
            Self::RoundedRect(mut node) => {
                node.stacking = stacking;
                Self::RoundedRect(node)
            }
            Self::Gradient(mut node) => {
                node.stacking = stacking;
                Self::Gradient(node)
            }
            Self::Shadow(mut node) => {
                node.stacking = stacking;
                Self::Shadow(node)
            }
            Self::Image(mut node) => {
                node.stacking = stacking;
                Self::Image(node)
            }
            Self::Clip(mut node) => {
                node.stacking = stacking;
                Self::Clip(node)
            }
            Self::ClipChain(mut node) => {
                node.stacking = stacking;
                Self::ClipChain(node)
            }
            Self::Transform(mut node) => {
                node.stacking = stacking;
                Self::Transform(node)
            }
            Self::OpacityGroup(mut node) => {
                node.stacking = stacking;
                Self::OpacityGroup(node)
            }
        }
    }

    /// Return this node's stable kind.
    #[must_use]
    pub const fn kind(&self) -> PaintNodeKind {
        match self {
            Self::Path(_) => PaintNodeKind::Path,
            Self::Custom(_) => PaintNodeKind::Custom,
            Self::NativeTextAnchor(_) => PaintNodeKind::NativeTextAnchor,
            Self::CellSurface(_) => PaintNodeKind::CellSurface,
            Self::Rect(_) => PaintNodeKind::Rect,
            Self::RoundedRect(_) => PaintNodeKind::RoundedRect,
            Self::Gradient(_) => PaintNodeKind::Gradient,
            Self::Shadow(_) => PaintNodeKind::Shadow,
            Self::Image(_) => PaintNodeKind::Image,
            Self::Clip(_) => PaintNodeKind::Clip,
            Self::ClipChain(_) => PaintNodeKind::ClipChain,
            Self::Transform(_) => PaintNodeKind::Transform,
            Self::OpacityGroup(_) => PaintNodeKind::OpacityGroup,
        }
    }

    /// Return this node's declared bounds before transforms or effects.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        match self {
            Self::Path(node) => node.bounds,
            Self::Custom(node) => node.bounds(),
            Self::NativeTextAnchor(node) => node.bounds,
            Self::CellSurface(node) => node.bounds,
            Self::Rect(node) => node.bounds,
            Self::RoundedRect(node) => node.bounds,
            Self::Gradient(node) => node.bounds,
            Self::Shadow(node) => node.bounds,
            Self::Image(node) => node.bounds,
            Self::Clip(node) => node.rect,
            Self::ClipChain(node) => match node.chain.effective_bounds() {
                Some(bounds) => bounds,
                None => PaintRect::new(0, 0, 0, 0),
            },
            Self::Transform(node) => node.bounds,
            Self::OpacityGroup(node) => node.bounds,
        }
    }

    /// Return this node's stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        match self {
            Self::Path(node) => node.stacking,
            Self::Custom(node) => node.stacking(),
            Self::NativeTextAnchor(node) => node.stacking,
            Self::CellSurface(node) => node.stacking,
            Self::Rect(node) => node.stacking,
            Self::RoundedRect(node) => node.stacking,
            Self::Gradient(node) => node.stacking,
            Self::Shadow(node) => node.stacking,
            Self::Image(node) => node.stacking,
            Self::Clip(node) => node.stacking,
            Self::ClipChain(node) => node.stacking,
            Self::Transform(node) => node.stacking,
            Self::OpacityGroup(node) => node.stacking,
        }
    }

    /// Return direct child nodes, if this is a clip or transform.
    #[must_use]
    pub fn children(&self) -> &[Self] {
        match self {
            Self::Clip(node) => &node.children,
            Self::ClipChain(node) => &node.children,
            Self::Transform(node) => &node.children,
            Self::OpacityGroup(node) => &node.children,
            _ => &[],
        }
    }

    /// Return native text policy when this is a text anchor.
    #[must_use]
    pub const fn native_text_policy(&self) -> Option<NativeTextPolicy> {
        match self {
            Self::NativeTextAnchor(node) => Some(node.policy),
            _ => None,
        }
    }

    /// Return semantic/source metadata when this is a text anchor.
    #[must_use]
    pub const fn text_source(&self) -> Option<&NativeTextSource> {
        match self {
            Self::NativeTextAnchor(node) => node.source(),
            _ => None,
        }
    }

    /// Return raster-promotion metadata when this is a text anchor.
    #[must_use]
    pub const fn raster_promotion(&self) -> Option<&RasterPromotionMetadata> {
        match self {
            Self::NativeTextAnchor(node) => node.promotion(),
            _ => None,
        }
    }

    /// Return whether this node is an explicitly promoted native text anchor.
    #[must_use]
    pub fn is_text_promoted(&self) -> bool {
        self.raster_promotion().is_some_and(RasterPromotionMetadata::is_promoted)
    }

    /// Return the registered custom payload when this is a custom node.
    #[must_use]
    pub const fn custom_paint_node(&self) -> Option<&CustomPaintNode> {
        match self {
            Self::Custom(node) => Some(node),
            _ => None,
        }
    }
}
