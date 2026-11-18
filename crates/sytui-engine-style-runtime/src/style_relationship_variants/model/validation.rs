//! Validation of relationship limits, index mutations and the errors they raise.

use super::{
    BTreeMap, BTreeSet, ByteSpan, IndexedNode, MAX_STYLE_RELATIONSHIP_DEPTH,
    MAX_STYLE_RELATIONSHIP_EDGES, MAX_STYLE_RELATIONSHIP_FANOUT, MAX_STYLE_RELATIONSHIP_NODES,
    MAX_STYLE_RELATIONSHIP_PREDICATES, MAX_STYLE_RELATIONSHIP_VARIANTS, NodeId, RelationshipEdge,
    RelationshipNode, ReverseKey, StyleRelationshipError, StyleRelationshipErrorKind,
    StyleRelationshipIndex, StyleRelationshipKind, StyleRelationshipLimits,
    StyleRelationshipProgram, StyleRelationshipUpdateInvalidation, UtilityParseError,
};
use std::{fmt, mem};

impl StyleRelationshipLimits {
    /// Construct and validate custom bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn new(
        max_nodes: usize,
        max_depth: usize,
        max_fanout: usize,
        max_variants: usize,
    ) -> Result<Self, StyleRelationshipError> {
        let limits = Self {
            max_nodes,
            max_depth,
            max_fanout,
            max_variants,
            max_edges: max_fanout.saturating_mul(MAX_STYLE_RELATIONSHIP_PREDICATES),
        };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate custom bounds against canonical ceilings.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn validate(self) -> Result<(), StyleRelationshipError> {
        if self.max_nodes == 0 || self.max_nodes > MAX_STYLE_RELATIONSHIP_NODES {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::NodeLimitExceeded,
                "relationship node limit is outside its bound",
            ));
        }
        if self.max_depth == 0 || self.max_depth > MAX_STYLE_RELATIONSHIP_DEPTH {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::DepthExceeded,
                "relationship depth limit is outside its bound",
            ));
        }
        if self.max_fanout == 0 || self.max_fanout > MAX_STYLE_RELATIONSHIP_FANOUT {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::FanoutExceeded,
                "relationship fanout limit is outside its bound",
            ));
        }
        if self.max_variants == 0 || self.max_variants > MAX_STYLE_RELATIONSHIP_VARIANTS {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::VariantLimitExceeded,
                "relationship variant limit is outside its bound",
            ));
        }
        if self.max_edges == 0 || self.max_edges > MAX_STYLE_RELATIONSHIP_EDGES {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::EdgeLimitExceeded,
                "relationship edge limit is outside its bound",
            ));
        }
        Ok(())
    }
}

impl Default for StyleRelationshipLimits {
    fn default() -> Self {
        Self {
            max_nodes: MAX_STYLE_RELATIONSHIP_NODES,
            max_depth: MAX_STYLE_RELATIONSHIP_DEPTH,
            max_fanout: MAX_STYLE_RELATIONSHIP_FANOUT,
            max_variants: MAX_STYLE_RELATIONSHIP_VARIANTS,
            max_edges: MAX_STYLE_RELATIONSHIP_EDGES,
        }
    }
}

