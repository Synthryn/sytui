use std::{collections::BTreeMap, fmt, num::NonZeroU64, slice::Iter};

use crate::custom_paint::{
    CustomPaintAuthority, CustomPaintId, CustomPaintNode, CustomPaintRegistration, CustomPaintUsage,
};

use super::{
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
        MAX_PAINT_CONTEXTS, MAX_PAINT_DEBUG_BYTES, MAX_PAINT_DEPTH, MAX_PAINT_NODES, PaintError,
        PaintLimits, PaintResourceRef, PaintResourceTable, ResourceIdentity,
    },
    validation::{CappedDebugWriter, PaintTextBudget, admit_node, union_bounds},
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

    /// Return checked effective output bounds after transforms and effects.
    ///
    /// A clip with no visible child output returns None. Transform nodes
    /// compose with descendant transforms; shadows include blur, spread, and
    /// offset in their result.
    ///
    /// # Errors
    ///
    /// Returns an error when geometry, resources, or effective bounds exceed
    /// the default paint limits.
    pub fn effective_bounds(&self) -> Result<Option<PaintRect>, PaintError> {
        let limits = PaintLimits::default();
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        admit_node(
            self,
            &limits,
            1,
            &mut node_count,
            &mut clip_count,
            &mut resources,
            &mut text_budget,
            &mut custom_usage,
            &mut custom_registrations,
            &mut custom_authorities,
        )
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

    /// Validate this node and descendants against default limits.
    ///
    /// # Errors
    ///
    /// Returns an error when this node, geometry, or descendants are invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.effective_bounds().map(|_| ())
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
    nodes: Vec<PaintNode>,
    limits: PaintLimits,
    node_count: usize,
    clip_count: usize,
    resources: BTreeMap<ResourceIdentity, NonZeroU64>,
    text_bytes: usize,
    text_ranges: usize,
    custom_usage: CustomPaintUsage,
    custom_registrations: BTreeMap<CustomPaintId, CustomPaintRegistration>,
    custom_authorities: BTreeMap<CustomPaintId, CustomPaintAuthority>,
    effective_bounds: Option<PaintRect>,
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

    /// Analyze stacking contexts and paint order without mutating this list.
    ///
    /// The returned view keeps opacity groups, transforms, and isolated
    /// contexts explicit. Nodes with equal z-index are ordered by their
    /// explicit hint and then by the corrected structural source order.
    ///
    /// # Errors
    ///
    /// Returns an error only when the bounded context analysis cannot be
    /// represented. Unsupported flat lowering is reported by
    /// [`PaintOrder::flatten`] instead of being silently applied here.
    pub fn analyze_stacking(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        analyze_stacking(self)
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn stacking_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn paint_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
    }

    /// Alias for [`Self::analyze_stacking`].
    ///
    /// # Errors
    ///
    /// Returns a bounded analysis error when the context view cannot be built.
    pub fn resolve_paint_order(&self) -> Result<PaintOrder<'_>, PaintOrderError> {
        self.analyze_stacking()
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

    /// Return a flat paint order only when all contexts are representable.
    ///
    /// This is intentionally separate from [`Self::paint_order`]: a caller
    /// that cannot preserve structural groups receives an explicit error.
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a structural group would be
    /// lost by flattening.
    pub fn linear_paint_order(&self) -> Result<Vec<PaintOrderEntry<'_>>, PaintOrderError> {
        let order = self.paint_order()?;
        Ok(order.flatten()?.to_vec())
    }

    /// Admit one node at the end of the list.
    ///
    /// Validation occurs before mutation, so rejection leaves order unchanged.
    ///
    /// # Errors
    ///
    /// Returns an error when the node or resulting list exceeds a bound.
    pub fn push(&mut self, node: PaintNode) -> Result<usize, PaintError> {
        let mut node_count = self.node_count;
        let mut clip_count = self.clip_count;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget { bytes: self.text_bytes, ranges: self.text_ranges };
        let mut custom_usage = self.custom_usage;
        let mut custom_registrations = self.custom_registrations.clone();
        let mut custom_authorities = self.custom_authorities.clone();
        let output = admit_node(
            &node,
            &self.limits,
            1,
            &mut node_count,
            &mut clip_count,
            &mut resources,
            &mut text_budget,
            &mut custom_usage,
            &mut custom_registrations,
            &mut custom_authorities,
        )?;
        for (identity, generation) in &resources {
            if let Some(active) = self.resources.get(identity) {
                if active != generation {
                    return Err(PaintError::resource("resource generation is stale"));
                }
            }
        }
        let effective_bounds =
            union_bounds(self.effective_bounds, output, self.limits.max_dimension, "paint list")?;
        let index = self.nodes.len();
        self.nodes.push(node);
        self.node_count = node_count;
        self.clip_count = clip_count;
        self.effective_bounds = effective_bounds;
        self.text_bytes = text_budget.bytes;
        self.text_ranges = text_budget.ranges;
        self.custom_usage = custom_usage;
        self.custom_registrations = custom_registrations;
        self.custom_authorities = custom_authorities;
        self.resources.extend(resources);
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

    /// Validate every node and list budget without mutation.
    ///
    /// # Errors
    ///
    /// Returns an error when a node, geometry, or list budget is invalid.
    pub fn validate(&self) -> Result<(), PaintError> {
        self.limits.validate()?;
        let mut node_count = 0;
        let mut clip_count = 0;
        let mut resources = BTreeMap::new();
        let mut text_budget = PaintTextBudget::default();
        let mut custom_usage = CustomPaintUsage::default();
        let mut custom_registrations = BTreeMap::new();
        let mut custom_authorities = BTreeMap::new();
        let mut effective_bounds = None;
        for node in &self.nodes {
            let output = admit_node(
                node,
                &self.limits,
                1,
                &mut node_count,
                &mut clip_count,
                &mut resources,
                &mut text_budget,
                &mut custom_usage,
                &mut custom_registrations,
                &mut custom_authorities,
            )?;
            effective_bounds =
                union_bounds(effective_bounds, output, self.limits.max_dimension, "paint list")?;
        }
        if node_count != self.node_count
            || clip_count != self.clip_count
            || resources != self.resources
            || text_budget.bytes != self.text_bytes
            || text_budget.ranges != self.text_ranges
            || custom_usage != self.custom_usage
            || custom_registrations != self.custom_registrations
            || custom_authorities != self.custom_authorities
            || effective_bounds != self.effective_bounds
        {
            return Err(PaintError::invalid("paint list admission metadata is inconsistent"));
        }
        Ok(())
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

/// The kind of stacking context represented by a [`PaintStackingContext`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum PaintStackingContextKind {
    /// The implicit context containing the complete paint list.
    Root,
    /// A context requested through [`StackingMetadata::context`].
    Explicit,
    /// A context whose children are composited with one opacity.
    Opacity,
    /// A context whose children are painted under an affine transform.
    Transform,
    /// A context whose children are restricted by one rectangular clip.
    Clip,
    /// A context whose children are restricted by an immutable clip chain.
    ClipChain,
}

/// Short spelling for [`PaintStackingContextKind`].
pub type StackingContextKind = PaintStackingContextKind;

/// Structural clipping scope retained by an analyzed stacking context.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintStackingScope<'a> {
    /// One ordinary rectangular clip.
    Clip(PaintRect),
    /// One immutable clip chain, including its parent and coordinate metadata.
    ClipChain(&'a PaintClipChain),
}

/// Short spelling for [`PaintStackingScope`].
pub type StackingScope<'a> = PaintStackingScope<'a>;

/// Stable identity for one analyzed stacking context.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintContextId(usize);

impl PaintContextId {
    /// Construct an identity from an analyzer-owned index.
    #[must_use]
    pub const fn new(value: usize) -> Self {
        Self(value)
    }

    /// Return the analyzer-owned index.
    #[must_use]
    pub const fn get(self) -> usize {
        self.0
    }
}

/// Sort key for one paint item within a stacking context.
///
/// Signed z-index is ordered first. The explicit order hint is next, and the
/// generated preorder source order is the final tie-breaker. Consequently
/// equal-z nodes are deterministic even when their hints are equal.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct PaintOrderKey {
    /// Signed z-index.
    pub z_index: i32,
    /// Stable author/source-order hint.
    pub order: u64,
    /// Unique preorder position assigned by [`PaintList::events`].
    pub source_order: usize,
}

