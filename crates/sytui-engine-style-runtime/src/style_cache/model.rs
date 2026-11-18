//! Style cache identity, context, statistics and errors.

use std::fmt;

use crate::{
    ByteSpan, LayoutViewport, RelationshipNode, StyleEnvironment, StyleEnvironmentGenerations,
    StyleLocalStateKey, StyleParameterError, StyleProgramError, StyleRelationshipKind,
    StyleValueCompileError, UtilityParseError,
};

/// Default number of computed style entries retained by one cache.
pub const DEFAULT_STYLE_CACHE_ENTRIES: usize = 256;
/// Default weighted memory budget for computed style entries.
pub const DEFAULT_STYLE_CACHE_WEIGHT: usize = 4 * 1024 * 1024;

/// A stable node identity used for local-state cache dependencies.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCacheNodeIdentity {
    /// Stable node identifier.
    pub id: u64,
    /// Generation for this node identifier.
    pub generation: u64,
}

impl StyleCacheNodeIdentity {
    /// Construct a state dependency identity.
    #[must_use]
    pub const fn new(id: u64, generation: u64) -> Self {
        Self { id, generation }
    }
}

/// Runtime generations used to project a style input onto a cache key.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCacheContext {
    pub(super) state_identity: Option<StyleCacheNodeIdentity>,
    pub(super) state_generation: u64,
    pub(super) relationship_target: Option<RelationshipNode>,
    pub(super) relationship_generation: u64,
    pub(super) viewport_generation: u64,
    pub(super) container_generation: u64,
    pub(super) environment: StyleEnvironmentGenerations,
    pub(super) environment_evidence: Option<StyleEnvironment>,
    pub(super) viewport: Option<(u32, u32)>,
    pub(super) local_state: [Option<bool>; 9],
    pub(super) local_mouse: Option<bool>,
    pub(super) relationship_state: [Option<bool>; 18],
}