impl StyleRelationshipIndex {
    pub(super) fn reparent(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
        before: Option<NodeId>,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(parent)?;
        let old_parent = self.require(child)?.parent;
        if self.nodes.get(&child.id).is_some_and(|entry| entry.root) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::InvalidInput,
                "relationship roots cannot be appended as children",
            ));
        }
        if old_parent == Some(parent.id)
            && before.is_none()
            && self.nodes.get(&parent.id).and_then(|entry| entry.children.last()) == Some(&child.id)
        {
            return Ok(StyleRelationshipUpdateInvalidation::empty());
        }
        self.ensure_attachable(parent.id, child.id, old_parent)?;
        let subtree = self.subtree_ids(child.id)?;
        let mut affected: BTreeSet<_> = subtree.into_iter().collect();
        if let Some(old_parent) = old_parent {
            affected.extend(self.children_ids(old_parent));
        }
        affected.extend(self.children_ids(parent.id));
        let planned =
            self.plan_reparent_edges(&affected, child.id, old_parent, parent.id, before)?;
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| StyleRelationshipError::missing(old_parent))?
                .children
                .retain(|id| *id != child.id);
        }
        self.nodes
            .get_mut(&child.id)
            .ok_or_else(|| StyleRelationshipError::missing(child.id))?
            .parent = Some(parent.id);
        let parent_entry = self
            .nodes
            .get_mut(&parent.id)
            .ok_or_else(|| StyleRelationshipError::missing(parent.id))?;
        let position = before
            .and_then(|before| parent_entry.children.iter().position(|id| *id == before))
            .unwrap_or(parent_entry.children.len());
        parent_entry.children.insert(position, child.id);
        let mut invalidated = BTreeSet::new();
        self.refresh_planned_targets(planned, &mut invalidated);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    pub(super) fn ensure_new(&self, node: RelationshipNode) -> Result<(), StyleRelationshipError> {
        if self.nodes.len() >= self.limits.max_nodes {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::NodeLimitExceeded,
                "relationship node limit exceeded",
            ));
        }
        if self.nodes.contains_key(&node.id) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::DuplicateNode,
                "relationship node is already indexed",
            ));
        }
        Ok(())
    }

    pub(super) fn ensure_attachable(
        &self,
        parent: NodeId,
        child: NodeId,
        old_parent: Option<NodeId>,
    ) -> Result<(), StyleRelationshipError> {
        let Some(parent_entry) = self.nodes.get(&parent) else {
            return Err(StyleRelationshipError::missing(parent));
        };
        if old_parent != Some(parent) && parent_entry.children.len() >= self.limits.max_fanout {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::FanoutExceeded,
                "relationship parent fanout exceeded",
            ));
        }
        if parent == child || self.is_descendant(parent, child)? {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::CycleDetected,
                "relationship update would create a cycle",
            ));
        }
        let parent_depth = self.depth(parent)?;
        let subtree_height =
            if self.nodes.contains_key(&child) { self.subtree_height(child)? } else { 1 };
        if parent_depth
            .checked_add(1)
            .and_then(|depth| depth.checked_add(subtree_height.saturating_sub(1)))
            .is_none_or(|depth| depth > self.limits.max_depth)
        {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::DepthExceeded,
                "relationship tree depth exceeded",
            ));
        }
        Ok(())
    }

    pub(super) fn require(
        &self,
        node: RelationshipNode,
    ) -> Result<&IndexedNode, StyleRelationshipError> {
        let Some(entry) = self.nodes.get(&node.id) else {
            return Err(StyleRelationshipError::missing(node.id));
        };
        if entry.handle.generation != node.generation {
            return Err(StyleRelationshipError::stale(node));
        }
        Ok(entry)
    }

    pub(super) fn depth(&self, node: NodeId) -> Result<usize, StyleRelationshipError> {
        let mut current = Some(node);
        let mut seen = BTreeSet::new();
        let mut depth = 0usize;
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if depth > self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
            depth = depth.saturating_add(1);
        }
        Ok(depth.saturating_sub(1))
    }

    pub(super) fn is_descendant(
        &self,
        node: NodeId,
        possible_ancestor: NodeId,
    ) -> Result<bool, StyleRelationshipError> {
        let mut current = Some(node);
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if id == possible_ancestor {
                return Ok(true);
            }
            if seen.len() > self.limits.max_depth.saturating_add(1) {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
        }
        Ok(false)
    }

    pub(super) fn subtree_ids(&self, root: NodeId) -> Result<Vec<NodeId>, StyleRelationshipError> {
        let mut output = Vec::new();
        let mut stack = vec![(root, 0usize)];
        let mut seen = BTreeSet::new();
        while let Some((id, depth)) = stack.pop() {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if output.len() >= self.limits.max_nodes {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::NodeLimitExceeded,
                    "relationship subtree exceeds the node bound",
                ));
            }
            if depth > self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship subtree depth exceeded",
                ));
            }
            output.push(id);
            let Some(entry) = self.nodes.get(&id) else {
                return Err(StyleRelationshipError::missing(id));
            };
            if entry.children.len() > self.limits.max_fanout {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::FanoutExceeded,
                    "relationship subtree fanout exceeded",
                ));
            }
            for child in entry.children.iter().rev() {
                stack.push((*child, depth.saturating_add(1)));
            }
        }
        Ok(output)
    }

    pub(super) fn subtree_height(&self, root: NodeId) -> Result<usize, StyleRelationshipError> {
        let mut stack = vec![(root, 1usize)];
        let mut seen = BTreeSet::new();
        let mut height = 1usize;
        while let Some((id, depth)) = stack.pop() {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if depth > self.limits.max_depth.saturating_add(1) {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship subtree depth exceeded",
                ));
            }
            height = height.max(depth);
            let Some(entry) = self.nodes.get(&id) else {
                return Err(StyleRelationshipError::missing(id));
            };
            for child in &entry.children {
                stack.push((*child, depth.saturating_add(1)));
            }
        }
        Ok(height)
    }

    pub(super) fn children_ids(&self, parent: NodeId) -> Vec<NodeId> {
        self.nodes.get(&parent).map_or_else(Vec::new, |entry| entry.children.clone())
    }

    pub(super) fn ancestor_ids(&self, mut current: Option<NodeId>) -> Vec<NodeId> {
        let mut ancestors = Vec::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) || ancestors.len() >= self.limits.max_depth {
                return Vec::new();
            }
            ancestors.push(id);
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
        }
        ancestors
    }

    pub(super) fn preceding_siblings(&self, target: NodeId) -> Vec<NodeId> {
        let Some(parent) = self.nodes.get(&target).and_then(|entry| entry.parent) else {
            return Vec::new();
        };
        let Some(parent) = self.nodes.get(&parent) else { return Vec::new() };
        let Some(position) = parent.children.iter().position(|id| *id == target) else {
            return Vec::new();
        };
        parent.children[..position].to_vec()
    }

    pub(super) fn edges_for_program(
        &self,
        target: NodeId,
        program: &StyleRelationshipProgram,
    ) -> Result<BTreeSet<RelationshipEdge>, StyleRelationshipError> {
        let Some(entry) = self.nodes.get(&target) else {
            return Err(StyleRelationshipError::missing(target));
        };
        let ancestors = self.ancestor_ids(entry.parent);
        let peers = self.preceding_siblings(target);
        self.edges_for_sources(program, &ancestors, &peers)
    }

    pub(super) fn edges_for_sources(
        &self,
        program: &StyleRelationshipProgram,
        ancestors: &[NodeId],
        peers: &[NodeId],
    ) -> Result<BTreeSet<RelationshipEdge>, StyleRelationshipError> {
        let mut edges = BTreeSet::new();
        for variant in &program.variants {
            for predicate in &variant.predicates {
                let sources = match predicate.kind() {
                    StyleRelationshipKind::Group => ancestors,
                    StyleRelationshipKind::Peer => peers,
                };
                for source in sources {
                    let inserted = edges.insert(RelationshipEdge {
                        kind: predicate.kind(),
                        source: *source,
                        predicate: predicate.local().clone(),
                    });
                    if inserted && edges.len() > self.limits.max_edges {
                        return Err(StyleRelationshipError::limit(
                            StyleRelationshipErrorKind::EdgeLimitExceeded,
                            "relationship target edge bound exceeded",
                        ));
                    }
                }
            }
        }
        Ok(edges)
    }

    pub(super) fn plan_reparent_edges(
        &self,
        targets: &BTreeSet<NodeId>,
        child: NodeId,
        old_parent: Option<NodeId>,
        new_parent: NodeId,
        before: Option<NodeId>,
    ) -> Result<BTreeMap<NodeId, BTreeSet<RelationshipEdge>>, StyleRelationshipError> {
        let mut planned = BTreeMap::new();
        for target in targets {
            let Some(program) = self.nodes.get(target).and_then(|entry| entry.program.as_ref())
            else {
                continue;
            };
            let ancestors = self.projected_ancestors(*target, child, new_parent)?;
            let peers = self.projected_peers(*target, child, old_parent, new_parent, before);
            planned.insert(*target, self.edges_for_sources(program, &ancestors, &peers)?);
        }
        Ok(planned)
    }

    pub(super) fn projected_ancestors(
        &self,
        target: NodeId,
        child: NodeId,
        new_parent: NodeId,
    ) -> Result<Vec<NodeId>, StyleRelationshipError> {
        let mut current = if target == child {
            Some(new_parent)
        } else {
            self.nodes.get(&target).and_then(|entry| entry.parent)
        };
        let mut ancestors = Vec::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if ancestors.len() >= self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            ancestors.push(id);
            current = if id == child {
                Some(new_parent)
            } else {
                self.nodes.get(&id).and_then(|entry| entry.parent)
            };
        }
        Ok(ancestors)
    }

    pub(super) fn projected_peers(
        &self,
        target: NodeId,
        child: NodeId,
        old_parent: Option<NodeId>,
        new_parent: NodeId,
        before: Option<NodeId>,
    ) -> Vec<NodeId> {
        let parent = if target == child {
            Some(new_parent)
        } else {
            self.nodes.get(&target).and_then(|entry| entry.parent)
        };
        let Some(parent) = parent else { return Vec::new() };
        let mut children = self.children_ids(parent);
        if old_parent == Some(parent) {
            children.retain(|id| *id != child);
        }
        if new_parent == parent {
            let position = before
                .and_then(|before| children.iter().position(|id| *id == before))
                .unwrap_or(children.len());
            children.insert(position, child);
        }
        children
            .iter()
            .position(|id| *id == target)
            .map_or_else(Vec::new, |position| children[..position].to_vec())
    }

    pub(super) fn refresh_targets(
        &mut self,
        targets: &BTreeSet<NodeId>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        for target in targets {
            self.refresh_target(*target, invalidated);
        }
    }

    pub(super) fn refresh_planned_targets(
        &mut self,
        planned: BTreeMap<NodeId, BTreeSet<RelationshipEdge>>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        for (target, edges) in planned {
            self.replace_target_edges(target, edges, invalidated);
        }
    }

    pub(super) fn refresh_target(
        &mut self,
        target: NodeId,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        let Some(program) = self.nodes.get(&target).and_then(|entry| entry.program.clone()) else {
            return;
        };
        let Ok(new_edges) = self.edges_for_program(target, &program) else {
            // A topology update can only reduce the old candidate set after
            // validation. If a malformed external state ever violates that
            // invariant, clear the edge set and fail closed.
            self.replace_target_edges(target, BTreeSet::new(), invalidated);
            return;
        };
        self.replace_target_edges(target, new_edges, invalidated);
    }

    pub(super) fn replace_target_edges(
        &mut self,
        target: NodeId,
        new_edges: BTreeSet<RelationshipEdge>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        let old_edges = self
            .nodes
            .get_mut(&target)
            .map_or_else(BTreeSet::new, |entry| mem::take(&mut entry.edges));
        if old_edges == new_edges {
            if let Some(entry) = self.nodes.get_mut(&target) {
                entry.edges = new_edges;
            }
            return;
        }
        for edge in &old_edges {
            self.remove_reverse_edge(target, edge);
        }
        self.add_target_edges(target, &new_edges);
        if let Some(entry) = self.nodes.get_mut(&target) {
            entry.edges = new_edges;
            invalidated.insert(entry.handle);
        }
    }

    pub(super) fn remove_target_edges(&mut self, target: NodeId) {
        let old_edges = self
            .nodes
            .get_mut(&target)
            .map_or_else(BTreeSet::new, |entry| mem::take(&mut entry.edges));
        for edge in &old_edges {
            self.remove_reverse_edge(target, edge);
        }
    }

    pub(super) fn add_target_edges(&mut self, target: NodeId, edges: &BTreeSet<RelationshipEdge>) {
        for edge in edges {
            let key = ReverseKey {
                kind: edge.kind,
                source: edge.source,
                predicate: edge.predicate.clone(),
            };
            self.reverse.entry(key.clone()).or_default().insert(target);
            self.source_keys.entry(edge.source).or_default().insert(key);
        }
    }

    pub(super) fn remove_reverse_edge(&mut self, target: NodeId, edge: &RelationshipEdge) {
        let key =
            ReverseKey { kind: edge.kind, source: edge.source, predicate: edge.predicate.clone() };
        if let Some(targets) = self.reverse.get_mut(&key) {
            targets.remove(&target);
            if targets.is_empty() {
                self.reverse.remove(&key);
                if let Some(keys) = self.source_keys.get_mut(&edge.source) {
                    keys.remove(&key);
                    if keys.is_empty() {
                        self.source_keys.remove(&edge.source);
                    }
                }
            }
        }
    }

    pub(super) fn reverse_dependents(
        &self,
        sources: &BTreeSet<NodeId>,
    ) -> BTreeSet<RelationshipNode> {
        sources
            .iter()
            .filter_map(|source| self.source_keys.get(source))
            .flat_map(|keys| keys.iter())
            .filter_map(|key| self.reverse.get(key))
            .flat_map(|targets| targets.iter())
            .filter_map(|target| self.nodes.get(target).map(|entry| entry.handle))
            .collect()
    }
}

