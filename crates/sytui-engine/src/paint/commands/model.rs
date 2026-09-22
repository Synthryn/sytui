use std::{collections::BTreeMap, fmt, num::NonZeroU64, slice::Iter};

use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintId, CustomPaintNode, CustomPaintRegistration, CustomPaintUsage,
};

use super::super::{
    geometry::{
        GradientStop, PaintClipChain, PaintColor, PaintPoint, PaintRect, PaintTransform,
        StackingMetadata,
    },
    surfaces::{
        CellSurface, Clip, Gradient, Image, NativeTextAnchor, OpacityGroup, PaintClipChainNode,
        Rect, RoundedRect, Shadow, Transform,
    },
    text::{NativeTextPolicy, NativeTextSource, RasterPromotionMetadata, RasterPromotionReason},
    types::{
        MAX_PAINT_DEBUG_BYTES, PaintError, PaintLimits, PaintResourceRef, PaintResourceTable,
        ResourceIdentity,
    },
    validation::CappedDebugWriter,
};

/// Kinds of nodes admitted by `PaintList`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintNodeKind {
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

/// Canonical ordered sequence of paint nodes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintList {
    pub(super) nodes: Vec<PaintNode>,
    pub(super) limits: PaintLimits,
    pub(super) node_count: usize,
    pub(super) clip_count: usize,
    pub(super) resources: BTreeMap<ResourceIdentity, NonZeroU64>,
    pub(super) text_bytes: usize,
    pub(super) text_ranges: usize,
    pub(super) custom_usage: CustomPaintUsage,
    pub(super) custom_registrations: BTreeMap<CustomPaintId, CustomPaintRegistration>,
    pub(super) custom_authorities: BTreeMap<CustomPaintId, CustomPaintAuthority>,
    pub(super) effective_bounds: Option<PaintRect>,
}

/// Alias spelling for the paint intermediate representation.
pub type PaintIr = PaintList;
/// Contract spelling for the paint intermediate representation.
pub type PaintIR = PaintList;

impl PaintList {
    /// Construct an empty list with default bounds.
    #[must_use]
    pub fn new() -> Self {
        Self {
            nodes: Vec::new(),
            limits: PaintLimits::default(),
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_bytes: 0,
            text_ranges: 0,
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        }
    }

    /// Construct an empty list with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits are invalid.
    pub fn with_limits(limits: PaintLimits) -> Result<Self, PaintError> {
        limits.validate()?;
        Ok(Self {
            nodes: Vec::new(),
            limits,
            node_count: 0,
            clip_count: 0,
            resources: BTreeMap::new(),
            text_bytes: 0,
            text_ranges: 0,
            custom_usage: CustomPaintUsage::default(),
            custom_registrations: BTreeMap::new(),
            custom_authorities: BTreeMap::new(),
            effective_bounds: None,
        })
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

    /// Return structural enter/exit events in canonical preorder.
    ///
    /// Each node receives one unique source order on entry. Depth is zero for
    /// a top-level node and increases by one for each child wrapper.
    #[must_use]
    pub fn events(&self) -> PaintEventIter<'_> {
        PaintEventIter {
            roots: self.nodes.iter(),
            stack: Vec::new(),
            next_source_order: 0,
            max_depth: self.limits.max_depth,
        }
    }

