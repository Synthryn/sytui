use std::fmt;

use super::super::super::geometry::{PaintClipChain, PaintRect, PaintTransform, StackingMetadata};
pub(super) use super::super::model::PaintList;
use super::super::model::{PaintNode, PaintNodeKind};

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
#[non_exhaustive]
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
    pub(super) fn unsupported(message: impl Into<String>) -> Self {
        Self { kind: PaintOrderErrorKind::Unsupported, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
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
    pub(super) id: PaintContextId,
    pub(super) parent: Option<PaintContextId>,
    pub(super) node: Option<&'a PaintNode>,
    pub(super) kind: PaintStackingContextKind,
    pub(super) depth: usize,
    pub(super) z_index: i32,
    pub(super) order: u64,
    pub(super) source_order: usize,
    pub(super) opacity: u8,
    pub(super) transform: PaintTransform,
    pub(super) isolated: bool,
    pub(super) scope: Option<PaintStackingScope<'a>>,
    pub(super) items: Vec<PaintContextItem<'a>>,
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
    pub(super) contexts: Vec<PaintStackingContext<'a>>,
    pub(super) entries: Vec<PaintOrderEntry<'a>>,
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