impl PaintOrderKey {
    /// Construct a key from stacking metadata and a traversal position.
    #[must_use]
    pub const fn new(stacking: StackingMetadata, source_order: usize) -> Self {
        Self { z_index: stacking.z_index, order: stacking.order, source_order }
    }
}

/// Classification for paint-order analysis failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintOrderErrorKind {
    /// A requested linear representation cannot preserve a structural group.
    Unsupported,
    /// The analyzed order exceeds a bounded representation.
    LimitExceeded,
    /// A checked order calculation overflowed.
    ArithmeticOverflow,
}

/// Error returned when a paint order cannot be represented by a requested view.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintOrderError {
    kind: PaintOrderErrorKind,
    message: String,
}

impl PaintOrderError {
    fn unsupported(message: impl Into<String>) -> Self {
        Self { kind: PaintOrderErrorKind::Unsupported, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: PaintOrderErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> PaintOrderErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for PaintOrderError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PaintOrderError {}

/// One paint node in analyzed stacking order.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintOrderEntry<'a> {
    /// Original semantic paint node. Analysis never rewrites this node.
    pub node: &'a PaintNode,
    /// Context that directly owns this node.
    pub context: PaintContextId,
    /// Structural depth from the original paint traversal.
    pub depth: usize,
    /// Stable generated preorder source order.
    pub source_order: usize,
    /// Signed z-index used for ordering.
    pub z_index: i32,
    /// Explicit source-order hint used before `source_order`.
    pub order: u64,
}

impl PaintOrderEntry<'_> {
    /// Return the complete deterministic sort key.
    #[must_use]
    pub const fn key(self) -> PaintOrderKey {
        PaintOrderKey { z_index: self.z_index, order: self.order, source_order: self.source_order }
    }

    /// Return this entry's original node kind.
    #[must_use]
    pub const fn kind(self) -> PaintNodeKind {
        self.node.kind()
    }

    /// Return the source node's stacking metadata.
    #[must_use]
    pub const fn stacking(self) -> StackingMetadata {
        self.node.stacking()
    }
}

/// A child-context reference in its parent's ordered item list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintContextEntry {
    /// Referenced child context.
    pub context: PaintContextId,
    /// Sort key used to place the child context in its parent.
    pub key: PaintOrderKey,
}