impl StyleCacheContext {
    /// Construct a context with no runtime dependencies.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            state_identity: None,
            state_generation: 0,
            relationship_target: None,
            relationship_generation: 0,
            viewport_generation: 0,
            container_generation: 0,
            environment: StyleEnvironmentGenerations::new(0, 0, 0),
            environment_evidence: None,
            viewport: None,
            local_state: [None; 9],
            local_mouse: None,
            relationship_state: [None; 18],
        }
    }

    /// Attach a local-state identity and frame generation.
    #[must_use]
    pub const fn with_state(mut self, identity: StyleCacheNodeIdentity, generation: u64) -> Self {
        self.state_identity = Some(identity);
        self.state_generation = generation;
        self
    }

    /// Attach a relationship-index target and its current index generation.
    #[must_use]
    pub const fn with_relationship(mut self, target: RelationshipNode, generation: u64) -> Self {
        self.relationship_target = Some(target);
        self.relationship_generation = generation;
        self
    }

    /// Attach the current viewport/layout generation.
    #[must_use]
    pub const fn with_viewport_generation(mut self, generation: u64) -> Self {
        self.viewport_generation = generation;
        self
    }

    /// Attach the current measured-container generation.
    #[must_use]
    pub const fn with_container_generation(mut self, generation: u64) -> Self {
        self.container_generation = generation;
        self
    }

    /// Attach capability, route, and motion generations.
    #[must_use]
    pub const fn with_environment_generations(
        mut self,
        generations: StyleEnvironmentGenerations,
    ) -> Self {
        self.environment = generations;
        if let Some(evidence) = self.environment_evidence {
            self.environment_evidence = Some(StyleEnvironment::with_generations(
                generations,
                evidence.capabilities(),
                evidence.route(),
                evidence.motion(),
            ));
        }
        self
    }

    /// Attach current capability, route, and motion evidence.
    #[must_use]
    pub const fn with_environment(mut self, evidence: StyleEnvironment) -> Self {
        self.environment = evidence.generations();
        self.environment_evidence = Some(evidence);
        self
    }

    /// Attach the current logical viewport and its layout generation.
    #[must_use]
    pub const fn with_viewport(mut self, viewport: LayoutViewport, generation: u64) -> Self {
        self.viewport = Some((viewport.columns, viewport.rows));
        self.viewport_generation = generation;
        self
    }

    /// Attach one committed local interaction-state observation.
    #[must_use]
    pub const fn with_local_variant_state(
        mut self,
        state: StyleLocalStateKey,
        value: bool,
    ) -> Self {
        self.local_state[local_state_index(state)] = Some(value);
        self
    }

    /// Attach committed pointer/mouse capability evidence for local hover.
    #[must_use]
    pub const fn with_local_mouse(mut self, value: bool) -> Self {
        self.local_mouse = Some(value);
        self
    }

    /// Attach one evaluated ancestor/group or preceding-sibling/peer state.
    #[must_use]
    pub const fn with_relationship_variant_state(
        mut self,
        kind: StyleRelationshipKind,
        state: StyleLocalStateKey,
        value: bool,
    ) -> Self {
        self.relationship_state[relationship_state_index(kind, state)] = Some(value);
        self
    }

    /// Return the context with all relationship state evidence cleared.
    #[must_use]
    pub const fn without_relationship_states(mut self) -> Self {
        self.relationship_state = [None; 18];
        self
    }

    /// Return the evidence for one relationship kind and local state, if observed.
    #[must_use]
    pub const fn relationship_state_evidence(
        self,
        kind: StyleRelationshipKind,
        state: StyleLocalStateKey,
    ) -> Option<bool> {
        self.relationship_state[relationship_state_index(kind, state)]
    }

    /// Return the local state identity, when supplied.
    #[must_use]
    pub const fn state_identity(self) -> Option<StyleCacheNodeIdentity> {
        self.state_identity
    }

    /// Return the frame/state generation.
    #[must_use]
    pub const fn state_generation(self) -> u64 {
        self.state_generation
    }

    /// Return the relationship-index target, when supplied.
    #[must_use]
    pub const fn relationship_target(self) -> Option<RelationshipNode> {
        self.relationship_target
    }

    /// Return the relationship index generation.
    #[must_use]
    pub const fn relationship_generation(self) -> u64 {
        self.relationship_generation
    }

    /// Return the viewport/layout generation.
    #[must_use]
    pub const fn viewport_generation(self) -> u64 {
        self.viewport_generation
    }

    /// Return the measured-container generation.
    #[must_use]
    pub const fn container_generation(self) -> u64 {
        self.container_generation
    }

    /// Return capability, route, and motion generations.
    #[must_use]
    pub const fn environment_generations(self) -> StyleEnvironmentGenerations {
        self.environment
    }

    /// Return the color depth rich styles lower to.
    #[must_use]
    pub const fn rich_color_depth(self) -> crate::StyleColorDepth {
        match self.environment_evidence {
            Some(evidence)
                if evidence.capabilities().is_current(self.environment.profile())
                    && evidence.capabilities().is_current(self.environment.route()) =>
            {
                evidence.capabilities().color_depth()
            }
            _ => crate::StyleColorDepth::Unknown,
        }
    }

    /// Return current capability, route, and motion evidence, when supplied.
    #[must_use]
    pub const fn environment_evidence(self) -> Option<StyleEnvironment> {
        self.environment_evidence
    }

    /// Return committed pointer/mouse capability evidence, when supplied.
    #[must_use]
    pub const fn local_mouse(self) -> Option<bool> {
        self.local_mouse
    }

    /// Return the current logical viewport, when supplied.
    #[must_use]
    pub const fn viewport(self) -> Option<LayoutViewport> {
        match self.viewport {
            Some((columns, rows)) => Some(LayoutViewport { columns, rows }),
            None => None,
        }
    }

    pub(crate) const fn local_state_evidence(self, state: StyleLocalStateKey) -> Option<bool> {
        self.local_state[local_state_index(state)]
    }

    fn local_state(self, prefix: &str) -> Option<bool> {
        let state = match prefix {
            "hover" => StyleLocalStateKey::Hover,
            "focus" => StyleLocalStateKey::Focus,
            "focus-visible" => StyleLocalStateKey::FocusVisible,
            "focus-within" => StyleLocalStateKey::FocusWithin,
            "active" => StyleLocalStateKey::Active,
            "disabled" => StyleLocalStateKey::Disabled,
            "selected" => StyleLocalStateKey::Selected,
            "checked" => StyleLocalStateKey::Checked,
            "expanded" => StyleLocalStateKey::Expanded,
            _ => return None,
        };
        self.local_state[local_state_index(state)]
    }

    fn relationship_state(self, prefix: &str) -> Option<bool> {
        let (kind, suffix) = if let Some(suffix) = prefix.strip_prefix("group-") {
            (StyleRelationshipKind::Group, suffix)
        } else {
            let suffix = prefix.strip_prefix("peer-")?;
            (StyleRelationshipKind::Peer, suffix)
        };
        let state = match suffix {
            "hover" => StyleLocalStateKey::Hover,
            "focus" => StyleLocalStateKey::Focus,
            "focus-visible" => StyleLocalStateKey::FocusVisible,
            "focus-within" => StyleLocalStateKey::FocusWithin,
            "active" => StyleLocalStateKey::Active,
            "disabled" => StyleLocalStateKey::Disabled,
            "selected" => StyleLocalStateKey::Selected,
            "checked" => StyleLocalStateKey::Checked,
            "expanded" => StyleLocalStateKey::Expanded,
            _ => return None,
        };
        self.relationship_state_evidence(kind, state)
    }

    pub(super) fn variant_state(self, prefix: &str) -> Option<bool> {
        self.relationship_state(prefix).or_else(|| self.local_state(prefix))
    }
}

impl Default for StyleCacheContext {
    fn default() -> Self {
        Self::new()
    }
}

