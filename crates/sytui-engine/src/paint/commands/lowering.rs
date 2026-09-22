use std::fmt;

use super::super::{
    geometry::{PaintClipChain, PaintRect, PaintTransform, StackingMetadata},
    types::{MAX_PAINT_CONTEXTS, MAX_PAINT_DEPTH, MAX_PAINT_NODES},
};
use super::model::{PaintList, PaintNode, PaintNodeKind, PaintTraversalEvent};

impl PaintList {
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