/// One item in a stacking context's ordered child list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaintContextItem<'a> {
    /// A directly paintable node.
    Node(PaintOrderEntry<'a>),
    /// A nested context kept atomic for ordering and compositing.
    Context(PaintContextEntry),
}

impl PaintContextItem<'_> {
    /// Return this item's deterministic sort key.
    #[must_use]
    pub const fn key(self) -> PaintOrderKey {
        match self {
            Self::Node(entry) => entry.key(),
            Self::Context(entry) => entry.key,
        }
    }

    /// Return whether this item is a direct paint node.
    #[must_use]
    pub const fn is_node(self) -> bool {
        matches!(self, Self::Node(_))
    }

    /// Return whether this item is a nested context.
    #[must_use]
    pub const fn is_context(self) -> bool {
        matches!(self, Self::Context(_))
    }
}

/// One ordered stacking context derived from a [`PaintList`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintStackingContext<'a> {
    id: PaintContextId,
    parent: Option<PaintContextId>,
    node: Option<&'a PaintNode>,
    kind: PaintStackingContextKind,
    depth: usize,
    z_index: i32,
    order: u64,
    source_order: usize,
    opacity: u8,
    transform: PaintTransform,
    isolated: bool,
    scope: Option<PaintStackingScope<'a>>,
    items: Vec<PaintContextItem<'a>>,
}

impl<'a> PaintStackingContext<'a> {
    /// Return this context's stable identity.
    #[must_use]
    pub const fn id(&self) -> PaintContextId {
        self.id
    }

