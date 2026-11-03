use super::super::super::{
    geometry::PaintTransform,
    types::{MAX_PAINT_CONTEXTS, MAX_PAINT_DEPTH, MAX_PAINT_NODES},
};
use super::super::model::{PaintNode, PaintTraversalEvent};
use super::stacking::{
    PaintContextEntry, PaintContextId, PaintContextItem, PaintList, PaintOrder, PaintOrderEntry,
    PaintOrderError, PaintOrderKey, PaintStackingContext, PaintStackingContextKind,
    PaintStackingScope,
};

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
            | PaintNode::Path(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Gradient(_)
            | PaintNode::Shadow(_)
            | PaintNode::Image(_)
    )
}