impl StyleRelationshipError {
    pub(super) fn invalid(kind: StyleRelationshipErrorKind, message: impl Into<String>) -> Self {
        if matches!(kind, StyleRelationshipErrorKind::DuplicateVariant) {
            Self::DuplicateVariant(message.into())
        } else if matches!(kind, StyleRelationshipErrorKind::InvalidInput) {
            Self::InvalidInput(message.into())
        } else {
            Self::Invalid { kind, message: message.into() }
        }
    }

    pub(super) fn limit(kind: StyleRelationshipErrorKind, message: impl Into<String>) -> Self {
        Self::Limit { kind, message: message.into() }
    }

    pub(super) fn missing(node: NodeId) -> Self {
        Self::MissingNode(node)
    }

    pub(super) fn stale(node: RelationshipNode) -> Self {
        Self::StaleGeneration(node)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleRelationshipErrorKind {
        match self {
            Self::Tokenizer(_) => StyleRelationshipErrorKind::Tokenizer,
            Self::UnsupportedVariant { .. } => StyleRelationshipErrorKind::UnsupportedVariant,
            Self::InvalidInput(_) => StyleRelationshipErrorKind::InvalidInput,
            Self::Invalid { kind, .. } | Self::Limit { kind, .. } => *kind,
            Self::DuplicateVariant(_) => StyleRelationshipErrorKind::DuplicateVariant,
            Self::MissingNode(_) => StyleRelationshipErrorKind::MissingNode,
            Self::StaleGeneration(_) => StyleRelationshipErrorKind::StaleGeneration,
        }
    }

    /// Return the offending source span, when available.
    #[must_use]
    pub const fn span(&self) -> Option<ByteSpan> {
        match self {
            Self::Tokenizer(error) => Some(error.span()),
            Self::UnsupportedVariant { span, .. } => Some(*span),
            Self::InvalidInput(_)
            | Self::Invalid { .. }
            | Self::DuplicateVariant(_)
            | Self::MissingNode(_)
            | Self::StaleGeneration(_)
            | Self::Limit { .. } => None,
        }
    }
}

impl fmt::Display for StyleRelationshipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tokenizer(error) => error.fmt(f),
            Self::UnsupportedVariant { prefix, .. } => {
                write!(f, "relationship variant {prefix:?} is unsupported")
            }
            Self::InvalidInput(message)
            | Self::Invalid { message, .. }
            | Self::DuplicateVariant(message)
            | Self::Limit { message, .. } => f.write_str(message),
            Self::MissingNode(node) => {
                write!(f, "relationship node {} is missing", node.get())
            }
            Self::StaleGeneration(node) => write!(
                f,
                "relationship node {} generation {} is stale",
                node.id.get(),
                node.generation.get()
            ),
        }
    }
}

impl std::error::Error for StyleRelationshipError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Tokenizer(error) => Some(error),
            Self::UnsupportedVariant { .. }
            | Self::InvalidInput(_)
            | Self::Invalid { .. }
            | Self::DuplicateVariant(_)
            | Self::MissingNode(_)
            | Self::StaleGeneration(_)
            | Self::Limit { .. } => None,
        }
    }
}

impl From<UtilityParseError> for StyleRelationshipError {
    fn from(error: UtilityParseError) -> Self {
        Self::Tokenizer(error)
    }
}