    /// Return the parent context, or None for the root context.
    #[must_use]
    pub const fn parent(&self) -> Option<PaintContextId> {
        self.parent
    }

    /// Return the node that introduced this context, if any.
    #[must_use]
    pub const fn node(&self) -> Option<&PaintNode> {
        self.node
    }

    /// Return this context's structural kind.
    #[must_use]
    pub const fn kind(&self) -> PaintStackingContextKind {
        self.kind
    }

    /// Return the original structural depth of this context.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the signed z-index used to place this context in its parent.
    #[must_use]
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the explicit source-order hint used to place this context.
    #[must_use]
    pub const fn order(&self) -> u64 {
        self.order
    }

    /// Return the generated preorder source order of this context.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the local group opacity.
    #[must_use]
    pub const fn opacity(&self) -> u8 {
        self.opacity
    }

    /// Return the local child transform.
    #[must_use]
    pub const fn transform(&self) -> PaintTransform {
        self.transform
    }

    /// Return the retained structural clipping scope, if any.
    #[must_use]
    pub const fn scope(&self) -> Option<PaintStackingScope<'a>> {
        self.scope
    }

    /// Return the ordinary clip rectangle, if this is a clipped context.
    #[must_use]
    pub const fn clip_rect(&self) -> Option<PaintRect> {
        match self.scope {
            Some(PaintStackingScope::Clip(rect)) => Some(rect),
            Some(PaintStackingScope::ClipChain(_)) | None => None,
        }
    }

    /// Return the retained immutable clip chain, if this is a chain context.
    #[must_use]
    pub const fn clip_chain(&self) -> Option<&PaintClipChain> {
        match self.scope {
            Some(PaintStackingScope::ClipChain(chain)) => Some(chain),
            Some(PaintStackingScope::Clip(_)) | None => None,
        }
    }

    /// Return whether this context isolates its children from its parent.
    #[must_use]
    pub const fn is_isolated(&self) -> bool {
        self.isolated
    }

    /// Alias for [`Self::is_isolated`].
    #[must_use]
    pub const fn isolation(&self) -> bool {
        self.is_isolated()
    }

    /// Return whether a renderer must preserve this context as a group.
    #[must_use]
    pub fn requires_group(&self) -> bool {
        self.kind != PaintStackingContextKind::Root
            && (self.isolated
                || self.opacity != u8::MAX
                || self.transform != PaintTransform::identity()
                || self.scope.is_some())
    }

    /// Return direct child items in resolved context order.
    #[must_use]
    pub fn items(&self) -> &[PaintContextItem<'_>] {
        &self.items
    }

    /// Return direct paint nodes in resolved context order.
    pub fn nodes(&self) -> impl Iterator<Item = PaintOrderEntry<'_>> + '_ {
        self.items.iter().filter_map(|item| match item {
            PaintContextItem::Node(entry) => Some(*entry),
            PaintContextItem::Context(_) => None,
        })
    }

    /// Return nested context identities in resolved context order.
    pub fn child_contexts(&self) -> impl Iterator<Item = PaintContextId> + '_ {
        self.items.iter().filter_map(|item| match item {
            PaintContextItem::Node(_) => None,
            PaintContextItem::Context(entry) => Some(entry.context),
        })
    }

    /// Alias for [`Self::child_contexts`].
    pub fn children(&self) -> impl Iterator<Item = PaintContextId> + '_ {
        self.child_contexts()
    }
}

/// Resolved, non-mutating view of a paint list's stacking contexts.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintOrder<'a> {
    contexts: Vec<PaintStackingContext<'a>>,
    entries: Vec<PaintOrderEntry<'a>>,
}

impl<'a> PaintOrder<'a> {
    /// Return all contexts, with the root context at index zero.
    #[must_use]
    pub fn contexts(&self) -> &[PaintStackingContext<'a>] {
        &self.contexts
    }