/// Cache operation counters and current resident usage.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleCacheStats {
    /// Number of computed-program lookups that returned a resident value.
    pub hits: usize,
    /// Number of computed-program lookups that missed or were stale.
    pub misses: usize,
    /// Number of entries removed to satisfy the entry or weight bound.
    pub evictions: usize,
    /// Number of computed values too large to retain.
    pub rejected: usize,
    /// Number of entries removed by explicit invalidation.
    pub invalidations: usize,
    /// Number of resident computed-program entries.
    pub entries: usize,
    /// Estimated weighted resident bytes.
    pub weight: usize,
    /// Total resident list, compilation, and computed-program entries.
    pub resident_entries: usize,
    /// Number of interned utility-list entries.
    pub interned_entries: usize,
    /// Number of typed compilation entries.
    pub compilation_entries: usize,
    /// Number of cached `StyleIR` views.
    pub style_ir_entries: usize,
    /// Number of source lists lexically parsed by the interner.
    pub parses: usize,
}

/// Classification for a cache operation failure.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum StyleCacheErrorKind {
    /// A cache budget is zero.
    InvalidBudget,
    /// Utility source tokenization failed.
    Tokenizer,
    /// Typed utility compilation failed.
    Compiler,
    /// The computed value could not be lowered to `StyleIR`.
    Style,
    /// A program-owned runtime parameter update failed.
    Parameter,
    /// A style program could not be bound to the cache catalog.
    Program,
    /// Native rich ownership could not be admitted.
    Resource,
    /// A context-dependent variant belongs to another runtime boundary.
    UnsupportedVariant,
}

/// Error returned by bounded style-cache operations.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleCacheError {
    /// A cache budget is zero.
    InvalidBudget {
        /// Requested entry budget.
        entries: usize,
        /// Requested weight budget.
        weight: usize,
    },
    /// Utility source tokenization failed.
    Tokenizer(UtilityParseError),
    /// Typed utility compilation failed.
    Compiler(StyleValueCompileError),
    /// Theme output could not be represented by `StyleIR`.
    Style(String),
    /// A program-owned runtime parameter update failed.
    Parameter(StyleParameterError),
    /// A style program could not be bound to the cache catalog.
    Program(StyleProgramError),
    /// Native rich ownership could not be admitted.
    Resource(crate::EngineError),
    /// A context-dependent variant cannot be activated by the generic class
    /// compiler without its owning runtime evidence.
    UnsupportedVariant {
        /// Source span of the variant.
        span: ByteSpan,
        /// Variant prefix that could not be activated.
        prefix: String,
    },
}

impl StyleCacheError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleCacheErrorKind {
        match self {
            Self::InvalidBudget { .. } => StyleCacheErrorKind::InvalidBudget,
            Self::Tokenizer(_) => StyleCacheErrorKind::Tokenizer,
            Self::Compiler(_) => StyleCacheErrorKind::Compiler,
            Self::Style(_) => StyleCacheErrorKind::Style,
            Self::Parameter(_) => StyleCacheErrorKind::Parameter,
            Self::Program(_) => StyleCacheErrorKind::Program,
            Self::Resource(_) => StyleCacheErrorKind::Resource,
            Self::UnsupportedVariant { .. } => StyleCacheErrorKind::UnsupportedVariant,
        }
    }
}

impl fmt::Display for StyleCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBudget { entries, weight } => {
                write!(
                    f,
                    "style cache budget must be non-zero (entries={entries}, weight={weight})"
                )
            }
            Self::Tokenizer(error) => error.fmt(f),
            Self::Compiler(error) => error.fmt(f),
            Self::Style(message) => f.write_str(message),
            Self::Parameter(error) => error.fmt(f),
            Self::Program(error) => error.fmt(f),
            Self::Resource(error) => error.fmt(f),
            Self::UnsupportedVariant { prefix, .. } => {
                write!(f, "style variant {prefix:?} belongs to another runtime boundary")
            }
        }
    }
}

impl std::error::Error for StyleCacheError {}

impl From<UtilityParseError> for StyleCacheError {
    fn from(error: UtilityParseError) -> Self {
        Self::Tokenizer(error)
    }
}

impl From<StyleValueCompileError> for StyleCacheError {
    fn from(error: StyleValueCompileError) -> Self {
        Self::Compiler(error)
    }
}

impl From<StyleParameterError> for StyleCacheError {
    fn from(error: StyleParameterError) -> Self {
        Self::Parameter(error)
    }
}

impl From<StyleProgramError> for StyleCacheError {
    fn from(error: StyleProgramError) -> Self {
        Self::Program(error)
    }
}

const fn local_state_index(state: StyleLocalStateKey) -> usize {
    match state {
        StyleLocalStateKey::Hover => 0,
        StyleLocalStateKey::Focus => 1,
        StyleLocalStateKey::FocusVisible => 2,
        StyleLocalStateKey::FocusWithin => 3,
        StyleLocalStateKey::Active => 4,
        StyleLocalStateKey::Disabled => 5,
        StyleLocalStateKey::Selected => 6,
        StyleLocalStateKey::Checked => 7,
        StyleLocalStateKey::Expanded => 8,
    }
}

const fn relationship_state_index(kind: StyleRelationshipKind, state: StyleLocalStateKey) -> usize {
    let offset = match kind {
        StyleRelationshipKind::Group => 0,
        StyleRelationshipKind::Peer => 9,
    };
    offset + local_state_index(state)
}