    /// Alias for events.
    #[must_use]
    pub fn traverse(&self) -> PaintEventIter<'_> {
        self.events()
    }

    /// Return native-text sources in canonical preorder.
    ///
    /// The source is retained separately from native glyphs and any raster
    /// output, so a framework command can copy or search text without
    /// inspecting rendered pixels.  Anchors without semantic metadata are
    /// omitted rather than represented by display-only text.
    #[must_use = "iterate the retained native text sources"]
    pub fn native_text_sources(&self) -> impl Iterator<Item = (usize, &NativeTextSource)> + '_ {
        self.events().filter_map(|event| match event {
            PaintTraversalEvent::Enter {
                node: PaintNode::NativeTextAnchor(anchor),
                source_order,
                ..
            } => anchor.source().map(|source| (source_order, source)),
            PaintTraversalEvent::Enter { .. } | PaintTraversalEvent::Exit { .. } => None,
        })
    }

    /// Resolve copy-command text for one canonical source order.
    #[must_use]
    pub fn copy_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.copy())
    }

    /// Resolve search-index text for one canonical source order.
    #[must_use]
    pub fn search_text_for(&self, source_order: usize) -> Option<&str> {
        self.native_text_sources()
            .find(|(order, _)| *order == source_order)
            .map(|(_, source)| source.search())
    }

    /// Plan the smallest renderer-neutral raster promotions for this list.
    ///
    /// The planner keeps ordinary panels and native text on the cell path and
    /// returns only contexts whose exact order or effect semantics need a
    /// graphics-capable lowerer.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions(
        &self,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions(self)
    }

    /// Plan raster promotions using an explicit renderer-neutral profile.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, or
    /// promotion work cannot be represented.
    pub fn plan_raster_promotions_with_profile(
        &self,
        profile: crate::RasterPromotionProfile,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_profile(self, profile)
    }

    /// Plan raster promotions with an explicit modal-context marker.
    ///
    /// # Errors
    ///
    /// Returns a bounded planning error when paint admission, stacking, the
    /// marker, or promotion work cannot be represented.
    pub fn plan_raster_promotions_with_modal_marker(
        &self,
        profile: crate::RasterPromotionProfile,
        modal: &crate::RasterPromotionModalMarker,
    ) -> Result<crate::RasterPromotionPlan, crate::RasterPromotionError> {
        crate::raster_promotion::plan_raster_promotions_with_modal_marker(self, profile, modal)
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
        self.node_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_count(&self) -> usize {
        self.clip_count
    }

    /// Return the number of immutable clip entries in canonical list order.
    #[must_use]
    pub fn clip_entry_count(&self) -> usize {
        self.clip_count()
    }

    /// Return the number of distinct resource references.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return cumulative UTF-8 bytes retained by native-text metadata.
    #[must_use]
    pub const fn text_bytes(&self) -> usize {
        self.text_bytes
    }

    /// Return cumulative source ranges retained by native-text metadata.
    #[must_use]
    pub const fn text_range_count(&self) -> usize {
        self.text_ranges
    }

    /// Return aggregate custom payload/path/text/semantic usage.
    #[must_use]
    pub const fn custom_usage(&self) -> CustomPaintUsage {
        self.custom_usage
    }

    /// Return aggregate custom payload bytes.
    #[must_use]
    pub const fn custom_payload_bytes(&self) -> usize {
        self.custom_usage.payload_bytes()
    }

    /// Return aggregate custom path command count.
    #[must_use]
    pub const fn custom_path_commands(&self) -> usize {
        self.custom_usage.path_commands()
    }

    /// Return aggregate custom text bytes.
    #[must_use]
    pub const fn custom_text_bytes(&self) -> usize {
        self.custom_usage.text_bytes()
    }

    /// Return aggregate custom semantic metadata bytes.
    #[must_use]
    pub const fn custom_semantic_bytes(&self) -> usize {
        self.custom_usage.semantic_bytes()
    }

    /// Return checked effective output bounds for the complete list.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return deterministic diagnostic serialization.
    ///
    /// This is a Rust debug representation, not a wire format. Renderers
    /// consume iter instead.
    #[must_use]
    pub fn serialize_debug(&self) -> String {
        let mut writer = CappedDebugWriter::new(MAX_PAINT_DEBUG_BYTES);
        let _ = fmt::write(&mut writer, format_args!("{self:?}"));
        writer.finish()
    }

    /// Alias for `serialize_debug`.
    #[must_use]
    pub fn debug_string(&self) -> String {
        self.serialize_debug()
    }

    /// Return a snapshot of the list's currently referenced resources.
    #[must_use]
    pub fn resource_table(&self) -> PaintResourceTable {
        PaintResourceTable { generations: self.resources.clone() }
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

/// Structural paint traversal event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintTraversalEvent<'a> {
    /// A node is entered before any children are visited.
    Enter {
        /// Node being entered.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order.
        source_order: usize,
    },
    /// A node is exited after all children are visited.
    Exit {
        /// Node being exited.
        node: &'a PaintNode,
        /// Zero-based nesting depth.
        depth: usize,
        /// Unique canonical source order shared with entry.
        source_order: usize,
    },
}

impl<'a> PaintTraversalEvent<'a> {
    /// Return the referenced node.
    #[must_use]
    pub const fn node(self) -> &'a PaintNode {
        match self {
            Self::Enter { node, .. } | Self::Exit { node, .. } => node,
        }
    }

    /// Return the canonical zero-based depth.
    #[must_use]
    pub const fn depth(self) -> usize {
        match self {
            Self::Enter { depth, .. } | Self::Exit { depth, .. } => depth,
        }
    }

    /// Return the unique source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        match self {
            Self::Enter { source_order, .. } | Self::Exit { source_order, .. } => source_order,
        }
    }

    /// Return whether this is an enter event.
    #[must_use]
    pub const fn is_enter(self) -> bool {
        matches!(self, Self::Enter { .. })
    }

    /// Return whether this is an exit event.
    #[must_use]
    pub const fn is_exit(self) -> bool {
        matches!(self, Self::Exit { .. })
    }
}

struct PaintEventFrame<'a> {
    node: &'a PaintNode,
    children: Iter<'a, PaintNode>,
    depth: usize,
    source_order: usize,
    entered: bool,
}

/// Bounded structural enter/exit iterator.
pub struct PaintEventIter<'a> {
    roots: Iter<'a, PaintNode>,
    stack: Vec<PaintEventFrame<'a>>,
    next_source_order: usize,
    max_depth: usize,
}

impl<'a> Iterator for PaintEventIter<'a> {
    type Item = PaintTraversalEvent<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.stack.is_empty() {
                let node = self.roots.next()?;
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node,
                    children: node.children().iter(),
                    depth: 0,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let stack_depth = self.stack.len();
            let child = {
                let frame = self.stack.last_mut()?;
                if !frame.entered {
                    frame.entered = true;
                    return Some(PaintTraversalEvent::Enter {
                        node: frame.node,
                        depth: frame.depth,
                        source_order: frame.source_order,
                    });
                }
                if stack_depth < self.max_depth {
                    frame.children.next()
                } else {
                    while frame.children.next().is_some() {}
                    None
                }
            };
            if let Some(child) = child {
                let source_order = self.next_source_order;
                self.next_source_order = self.next_source_order.saturating_add(1);
                self.stack.push(PaintEventFrame {
                    node: child,
                    children: child.children().iter(),
                    depth: stack_depth,
                    source_order,
                    entered: false,
                });
                continue;
            }

            let frame = self.stack.pop()?;
            return Some(PaintTraversalEvent::Exit {
                node: frame.node,
                depth: frame.depth,
                source_order: frame.source_order,
            });
        }
    }
}

impl fmt::Debug for PaintEventIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PaintEventIter")
            .field("next_source_order", &self.next_source_order)
            .field("max_depth", &self.max_depth)
            .finish()
    }
}

impl fmt::Debug for PaintNodeIter<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("PaintNodeIter").field("max_depth", &self.max_depth).finish()
    }
}