    /// Return the root context.
    #[must_use]
    pub fn root(&self) -> &PaintStackingContext<'a> {
        &self.contexts[PaintContextId::new(0).get()]
    }

    /// Return a context by stable identity.
    #[must_use]
    pub fn context(&self, id: PaintContextId) -> Option<&PaintStackingContext<'a>> {
        self.contexts.get(id.get())
    }

    /// Return the structurally ordered entries without claiming that groups
    /// can be lowered to one flat stream.
    #[must_use]
    pub fn entries(&self) -> &[PaintOrderEntry<'a>] {
        &self.entries
    }

    /// Return an iterator over the analyzed entries.
    pub fn iter(&self) -> std::slice::Iter<'_, PaintOrderEntry<'a>> {
        self.entries.iter()
    }

    /// Alias for [`Self::iter`].
    pub fn ordered(&self) -> std::slice::Iter<'_, PaintOrderEntry<'a>> {
        self.iter()
    }

    /// Return the original nodes in resolved paint order.
    pub fn nodes(&self) -> impl Iterator<Item = &'a PaintNode> + '_ {
        self.entries.iter().map(|entry| entry.node)
    }

    /// Return the number of analyzed paint nodes.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no paint nodes were analyzed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether all structural contexts can be represented as a flat
    /// node stream without dropping opacity, transform, or isolation.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.contexts.iter().all(|context| !context.requires_group())
    }

    /// Return a flat stream only when no structural group would be lost.
    ///
    /// A caller that cannot consume contexts must handle the explicit
    /// unsupported result; `PaintIR` never silently flattens them.
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a context requires grouping.
    pub fn flatten(&self) -> Result<&[PaintOrderEntry<'a>], PaintOrderError> {
        if let Some(context) = self.contexts.iter().find(|context| context.requires_group()) {
            return Err(PaintOrderError::unsupported(format!(
                "paint order requires {:?} context {} to remain grouped",
                context.kind,
                context.id.get()
            )));
        }
        Ok(&self.entries)
    }

    /// Alias for [`Self::flatten`].
    ///
    /// # Errors
    ///
    /// Returns an unsupported-order error when a context requires grouping.
    pub fn linearized(&self) -> Result<&[PaintOrderEntry<'_>], PaintOrderError> {
        self.flatten()
    }
}

impl<'order, 'list> IntoIterator for &'order PaintOrder<'list> {
    type Item = &'order PaintOrderEntry<'list>;
    type IntoIter = std::slice::Iter<'order, PaintOrderEntry<'list>>;

    fn into_iter(self) -> Self::IntoIter {
        self.entries.iter()
    }
}

/// Alias for [`PaintOrder`].
pub type PaintStack<'a> = PaintOrder<'a>;
/// Alias for [`PaintStackingContext`].
pub type PaintContext<'a> = PaintStackingContext<'a>;

#[derive(Clone, Copy)]
struct PaintContextDescriptor<'a> {
    kind: PaintStackingContextKind,
    opacity: u8,
    transform: PaintTransform,
    isolated: bool,
    scope: Option<PaintStackingScope<'a>>,
}

