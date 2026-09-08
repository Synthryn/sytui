//! Bounded reuse for parsed utility lists and theme-resolved style programs.
//!
//! Parsing is owned by [`StyleUtilityInterner`].  This cache only retains the
//! typed compilation and its computed [`StyleProgram`]; context generations
//! and supplied environment evidence are part of the key only when a class
//! list actually names that context.
//! Theme tokens use the dependency set already recorded by `StyleProgram`, so
//! an unrelated theme mutation does not evict an otherwise reusable result.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::style_ir::StyleIR;
use crate::{
    ByteSpan, InternedUtilityList, LayoutViewport, RelationshipNode, StyleCatalog,
    StyleCatalogDependency, StyleEnvironment, StyleEnvironmentGenerations, StyleLocalStateKey,
    StyleParameterBatch, StyleParameterError, StyleParameterInvalidation, StyleProgram,
    StyleProgramError, StyleProgramId, StyleRelationshipKind, StyleTheme, StyleUtilityInterner,
    StyleValue, StyleValueCompilation, StyleValueCompileError, StyleValueCompiler, UtilityInternId,
    UtilityParseError,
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
    state_identity: Option<StyleCacheNodeIdentity>,
    state_generation: u64,
    relationship_target: Option<RelationshipNode>,
    relationship_generation: u64,
    viewport_generation: u64,
    container_generation: u64,
    environment: StyleEnvironmentGenerations,
    environment_evidence: Option<StyleEnvironment>,
    viewport: Option<(u32, u32)>,
    local_state: [Option<bool>; 9],
    local_mouse: Option<bool>,
    relationship_state: [Option<bool>; 18],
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

    /// Alias for [`Self::with_state`] naming the local variant boundary.
    #[must_use]
    pub const fn with_local_state(self, identity: StyleCacheNodeIdentity, generation: u64) -> Self {
        self.with_state(identity, generation)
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

    /// Return the local state identity, when supplied.
    pub const fn state_identity(self) -> Option<StyleCacheNodeIdentity> {
        self.state_identity
    }

    /// Return the frame/state generation.
    pub const fn state_generation(self) -> u64 {
        self.state_generation
    }

    /// Return the relationship-index target, when supplied.
    pub const fn relationship_target(self) -> Option<RelationshipNode> {
        self.relationship_target
    }

    /// Return the relationship index generation.
    pub const fn relationship_generation(self) -> u64 {
        self.relationship_generation
    }

    /// Return the viewport/layout generation.
    pub const fn viewport_generation(self) -> u64 {
        self.viewport_generation
    }

    /// Return the measured-container generation.
    pub const fn container_generation(self) -> u64 {
        self.container_generation
    }

    /// Return capability, route, and motion generations.
    pub const fn environment_generations(self) -> StyleEnvironmentGenerations {
        self.environment
    }

    /// Return current capability, route, and motion evidence, when supplied.
    pub const fn environment_evidence(self) -> Option<StyleEnvironment> {
        self.environment_evidence
    }

    /// Return committed pointer/mouse capability evidence, when supplied.
    pub const fn local_mouse(self) -> Option<bool> {
        self.local_mouse
    }

    /// Return the current logical viewport, when supplied.
    pub const fn viewport(self) -> Option<LayoutViewport> {
        match self.viewport {
            Some((columns, rows)) => Some(LayoutViewport { columns, rows }),
            None => None,
        }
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
        } else if let Some(suffix) = prefix.strip_prefix("peer-") {
            (StyleRelationshipKind::Peer, suffix)
        } else {
            return None;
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
        self.relationship_state[relationship_state_index(kind, state)]
    }

    fn variant_state(self, prefix: &str) -> Option<bool> {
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
    /// A context-dependent variant belongs to another runtime boundary.
    UnsupportedVariant,
}

/// Error returned by bounded style-cache operations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleCacheError {
    /// A cache budget is zero.
    InvalidBudget { entries: usize, weight: usize },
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
    /// A context-dependent variant cannot be activated by the generic class
    /// compiler without its owning runtime evidence.
    UnsupportedVariant { span: ByteSpan, prefix: String },
}

impl StyleCacheError {
    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleCacheErrorKind {
        match self {
            Self::InvalidBudget { .. } => StyleCacheErrorKind::InvalidBudget,
            Self::Tokenizer(_) => StyleCacheErrorKind::Tokenizer,
            Self::Compiler(_) => StyleCacheErrorKind::Compiler,
            Self::Style(_) => StyleCacheErrorKind::Style,
            Self::Parameter(_) => StyleCacheErrorKind::Parameter,
            Self::Program(_) => StyleCacheErrorKind::Program,
            Self::UnsupportedVariant { .. } => StyleCacheErrorKind::UnsupportedVariant,
        }
    }
}

impl fmt::Display for StyleCacheError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidBudget { entries, weight } => {
                write!(
                    formatter,
                    "style cache budget must be non-zero (entries={entries}, weight={weight})"
                )
            }
            Self::Tokenizer(error) => error.fmt(formatter),
            Self::Compiler(error) => error.fmt(formatter),
            Self::Style(message) => formatter.write_str(message),
            Self::Parameter(error) => error.fmt(formatter),
            Self::Program(error) => error.fmt(formatter),
            Self::UnsupportedVariant { prefix, .. } => {
                write!(formatter, "style variant {prefix:?} belongs to another runtime boundary")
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

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct StateContextKey {
    identity: Option<StyleCacheNodeIdentity>,
    generation: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct RelationshipContextKey {
    target: Option<RelationshipNode>,
    generation: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct CapabilityGenerations {
    profile: u64,
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct MotionGenerations {
    profile: u64,
    motion: u64,
}

#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct ContextKey {
    state: Option<StateContextKey>,
    relationship: Option<RelationshipContextKey>,
    viewport_generation: Option<u64>,
    container_generation: Option<u64>,
    capability_generations: Option<CapabilityGenerations>,
    route_generation: Option<u64>,
    motion_generations: Option<MotionGenerations>,
    environment: Option<StyleEnvironment>,
    viewport: Option<u64>,
    runtime_state: Option<(u32, u32)>,
}

impl ContextKey {
    fn from_classes(
        classes: &crate::ParsedUtilityList,
        catalog: &StyleCatalog,
        context: StyleCacheContext,
    ) -> Self {
        let mut dependencies = DependencyKinds::default();
        for token in classes.iter() {
            for prefix in token.prefixes() {
                let name = prefix.unescaped();
                dependency_for_prefix(catalog, &name, &mut dependencies);
            }
        }
        let environment = context.environment;
        Self {
            state: dependencies.state.then_some(StateContextKey {
                identity: context.state_identity,
                generation: context.state_generation,
            }),
            relationship: dependencies.relationship.then_some(RelationshipContextKey {
                target: context.relationship_target,
                generation: context.relationship_generation,
            }),
            viewport_generation: dependencies.viewport.then_some(context.viewport_generation),
            container_generation: dependencies.container.then_some(context.container_generation),
            capability_generations: dependencies
                .profile
                .then_some(CapabilityGenerations { profile: environment.profile() }),
            route_generation: dependencies.route.then_some(environment.route()),
            motion_generations: dependencies.motion.then_some(MotionGenerations {
                profile: environment.profile(),
                motion: environment.motion(),
            }),
            environment: (dependencies.profile || dependencies.route || dependencies.motion)
                .then_some(context.environment_evidence)
                .flatten(),
            viewport: dependencies.viewport.then_some(viewport_key(context)),
            runtime_state: (dependencies.state || dependencies.relationship)
                .then_some(runtime_state_key(context)),
        }
    }

    fn affected_by(self, context: StyleCacheContext) -> bool {
        let environment = context.environment;
        self.state.is_some_and(|key| {
            key.generation != context.state_generation && key.identity == context.state_identity
        }) || self.relationship.is_some_and(|key| {
            key.generation != context.relationship_generation
                && key.target == context.relationship_target
        }) || self
            .viewport_generation
            .is_some_and(|generation| generation != context.viewport_generation)
            || self
                .container_generation
                .is_some_and(|generation| generation != context.container_generation)
            || self
                .capability_generations
                .is_some_and(|generations| generations.profile != environment.profile())
            || self.route_generation.is_some_and(|generation| generation != environment.route())
            || self.motion_generations.is_some_and(|generations| {
                generations.profile != environment.profile()
                    || generations.motion != environment.motion()
            })
            || self
                .environment
                .is_some_and(|evidence| Some(evidence) != context.environment_evidence)
            || self.viewport.is_some_and(|viewport| viewport != viewport_key(context))
            || self.runtime_state.is_some_and(|state| state != runtime_state_key(context))
    }

    fn has_identity(self, identity: StyleCacheNodeIdentity) -> bool {
        self.state.is_some_and(|key| key.identity == Some(identity))
            || self.relationship.is_some_and(|key| {
                key.target.is_some_and(|target| {
                    target.id().get() == identity.id
                        && target.generation().get() == identity.generation
                })
            })
    }
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "Each runtime context has an independent invalidation dimension."
)]
#[derive(Clone, Copy, Debug, Default)]
struct DependencyKinds {
    state: bool,
    relationship: bool,
    viewport: bool,
    container: bool,
    profile: bool,
    route: bool,
    motion: bool,
}

fn dependency_for_prefix(catalog: &StyleCatalog, prefix: &str, dependencies: &mut DependencyKinds) {
    let relationship = prefix.starts_with("group-") || prefix.starts_with("peer-");
    if relationship {
        dependencies.relationship = true;
    }
    let Some(contract) =
        catalog.variant_contracts().iter().copied().find(|contract| {
            contract.prefix() == prefix || pattern_matches(contract.prefix(), prefix)
        })
    else {
        if prefix.starts_with('@') {
            if prefix == "@container" || prefix.starts_with("@container-") {
                dependencies.container = true;
            } else {
                dependencies.viewport = true;
            }
        }
        return;
    };
    match contract.dependency() {
        StyleCatalogDependency::State => {
            if !relationship {
                dependencies.state = true;
            }
        }
        StyleCatalogDependency::Viewport => dependencies.viewport = true,
        StyleCatalogDependency::Container => dependencies.container = true,
        StyleCatalogDependency::Capability => dependencies.profile = true,
        StyleCatalogDependency::Route => dependencies.route = true,
        StyleCatalogDependency::ReducedMotion => dependencies.motion = true,
        StyleCatalogDependency::None => {}
    }
    if !matches!(
        contract.required_capability(),
        crate::StyleCapabilityRequirement::None | crate::StyleCapabilityRequirement::RemoteSession
    ) {
        dependencies.profile = true;
    }
}

fn variant_contract(catalog: &StyleCatalog, prefix: &str) -> Option<crate::StyleVariantContract> {
    catalog
        .variant_contracts()
        .iter()
        .copied()
        .find(|contract| contract.prefix() == prefix || pattern_matches(contract.prefix(), prefix))
}

fn activate_token(
    catalog: &StyleCatalog,
    token: &crate::UtilityToken,
    context: StyleCacheContext,
) -> Result<bool, StyleCacheError> {
    let mut active = true;
    for prefix in token.prefixes() {
        let name = prefix.unescaped();
        let Some(contract) = variant_contract(catalog, &name) else {
            // The canonical typed compiler owns unknown-variant diagnostics.
            continue;
        };
        if !contract.is_supported() {
            // Preserve the compiler's stable unsupported-variant diagnostic.
            continue;
        }
        let predicate_active = match contract.dependency() {
            StyleCatalogDependency::Capability
            | StyleCatalogDependency::Route
            | StyleCatalogDependency::ReducedMotion => context
                .environment_evidence
                .is_some_and(|environment| environment.evaluate(&name).is_active()),
            StyleCatalogDependency::State => variant_active(&name, context),
            StyleCatalogDependency::Viewport => responsive_variant_active(&name, context),
            StyleCatalogDependency::Container => false,
            StyleCatalogDependency::None => true,
        };
        active &= predicate_active;
    }
    Ok(active)
}

fn variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    let Some(value) = context.variant_state(prefix) else { return false };
    value
        && (!matches!(prefix, "hover" | "group-hover" | "peer-hover")
            || context.local_mouse == Some(true))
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

fn runtime_state_key(context: StyleCacheContext) -> (u32, u32) {
    let mut known = 0;
    let mut active = 0;
    for (index, state) in context.local_state.iter().enumerate() {
        if let Some(value) = state {
            known |= 1_u32 << index;
            if *value {
                active |= 1_u32 << index;
            }
        }
    }
    if let Some(value) = context.local_mouse {
        known |= 1_u32 << 9;
        if value {
            active |= 1_u32 << 9;
        }
    }
    for (index, state) in context.relationship_state.iter().enumerate() {
        if let Some(value) = state {
            let bit = index + 10;
            known |= 1_u32 << bit;
            if *value {
                active |= 1_u32 << bit;
            }
        }
    }
    (known, active)
}

fn viewport_key(context: StyleCacheContext) -> u64 {
    context.viewport.map_or(0, |(columns, rows)| (u64::from(columns) << 32) | u64::from(rows))
}

fn responsive_variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    let Some(viewport) = context.viewport() else { return false };
    let Some(range) = responsive_range(prefix) else { return false };
    let variant = crate::ResponsiveVariant::viewport(1, prefix, range);
    let Ok(program) = crate::ResponsiveVariantProgram::compile(&[variant]) else { return false };
    program
        .evaluate(crate::ResponsiveVariantContext::new(viewport, context.viewport_generation))
        .is_active(1)
}

fn responsive_range(prefix: &str) -> Option<crate::ResponsiveRange> {
    let breakpoints = [("sm", 640), ("md", 768), ("lg", 1024), ("xl", 1280), ("2xl", 1536)];
    if let Some((_, width)) = breakpoints.iter().find(|(name, _)| *name == prefix) {
        return Some(crate::ResponsiveRange::width(Some(*width), None));
    }
    if let Some(name) = prefix.strip_prefix("max-") {
        let width = breakpoints
            .iter()
            .find(|(candidate, _)| *candidate == name)
            .map(|(_, width)| *width)
            .or_else(|| name.parse::<u32>().ok())?;
        let maximum = width.checked_sub(1)?;
        return Some(crate::ResponsiveRange::width(None, Some(maximum)));
    }
    if let Some(name) = prefix.strip_prefix("min-") {
        let width = breakpoints
            .iter()
            .find(|(candidate, _)| *candidate == name)
            .map(|(_, width)| *width)
            .or_else(|| name.parse::<u32>().ok())?;
        return Some(crate::ResponsiveRange::width(Some(width), None));
    }
    None
}

fn pattern_matches(pattern: &str, value: &str) -> bool {
    let Some(open) = pattern.find('<') else { return false };
    let Some(close_offset) = pattern[open..].find('>') else { return false };
    let close = open + close_offset;
    value.starts_with(&pattern[..open]) && value.ends_with(&pattern[close + 1..])
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CacheEntry {
    program: StyleProgram,
    style_ir: Option<StyleIR>,
    weight: usize,
    stamp: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CompilationEntry {
    compilation: StyleValueCompilation,
    weight: usize,
    stamp: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct InternedEntry {
    weight: usize,
    stamp: u64,
}

/// Bounded parsed-list, typed-compilation, and computed-style cache.
#[derive(Clone, Debug)]
pub struct StyleCache<'catalog> {
    catalog: &'catalog StyleCatalog,
    interner: StyleUtilityInterner,
    max_entries: usize,
    max_weight: usize,
    interned: BTreeMap<UtilityInternId, InternedEntry>,
    interned_lru: BTreeSet<(u64, UtilityInternId)>,
    compilations: BTreeMap<UtilityInternId, CompilationEntry>,
    compilation_lru: BTreeSet<(u64, UtilityInternId)>,
    entries: BTreeMap<(UtilityInternId, ContextKey), CacheEntry>,
    lru: BTreeSet<(u64, UtilityInternId, ContextKey)>,
    next_stamp: u64,
    resident_weight: usize,
    lexical_parses: usize,
    stats: StyleCacheStats,
}

impl<'catalog> StyleCache<'catalog> {
    /// Construct an empty style cache with canonical budgets.
    #[must_use]
    pub fn new(catalog: &'catalog StyleCatalog) -> Self {
        Self::with_unchecked(catalog, DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT)
    }

    /// Construct a style cache with explicit entry and weighted-byte limits.
    ///
    /// # Errors
    ///
    /// Returns an error when either budget is zero.
    pub fn with_limits(
        catalog: &'catalog StyleCatalog,
        max_entries: usize,
        max_weight: usize,
    ) -> Result<Self, StyleCacheError> {
        if max_entries == 0 || max_weight == 0 {
            return Err(StyleCacheError::InvalidBudget {
                entries: max_entries,
                weight: max_weight,
            });
        }
        Ok(Self::with_unchecked(catalog, max_entries, max_weight))
    }

    fn with_unchecked(
        catalog: &'catalog StyleCatalog,
        max_entries: usize,
        max_weight: usize,
    ) -> Self {
        Self {
            catalog,
            interner: StyleUtilityInterner::new(),
            max_entries,
            max_weight,
            interned: BTreeMap::new(),
            interned_lru: BTreeSet::new(),
            compilations: BTreeMap::new(),
            compilation_lru: BTreeSet::new(),
            entries: BTreeMap::new(),
            lru: BTreeSet::new(),
            next_stamp: 0,
            resident_weight: 0,
            lexical_parses: 0,
            stats: StyleCacheStats::default(),
        }
    }

    fn reset_residency(&mut self) {
        self.interned.clear();
        self.interned_lru.clear();
        self.compilations.clear();
        self.compilation_lru.clear();
        self.entries.clear();
        self.lru.clear();
        self.resident_weight = 0;
        self.interner = StyleUtilityInterner::new();
    }

    fn intern_source(
        &mut self,
        source: &str,
    ) -> Result<(InternedUtilityList, bool), StyleCacheError> {
        let estimated_weight = source.len().saturating_add(32);
        if estimated_weight > self.max_weight {
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }

        let previous_parse_count = self.interner.parse_count();
        let mut recovered_from_full_interner = false;
        let interned = match self.interner.intern(source) {
            Ok(interned) => interned,
            Err(error) if error.kind() == crate::UtilityParseErrorKind::InternerFull => {
                self.reset_residency();
                recovered_from_full_interner = true;
                self.interner.intern(source)?
            }
            Err(error) => return Err(error.into()),
        };
        let current_parse_count = self.interner.parse_count();
        if recovered_from_full_interner || current_parse_count > previous_parse_count {
            self.lexical_parses =
                self.lexical_parses.saturating_add(if recovered_from_full_interner {
                    current_parse_count
                } else {
                    current_parse_count.saturating_sub(previous_parse_count)
                });
        }

        let id = interned.id();
        if let Some(entry) = self.interned.get(&id) {
            self.touch_interned(id, entry.stamp);
            return Ok((interned, true));
        }
        let weight = utility_list_weight(&interned);
        if weight > self.max_weight {
            self.reset_residency();
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }
        if !self.ensure_room(weight) {
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }
        let stamp = self.allocate_stamp();
        self.interned_lru.insert((stamp, id));
        self.interned.insert(id, InternedEntry { weight, stamp });
        self.resident_weight = self.resident_weight.saturating_add(weight);
        Ok((interned, true))
    }

    fn ensure_room(&mut self, weight: usize) -> bool {
        while self.resident_weight.saturating_add(weight) > self.max_weight {
            if let Some((stamp, intern_id, context)) = self.lru.pop_first() {
                if let Some(entry) = self.entries.remove(&(intern_id, context)) {
                    self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                    self.stats.evictions = self.stats.evictions.saturating_add(1);
                    debug_assert_eq!(entry.stamp, stamp);
                    continue;
                }
            }
            if let Some((stamp, intern_id)) = self.compilation_lru.pop_first() {
                if let Some(entry) = self.compilations.remove(&intern_id) {
                    self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                    self.stats.evictions = self.stats.evictions.saturating_add(1);
                    debug_assert_eq!(entry.stamp, stamp);
                    continue;
                }
            }
            if !self.interned.is_empty() {
                // The interner only exposes generation-scoped clearing. A
                // full reset keeps old handles from ever aliasing new lists.
                // ponytail: clear the generation instead of adding tombstones; use per-entry
                // tombstones if cache pressure needs finer-grained retention.
                self.reset_residency();
                return false;
            }
            return self.resident_weight.saturating_add(weight) <= self.max_weight;
        }
        true
    }

    fn touch_interned(&mut self, id: UtilityInternId, old_stamp: u64) {
        self.interned_lru.remove(&(old_stamp, id));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.interned.get_mut(&id) {
            entry.stamp = stamp;
        }
        self.interned_lru.insert((stamp, id));
    }

    /// Return the style catalog owned by this cache.
    pub const fn catalog(&self) -> &'catalog StyleCatalog {
        self.catalog
    }

    /// Return the computed-program entry bound.
    pub const fn max_entries(&self) -> usize {
        self.max_entries
    }

    /// Return the weighted computed-program bound.
    pub const fn max_weight(&self) -> usize {
        self.max_weight
    }

    /// Return the underlying utility interner for parse-count inspection.
    pub const fn interner(&self) -> &StyleUtilityInterner {
        &self.interner
    }

    /// Return cumulative counters and current bounded residency.
    pub fn stats(&self) -> StyleCacheStats {
        let mut stats = self.stats;
        stats.entries = self.entries.len();
        stats.weight = self.resident_weight;
        stats.resident_entries = self.interned.len() + self.compilations.len() + self.entries.len();
        stats.interned_entries = self.interned.len();
        stats.compilation_entries = self.compilations.len();
        stats.style_ir_entries =
            self.entries.values().filter(|entry| entry.style_ir.is_some()).count();
        stats.parses = self.lexical_parses;
        stats
    }

    /// Intern one class-list source without compiling values.
    ///
    /// # Errors
    ///
    /// Returns an error when the source is outside the bounded utility grammar
    /// or the interner has reached its entry limit.
    pub fn intern(&mut self, source: &str) -> Result<InternedUtilityList, StyleCacheError> {
        Ok(self.intern_source(source)?.0)
    }

    /// Return or compile one typed class-list compilation.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compilation(&mut self, source: &str) -> Result<StyleValueCompilation, StyleCacheError> {
        let (interned, cacheable) = self.intern_source(source)?;
        Ok(self.compilation_for(&interned, cacheable)?.0)
    }

    /// Return or compile one theme-resolved style program.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn program(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        let (interned, mut cacheable) = self.intern_source(source)?;
        let key = self.key(&interned, context);
        if cacheable {
            if let Some(program) = self.get_program(key, theme) {
                return Ok(program);
            }
        }
        self.stats.misses = self.stats.misses.saturating_add(1);
        let (compilation, compilation_cacheable) =
            self.compilation_for_context(&interned, context, cacheable)?;
        cacheable = cacheable && compilation_cacheable;
        let program = StyleProgram::compile(self.catalog, theme, &compilation)?;
        if cacheable {
            self.insert(key, program.clone(), None);
        }
        Ok(program)
    }

    /// Return or compile one theme-resolved style program from an interned list.
    ///
    /// # Errors
    ///
    /// Returns an error when typed value admission fails.
    pub fn program_from_interned(
        &mut self,
        interned: &InternedUtilityList,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        let key = self.key(interned, context);
        if self.interned.contains_key(&interned.id()) {
            if let Some(program) = self.get_program(key, theme) {
                return Ok(program);
            }
        }
        self.stats.misses = self.stats.misses.saturating_add(1);
        let cacheable = self.interned.contains_key(&interned.id());
        let (compilation, compilation_cacheable) =
            self.compilation_for_context(interned, context, cacheable)?;
        let cacheable = cacheable && compilation_cacheable;
        let program = StyleProgram::compile(self.catalog, theme, &compilation)?;
        if cacheable {
            self.insert(key, program.clone(), None);
        }
        Ok(program)
    }

    /// Update a resident program's parameters without parsing or compiling
    /// its owner again.
    ///
    /// The caller supplies the program identity returned by [`StyleProgram::id`].
    /// This keeps a stale or unrelated slot handle from updating another
    /// resident program.
    ///
    /// # Errors
    ///
    /// Returns an error when the program is not resident or a batch violates
    /// one of its parameter declarations.
    pub fn update_program_parameters(
        &mut self,
        program: StyleProgramId,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleCacheError> {
        let Some(key) = self
            .entries
            .iter()
            .find(|(_, entry)| entry.program.id() == program)
            .map(|(key, _)| *key)
        else {
            return Err(StyleParameterError::unknown_program(program).into());
        };
        let (invalidation, old_weight, new_weight) = {
            let Some(entry) = self.entries.get_mut(&key) else {
                return Err(StyleParameterError::unknown_program(program).into());
            };
            let mut candidate = entry.program.clone();
            let invalidation = candidate.update_parameters(batch)?;
            let retained_style_ir =
                if invalidation.is_empty() { entry.style_ir.as_ref() } else { None };
            let new_weight = style_weight(&candidate, retained_style_ir);
            if new_weight > self.max_weight {
                return Err(StyleParameterError::limit(
                    "updated style program exceeds its cache budget",
                )
                .into());
            }
            let old_weight = entry.weight;
            let projected_weight =
                self.resident_weight.saturating_sub(old_weight).saturating_add(new_weight);
            if projected_weight > self.max_weight {
                return Err(StyleParameterError::limit(
                    "updated style program exceeds the cache budget",
                )
                .into());
            }
            entry.program = candidate;
            if !invalidation.is_empty() {
                entry.style_ir = None;
            }
            entry.weight = new_weight;
            (invalidation, old_weight, new_weight)
        };
        self.resident_weight =
            self.resident_weight.saturating_sub(old_weight).saturating_add(new_weight);
        self.touch(key);
        Ok(invalidation)
    }

    /// Alias for [`Self::program`].
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compile(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.program(source, theme, context)
    }

    /// Return or compute the crate-private `StyleIR` view for one source.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "StyleIR remains crate-private until the native style boundary consumes it."
        )
    )]
    pub(crate) fn style_ir(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleIR, StyleCacheError> {
        let (interned, mut cacheable) = self.intern_source(source)?;
        let key = self.key(&interned, context);
        if cacheable {
            if let Some(entry) = self.entries.get(&key) {
                if entry.program.is_stale(theme) {
                    self.remove(key);
                } else if let Some(style_ir) = entry.style_ir.clone() {
                    self.stats.hits = self.stats.hits.saturating_add(1);
                    self.touch(key);
                    return Ok(style_ir);
                }
            }
        }
        let program = self.program_from_interned(&interned, theme, context)?;
        if cacheable && !self.interned.contains_key(&interned.id()) {
            cacheable = false;
        }
        let style_ir = StyleIR::try_from_theme(self.catalog, program.computed())
            .map_err(|error| StyleCacheError::Style(error.to_string()))?;
        if cacheable {
            self.insert(key, program, Some(style_ir.clone()));
        }
        Ok(style_ir)
    }

    /// Remove all retained values and reset parser residency.
    pub fn clear(&mut self) {
        self.reset_residency();
        self.lexical_parses = 0;
    }

    /// Remove only programs stale for changed theme dependencies.
    pub fn invalidate_theme(&mut self, theme: &StyleTheme) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.program.is_stale(theme))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    /// Remove entries whose recorded context dependency changed.
    pub fn invalidate_context(&mut self, context: StyleCacheContext) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|((_, key), _)| key.affected_by(context))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    /// Remove entries for one exact local/relationship node identity.
    pub fn invalidate_identity(&mut self, identity: StyleCacheNodeIdentity) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|((_, key), _)| key.has_identity(identity))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    fn key(
        &self,
        interned: &InternedUtilityList,
        context: StyleCacheContext,
    ) -> (UtilityInternId, ContextKey) {
        (interned.id(), ContextKey::from_classes(interned.parsed(), self.catalog, context))
    }

    fn compilation_for_context(
        &mut self,
        interned: &InternedUtilityList,
        context: StyleCacheContext,
        cacheable: bool,
    ) -> Result<(StyleValueCompilation, bool), StyleCacheError> {
        if interned.parsed().iter().all(crate::UtilityToken::has_no_variants) {
            return self.compilation_for(interned, cacheable);
        }

        let active = interned
            .parsed()
            .iter()
            .map(|token| activate_token(self.catalog, token, context))
            .collect::<Result<Vec<_>, _>>()?;
        if active.iter().all(|active| *active) {
            return self.compilation_for(interned, cacheable);
        }

        let compilation = StyleValueCompiler::new(self.catalog)
            .compile_list_with_activation(interned.parsed(), &active)?;
        Ok((compilation, cacheable))
    }

    fn compilation_for(
        &mut self,
        interned: &InternedUtilityList,
        cacheable: bool,
    ) -> Result<(StyleValueCompilation, bool), StyleCacheError> {
        let id = interned.id();
        if cacheable {
            if let Some(entry) = self.compilations.get(&id) {
                let compilation = entry.compilation.clone();
                self.touch_compilation(id);
                self.touch_interned_if_resident(id);
                return Ok((compilation, true));
            }
        }
        let compilation =
            match StyleValueCompiler::new(self.catalog).compile_list(interned.parsed()) {
                Ok(compilation) => compilation,
                Err(error) => {
                    if cacheable {
                        self.reset_residency();
                    }
                    return Err(error.into());
                }
            };
        if !cacheable {
            return Ok((compilation, false));
        }
        let inserted = self.insert_compilation(id, compilation.clone());
        Ok((compilation, inserted && self.interned.contains_key(&id)))
    }

    fn touch_interned_if_resident(&mut self, id: UtilityInternId) {
        let Some(stamp) = self.interned.get(&id).map(|entry| entry.stamp) else { return };
        self.touch_interned(id, stamp);
    }

    fn insert_compilation(
        &mut self,
        id: UtilityInternId,
        compilation: StyleValueCompilation,
    ) -> bool {
        let weight = compilation_weight(&compilation);
        if weight > self.max_weight || !self.ensure_room(weight) {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        self.remove_compilation(id);
        while self.compilations.len() >= self.max_entries {
            let Some((stamp, oldest)) = self.compilation_lru.pop_first() else { break };
            if let Some(entry) = self.compilations.remove(&oldest) {
                self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
                debug_assert_eq!(entry.stamp, stamp);
            }
        }
        let stamp = self.allocate_stamp();
        self.compilation_lru.insert((stamp, id));
        self.resident_weight = self.resident_weight.saturating_add(weight);
        self.compilations.insert(id, CompilationEntry { compilation, weight, stamp });
        true
    }

    fn get_program(
        &mut self,
        key: (UtilityInternId, ContextKey),
        theme: &StyleTheme,
    ) -> Option<StyleProgram> {
        let stale = self.entries.get(&key).is_some_and(|entry| entry.program.is_stale(theme));
        if stale {
            self.remove(key);
            return None;
        }
        let program = self.entries.get(&key).map(|entry| entry.program.clone());
        if program.is_some() {
            self.stats.hits = self.stats.hits.saturating_add(1);
            self.touch(key);
        }
        program
    }

    fn touch_compilation(&mut self, id: UtilityInternId) {
        let Some(old_stamp) = self.compilations.get(&id).map(|entry| entry.stamp) else { return };
        self.compilation_lru.remove(&(old_stamp, id));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.compilations.get_mut(&id) {
            entry.stamp = stamp;
        }
        self.compilation_lru.insert((stamp, id));
    }

    fn remove_compilation(&mut self, id: UtilityInternId) {
        if let Some(entry) = self.compilations.remove(&id) {
            self.compilation_lru.remove(&(entry.stamp, id));
            self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
        }
    }

    fn insert(
        &mut self,
        key: (UtilityInternId, ContextKey),
        program: StyleProgram,
        style_ir: Option<StyleIR>,
    ) -> bool {
        let weight = style_weight(&program, style_ir.as_ref());
        if weight > self.max_weight {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        self.remove(key);
        if !self.ensure_room(weight) {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        while self.entries.len() >= self.max_entries {
            let Some((stamp, intern_id, context)) = self.lru.pop_first() else { break };
            if let Some(entry) = self.entries.remove(&(intern_id, context)) {
                self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
                debug_assert_eq!(entry.stamp, stamp);
            }
        }
        let stamp = self.allocate_stamp();
        self.lru.insert((stamp, key.0, key.1));
        self.resident_weight = self.resident_weight.saturating_add(weight);
        self.entries.insert(key, CacheEntry { program, style_ir, weight, stamp });
        true
    }

    fn touch(&mut self, key: (UtilityInternId, ContextKey)) {
        let Some(old_stamp) = self.entries.get(&key).map(|entry| entry.stamp) else { return };
        self.lru.remove(&(old_stamp, key.0, key.1));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.entries.get_mut(&key) {
            entry.stamp = stamp;
        }
        self.lru.insert((stamp, key.0, key.1));
    }

    fn remove(&mut self, key: (UtilityInternId, ContextKey)) {
        if let Some(entry) = self.entries.remove(&key) {
            self.lru.remove(&(entry.stamp, key.0, key.1));
            self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
        }
    }

    fn allocate_stamp(&mut self) -> u64 {
        let stamp = self.next_stamp;
        self.next_stamp = self.next_stamp.wrapping_add(1);
        stamp
    }
}

fn style_weight(program: &StyleProgram, style_ir: Option<&StyleIR>) -> usize {
    let declaration_weight = program
        .declarations()
        .iter()
        .map(|declaration| declaration.source_span().len().saturating_add(32))
        .fold(0usize, usize::saturating_add);
    let compilation_weight = program
        .slots()
        .iter()
        .map(|slot| {
            slot.expression().name().len().saturating_add(
                slot.expression().arguments().iter().map(String::len).sum::<usize>(),
            )
        })
        .fold(0usize, usize::saturating_add);
    let value_weight = program
        .values()
        .iter()
        .map(|(property, value)| {
            (property.get() as usize).saturating_add(style_value_weight(value))
        })
        .fold(0usize, usize::saturating_add);
    let dependency_weight = program
        .dependencies()
        .tokens()
        .iter()
        .map(|token| token.qualified_name().len())
        .fold(0usize, usize::saturating_add);
    let parameter_weight = program
        .parameters()
        .declarations()
        .iter()
        .map(|declaration| {
            declaration
                .name()
                .len()
                .saturating_add(style_value_type_weight(declaration.value_type()))
                .saturating_add(parameter_value_weight(declaration.default_value()))
                .saturating_add(32)
        })
        .fold(0usize, usize::saturating_add)
        .saturating_add(
            program
                .parameters()
                .values()
                .values()
                .map(parameter_value_weight)
                .fold(0usize, usize::saturating_add),
        );
    declaration_weight
        .saturating_add(compilation_weight)
        .saturating_add(value_weight)
        .saturating_add(dependency_weight)
        .saturating_add(parameter_weight)
        .saturating_add(style_ir.map_or(0, |style| style.canonical_bytes().len()))
        .max(1)
}

fn style_value_type_weight(value_type: &crate::StyleValueType) -> usize {
    match value_type {
        crate::StyleValueType::Enum { values } => {
            values.iter().map(String::len).fold(0usize, usize::saturating_add)
        }
        _ => std::mem::size_of_val(value_type),
    }
}

fn parameter_value_weight(value: &crate::StyleValue) -> usize {
    style_value_weight(value)
}

fn utility_list_weight(list: &InternedUtilityList) -> usize {
    list.source().len().saturating_add(list.tokens().len().saturating_mul(64)).saturating_add(32)
}

fn compilation_weight(compilation: &StyleValueCompilation) -> usize {
    let declarations = compilation
        .declarations()
        .iter()
        .map(|declaration| declaration.source_span().len().saturating_add(32))
        .fold(0usize, usize::saturating_add);
    let values = compilation
        .declarations()
        .iter()
        .map(|declaration| match declaration.value() {
            crate::CompiledStyleValue::Static(value) => style_value_weight(value),
            crate::CompiledStyleValue::Length(length) => std::mem::size_of_val(length),
            crate::CompiledStyleValue::Slot(slot) => slot.expression().name().len().saturating_add(
                slot.expression().arguments().iter().map(String::len).sum::<usize>(),
            ),
        })
        .fold(0usize, usize::saturating_add);
    declarations
        .saturating_add(values)
        .saturating_add(compilation.slots().len().saturating_mul(32))
        .max(1)
}

fn style_value_weight(value: &StyleValue) -> usize {
    match value {
        StyleValue::Boolean(_) => 1,
        StyleValue::Integer(_) => 8,
        StyleValue::FixedPoint { .. } => 9,
        StyleValue::Fraction { .. } | StyleValue::Length(_) => 16,
        StyleValue::Color(_) => 4,
        StyleValue::SemanticColor(color) => match color {
            crate::StyleSemanticColor::TerminalDefault => 1,
            crate::StyleSemanticColor::Token(token) => token.len(),
        },
        StyleValue::Text(value) | StyleValue::Enum(value) => value.len(),
        StyleValue::Bytes(value) => value.len(),
    }
}

/// Compatibility spelling for callers that refer to the style cache key
/// inputs as generations.
pub type StyleCacheGenerations = StyleCacheContext;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        PaintColor, STYLE_CORE_NAMESPACE, StyleCapabilityEvidence, StyleCapabilityTier,
        StyleColorDepth, StyleMotionEvidence, StyleMotionPreference, StyleRouteEvidence,
        StyleRouteKind, StyleTokenValue,
    };
    use sytui_protocol::{NodeGeneration, NodeId};

    fn catalog() -> &'static StyleCatalog {
        crate::canonical_style_catalog().expect("canonical catalog")
    }

    fn theme(color: PaintColor) -> StyleTheme {
        StyleTheme::new()
            .with_token(
                crate::StyleToken::named(
                    "brand",
                    StyleTokenValue::Literal(StyleValue::Color(color)),
                )
                .expect("token"),
            )
            .expect("theme")
    }

    fn relationship_target(id: u64, generation: u64) -> RelationshipNode {
        RelationshipNode::new(
            NodeId::new(id).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn environment(
        tier: StyleCapabilityTier,
        route: StyleRouteKind,
        motion: StyleMotionPreference,
        generation: u64,
    ) -> StyleEnvironment {
        StyleEnvironment::for_generation(
            generation,
            StyleCapabilityEvidence::new(tier, generation)
                .with_color_depth(StyleColorDepth::TrueColor),
            StyleRouteEvidence::new(route, generation),
            StyleMotionEvidence::new(motion, generation),
        )
    }

    #[test]
    fn stable_frames_reuse_parse_compilation_and_program() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let context = StyleCacheContext::new();
        let first = cache.program("text-[brand]", &theme, context).expect("first");
        let second = cache.program("text-[brand]", &theme, context).expect("second");
        assert_eq!(first, second);
        assert_eq!(cache.interner().parse_count(), 1);
        assert_eq!(cache.stats().hits, 1);
    }

    #[test]
    fn unrelated_theme_changes_keep_dependent_program_resident() {
        let mut cache = StyleCache::new(catalog());
        let first_theme = theme(PaintColor::rgb(1, 2, 3));
        let second_theme = first_theme
            .clone()
            .with_token(
                crate::StyleToken::named("other", StyleValue::Color(PaintColor::rgb(4, 5, 6)))
                    .expect("token"),
            )
            .expect("theme");
        let first =
            cache.program("text-red", &first_theme, StyleCacheContext::new()).expect("first");
        let second =
            cache.program("text-red", &second_theme, StyleCacheContext::new()).expect("second");
        assert_eq!(first, second);
        assert_eq!(cache.stats().entries, 1);
        assert_eq!(cache.invalidate_theme(&second_theme), 0);
    }

    #[test]
    fn changed_theme_token_invalidates_only_the_dependent_program() {
        let mut cache = StyleCache::new(catalog());
        let first_theme = theme(PaintColor::rgb(1, 2, 3));
        let second_theme = first_theme
            .clone()
            .with_token(
                crate::StyleToken::named("brand", StyleValue::Color(PaintColor::rgb(7, 8, 9)))
                    .expect("token"),
            )
            .expect("theme");
        let dependent = cache
            .program("text-[brand]", &first_theme, StyleCacheContext::new())
            .expect("dependent");
        let independent =
            cache.program("text-red", &first_theme, StyleCacheContext::new()).expect("independent");
        assert_ne!(dependent, independent);
        assert_eq!(cache.invalidate_theme(&second_theme), 1);
        assert_eq!(cache.stats().entries, 1);
    }

    #[test]
    fn static_context_generations_do_not_change_static_cache_keys() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let static_context = StyleCacheContext::new().with_viewport_generation(1);
        let static_again = StyleCacheContext::new().with_viewport_generation(2);
        cache.program("text-red", &theme, static_context).expect("static");
        cache.program("text-red", &theme, static_again).expect("static again");
        assert_eq!(cache.stats().hits, 1);

        let program = cache
            .program("sm:text-red", &theme, StyleCacheContext::new())
            .expect("responsive variants remain inactive without viewport evidence");
        assert!(program.is_empty());
    }

    #[test]
    fn relationship_identity_and_generation_are_exact() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let target = relationship_target(4, 1);
        let first = StyleCacheContext::new()
            .with_state(StyleCacheNodeIdentity::new(4, 1), 1)
            .with_relationship(target, 1);
        let program = cache
            .program("group-hover:text-red", &theme, first)
            .expect("relationship variants remain inactive without relationship evidence");
        assert!(program.is_empty());
        assert_eq!(cache.invalidate_context(first.with_relationship(target, 2)), 1);
    }

    #[test]
    fn environment_generations_invalidate_only_their_dependency_family() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let context = StyleCacheContext::new()
            .with_environment_generations(StyleEnvironmentGenerations::new(1, 1, 1));
        cache.program("media:text-red", &theme, context).expect("capability");
        cache.program("ssh:text-red", &theme, context).expect("route");
        cache.program("motion-reduce:text-red", &theme, context).expect("motion");
        let profile_changed =
            context.with_environment_generations(StyleEnvironmentGenerations::new(2, 1, 1));
        assert_eq!(cache.invalidate_context(profile_changed), 2);
        assert_eq!(cache.stats().entries, 1);
        let route_changed =
            profile_changed.with_environment_generations(StyleEnvironmentGenerations::new(2, 2, 1));
        assert_eq!(cache.invalidate_context(route_changed), 1);
        assert_eq!(cache.stats().entries, 0);
    }

    #[test]
    fn environment_variants_publish_only_with_matching_evidence() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let unknown = cache
            .program("motion-reduce:text-red", &theme, StyleCacheContext::new())
            .expect("unknown environment remains valid");
        assert!(unknown.is_empty(), "unknown motion evidence activated a variant");

        let reduced = environment(
            StyleCapabilityTier::Cell,
            StyleRouteKind::Local,
            StyleMotionPreference::Reduced,
            1,
        );
        let active = cache
            .program(
                "motion-reduce:text-red",
                &theme,
                StyleCacheContext::new().with_environment(reduced),
            )
            .expect("reduced motion evidence");
        assert_eq!(active.len(), 1);

        let inactive = cache
            .program(
                "media:text-red",
                &theme,
                StyleCacheContext::new().with_environment(environment(
                    StyleCapabilityTier::Cell,
                    StyleRouteKind::Local,
                    StyleMotionPreference::Standard,
                    1,
                )),
            )
            .expect("cell evidence");
        assert!(inactive.is_empty(), "cell evidence activated a media variant");

        let media = cache
            .program(
                "media:text-red",
                &theme,
                StyleCacheContext::new().with_environment(environment(
                    StyleCapabilityTier::Media,
                    StyleRouteKind::Local,
                    StyleMotionPreference::Standard,
                    2,
                )),
            )
            .expect("media evidence");
        assert_eq!(media.len(), 1);
    }

    #[test]
    fn generic_cache_keeps_responsive_variants_inactive_without_viewport() {
        let mut cache = StyleCache::new(catalog());
        let program = cache
            .program("sm:text-red", &theme(PaintColor::rgb(1, 2, 3)), StyleCacheContext::new())
            .expect("responsive variants remain inactive without viewport evidence");
        assert!(program.is_empty());
    }

    #[test]
    fn lru_eviction_is_bounded_and_deterministic() {
        let mut cache = StyleCache::with_limits(catalog(), 1, 64 * 1024).expect("limits");
        let theme = theme(PaintColor::rgb(1, 2, 3));
        cache.program("text-red", &theme, StyleCacheContext::new()).expect("red");
        cache.program("text-blue", &theme, StyleCacheContext::new()).expect("blue");
        assert_eq!(cache.stats().entries, 1);
        assert_eq!(cache.stats().evictions, 2);
        cache.program("text-blue", &theme, StyleCacheContext::new()).expect("blue hit");
        assert_eq!(cache.stats().hits, 1);
    }

    #[test]
    fn style_ir_is_cached_and_property_dependencies_remain_exact() {
        let mut cache = StyleCache::new(catalog());
        let theme = theme(PaintColor::rgb(1, 2, 3));
        let style =
            cache.style_ir("text-[brand]", &theme, StyleCacheContext::new()).expect("style");
        assert_eq!(style.paint().foreground(), PaintColor::rgb(1, 2, 3));
        let property = catalog().get_by_name(STYLE_CORE_NAMESPACE, "color").expect("color").id();
        let program =
            cache.program("text-[brand]", &theme, StyleCacheContext::new()).expect("program");
        assert!(program.property_dependencies(property).is_some());
        let identity = StyleCacheNodeIdentity::new(8, 1);
        assert_eq!(cache.invalidate_identity(identity), 0);
    }

    #[test]
    fn failed_compilation_drops_resident_source_and_recovers() {
        let mut cache = StyleCache::new(catalog());
        let valid = cache.intern("text-red").expect("valid source");
        assert!(cache.intern("unknown-utility").is_ok());
        let error = cache.compilation("unknown-utility").expect_err("unknown utility");
        assert_eq!(error.kind(), StyleCacheErrorKind::Compiler);
        assert_eq!(cache.stats().interned_entries, 0);
        assert_eq!(cache.stats().compilation_entries, 0);
        assert!(cache.interner().get(valid.id()).is_none());
        assert!(cache.interner().get_by_source("unknown-utility").is_none());
        cache.compilation("text-red").expect("recovered source");
        assert_eq!(cache.stats().interned_entries, 1);
        assert_eq!(cache.stats().compilation_entries, 1);
    }

    #[test]
    fn full_interner_recovers_without_reusing_stale_handles() {
        let mut cache = StyleCache::new(catalog());
        let first = cache.intern("w-[1c]").expect("first source");
        for value in 2..=crate::MAX_UTILITY_INTERNED_LISTS {
            let source = format!("w-[{value}c]");
            cache.intern(&source).expect("bounded source");
        }
        let recovered = cache
            .intern(&format!("w-[{}c]", crate::MAX_UTILITY_INTERNED_LISTS + 1))
            .expect("recovered source");
        assert_ne!(first, recovered);
        assert!(cache.interner().get(first.id()).is_none());
        assert_eq!(cache.stats().interned_entries, 1);
        assert_eq!(cache.stats().parses, crate::MAX_UTILITY_INTERNED_LISTS + 1);
    }

    #[test]
    fn resident_weight_covers_lists_compilations_programs_and_style_ir() {
        let limit = 64 * 1024;
        let mut cache = StyleCache::with_limits(catalog(), 2, limit).expect("limits");
        let theme = theme(PaintColor::rgb(1, 2, 3));
        cache.style_ir("text-red", &theme, StyleCacheContext::new()).expect("first style");
        cache.style_ir("text-blue", &theme, StyleCacheContext::new()).expect("second style");
        let stats = cache.stats();
        assert!(stats.weight <= limit);
        assert_eq!(stats.entries, 2);
        assert!(stats.resident_entries >= stats.entries);
        assert_eq!(stats.style_ir_entries, 2);
    }
}