fn analyze_stacking(list: &PaintList) -> Result<PaintOrder<'_>, PaintOrderError> {
    let mut contexts = vec![PaintStackingContext {
        id: PaintContextId::new(0),
        parent: None,
        node: None,
        kind: PaintStackingContextKind::Root,
        depth: 0,
        z_index: 0,
        order: 0,
        source_order: 0,
        opacity: u8::MAX,
        transform: PaintTransform::identity(),
        isolated: false,
        scope: None,
        items: Vec::new(),
    }];
    let mut context_stack: Vec<PaintContextId> = Vec::new();

    for event in list.events() {
        match event {
            PaintTraversalEvent::Enter { node, depth, source_order } => {
                let parent = context_stack.last().copied().unwrap_or_default();
                if let Some(descriptor) = context_descriptor(node) {
                    if contexts.len() >= MAX_PAINT_CONTEXTS {
                        return Err(PaintOrderError::limit(format!(
                            "paint order has {} contexts; maximum is {}",
                            contexts.len().saturating_add(1),
                            MAX_PAINT_CONTEXTS
                        )));
                    }
                    let stacking = node.stacking();
                    let id = PaintContextId::new(contexts.len());
                    let key = PaintOrderKey::new(stacking, source_order);
                    contexts[parent.get()]
                        .items
                        .push(PaintContextItem::Context(PaintContextEntry { context: id, key }));
                    contexts.push(PaintStackingContext {
                        id,
                        parent: Some(parent),
                        node: Some(node),
                        kind: descriptor.kind,
                        depth,
                        z_index: stacking.z_index,
                        order: stacking.order,
                        source_order,
                        opacity: descriptor.opacity,
                        transform: descriptor.transform,
                        isolated: descriptor.isolated,
                        scope: descriptor.scope,
                        items: Vec::new(),
                    });
                    context_stack.push(id);
                    if is_paintable(node) {
                        contexts[id.get()].items.push(PaintContextItem::Node(
                            PaintOrderEntry::new(node, id, depth, source_order),
                        ));
                    }
                } else {
                    let context = context_stack.last().copied().unwrap_or_default();
                    if is_paintable(node) {
                        contexts[context.get()].items.push(PaintContextItem::Node(
                            PaintOrderEntry::new(node, context, depth, source_order),
                        ));
                    }
                    context_stack.push(context);
                }
            }
            PaintTraversalEvent::Exit { .. } => {
                let _ = context_stack.pop();
            }
        }
    }

    for context in &mut contexts {
        context.items.sort_by_key(|item| item.key());
    }

    let mut entries = Vec::with_capacity(list.node_count());
    flatten_context(&contexts, PaintContextId::new(0), 0, &mut entries)?;
    Ok(PaintOrder { contexts, entries })
}

impl<'a> PaintOrderEntry<'a> {
    fn new(
        node: &'a PaintNode,
        context: PaintContextId,
        depth: usize,
        source_order: usize,
    ) -> Self {
        let stacking = node.stacking();
        Self {
            node,
            context,
            depth,
            source_order,
            z_index: stacking.z_index,
            order: stacking.order,
        }
    }
}

fn flatten_context<'a>(
    contexts: &[PaintStackingContext<'a>],
    id: PaintContextId,
    depth: usize,
    entries: &mut Vec<PaintOrderEntry<'a>>,
) -> Result<(), PaintOrderError> {
    if depth > MAX_PAINT_DEPTH {
        return Err(PaintOrderError::limit(format!(
            "paint order context depth {depth} exceeds maximum {MAX_PAINT_DEPTH}"
        )));
    }
    let context = contexts
        .get(id.get())
        .ok_or_else(|| PaintOrderError::limit("paint order references a missing context"))?;
    for item in &context.items {
        match item {
            PaintContextItem::Node(entry) => {
                if entries.len() >= MAX_PAINT_NODES {
                    return Err(PaintOrderError::limit(format!(
                        "paint order has {} entries; maximum is {}",
                        entries.len().saturating_add(1),
                        MAX_PAINT_NODES
                    )));
                }
                entries.push(*entry);
            }
            PaintContextItem::Context(entry) => {
                flatten_context(contexts, entry.context, depth.saturating_add(1), entries)?;
            }
        }
    }
    Ok(())
}

fn context_descriptor(node: &PaintNode) -> Option<PaintContextDescriptor<'_>> {
    match node {
        PaintNode::Custom(_) => None,
        PaintNode::Clip(clip) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Clip,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: Some(PaintStackingScope::Clip(clip.rect)),
        }),
        PaintNode::ClipChain(clip) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::ClipChain,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: Some(PaintStackingScope::ClipChain(&clip.chain)),
        }),
        PaintNode::OpacityGroup(group) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Opacity,
            opacity: group.opacity,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: None,
        }),
        PaintNode::Transform(transform) => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Transform,
            opacity: u8::MAX,
            transform: transform.transform,
            isolated: true,
            scope: None,
        }),
        _ if node.stacking().context => Some(PaintContextDescriptor {
            kind: PaintStackingContextKind::Explicit,
            opacity: u8::MAX,
            transform: PaintTransform::identity(),
            isolated: true,
            scope: None,
        }),
        _ => None,
    }
}

const fn is_paintable(node: &PaintNode) -> bool {
    matches!(
        node,
        PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Gradient(_)
            | PaintNode::Shadow(_)
            | PaintNode::Image(_)
    )
}
