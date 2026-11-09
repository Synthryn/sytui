//! Local interaction and `data-*` predicate variants.
//!
//! This boundary evaluates only predicates whose answer belongs to the
//! committed interaction frame.  It compiles utility bodies through the
//! canonical typed compiler, then submits stateful declarations to the typed
//! cascade's state layer.  Unknown interaction evidence is inactive rather
//! than an implicit match.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{
    CompiledStyleValue, DirtyFlags, MAX_STYLE_CASCADE_DECLARATIONS, ParsedUtilityList,
    StyleCapabilityRequirement, StyleCascade, StyleCascadeError, StyleCascadeInput,
    StyleCascadeLayer, StyleCascadeTypedDeclaration, StyleCascadeTypedInput, StyleCatalog,
    StyleCatalogDependency, StyleContextGeneration, StylePropertyId, StyleValueCompileError,
    StyleValueCompiler, UtilityParseError,
};

/// Maximum data attributes retained by one local predicate context.
pub const MAX_STYLE_DATA_STATE_ENTRIES: usize = 32;
/// Maximum UTF-8 bytes in one data predicate key.
pub const MAX_STYLE_DATA_STATE_KEY_BYTES: usize = 64;
/// Maximum UTF-8 bytes in one data predicate value.
pub const MAX_STYLE_DATA_STATE_VALUE_BYTES: usize = 128;

/// Maximum group or peer markers retained by one local predicate context.
pub(crate) const MAX_STYLE_MARKER_ENTRIES: usize = 8;

/// Interaction state keys admitted by the local variant boundary.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLocalStateKey {
    /// Pointer hover state.
    Hover,
    /// Keyboard or pointer focus state.
    Focus,
    /// Focus reached through a keyboard-visible interaction path.
    FocusVisible,
    /// Whether a descendant currently owns focus.
    FocusWithin,
    /// Pointer/button activation state.
    Active,
    /// Disabled interaction state.
    Disabled,
    /// Selection state.
    Selected,
    /// Check state.
    Checked,
    /// Expansion state.
    Expanded,
}

impl StyleLocalStateKey {
    /// Every local interaction key in stable catalog order.
    pub const ALL: [Self; 9] = [
        Self::Hover,
        Self::Focus,
        Self::FocusVisible,
        Self::FocusWithin,
        Self::Active,
        Self::Disabled,
        Self::Selected,
        Self::Checked,
        Self::Expanded,
    ];

    /// Return the canonical variant spelling.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hover => "hover",
            Self::Focus => "focus",
            Self::FocusVisible => "focus-visible",
            Self::FocusWithin => "focus-within",
            Self::Active => "active",
            Self::Disabled => "disabled",
            Self::Selected => "selected",
            Self::Checked => "checked",
            Self::Expanded => "expanded",
        }
    }
}

/// A local predicate extracted from one variant prefix.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLocalVariantPredicate {
    /// A boolean interaction-state predicate.
    State(StyleLocalStateKey),
    /// An exact bounded `data-[key=value]` predicate.
    Data { key: String, value: String },
}

impl StyleLocalVariantPredicate {
    /// Return whether this predicate is a data-state predicate.
    pub const fn is_data(&self) -> bool {
        matches!(self, Self::Data { .. })
    }

    /// Return the interaction key, when this is a state predicate.
    pub const fn state(&self) -> Option<StyleLocalStateKey> {
        match self {
            Self::State(key) => Some(*key),
            Self::Data { .. } => None,
        }
    }

    /// Return the data key and value, when this is a data predicate.
    pub fn data(&self) -> Option<(&str, &str)> {
        match self {
            Self::Data { key, value } => Some((key, value)),
            Self::State(_) => None,
        }
    }
}

/// Boolean and data evidence available to local style predicates.
///
/// Fields use `Option<bool>` so a missing frame observation remains distinct
/// from an observed false value. Both are inactive for a predicate, but the
/// distinction lets callers publish only committed evidence.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleLocalVariantContext {
    /// Committed pointer hover evidence.
    pub hover: Option<bool>,
    /// Committed focus evidence.
    pub focus: Option<bool>,
    /// Committed keyboard-visible focus evidence.
    pub focus_visible: Option<bool>,
    /// Committed descendant-focus evidence.
    pub focus_within: Option<bool>,
    /// Committed activation evidence.
    pub active: Option<bool>,
    /// Committed disabled evidence.
    pub disabled: Option<bool>,
    /// Committed selection evidence.
    pub selected: Option<bool>,
    /// Committed checked evidence.
    pub checked: Option<bool>,
    /// Committed expanded evidence.
    pub expanded: Option<bool>,
    /// Whether pointer/mouse capability was observed for this frame.
    pub mouse: Option<bool>,
    data: BTreeMap<String, String>,
    aria: BTreeMap<String, String>,
    groups: BTreeSet<String>,
    peers: BTreeSet<String>,
    container: Option<String>,
}

impl StyleLocalVariantContext {
    /// Construct a context with all evidence unknown.
    pub const fn new() -> Self {
        Self {
            hover: None,
            focus: None,
            focus_visible: None,
            focus_within: None,
            active: None,
            disabled: None,
            selected: None,
            checked: None,
            expanded: None,
            mouse: None,
            data: BTreeMap::new(),
            aria: BTreeMap::new(),
            groups: BTreeSet::new(),
            peers: BTreeSet::new(),
            container: None,
        }
    }

    /// Set one state key, including `None` to withdraw its evidence.
    pub fn set_state(&mut self, key: StyleLocalStateKey, value: Option<bool>) {
        *self.state_mut(key) = value;
    }

    /// Set one state key to an observed value.
    #[must_use]
    pub fn with_state(mut self, key: StyleLocalStateKey, value: bool) -> Self {
        self.set_state(key, Some(value));
        self
    }

    /// Set hover evidence.
    #[must_use]
    pub fn with_hover(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Hover, value)
    }

    /// Set focus evidence.
    #[must_use]
    pub fn with_focus(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Focus, value)
    }

    /// Set keyboard-visible focus evidence.
    #[must_use]
    pub fn with_focus_visible(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::FocusVisible, value)
    }

    /// Set descendant-focus evidence.
    #[must_use]
    pub fn with_focus_within(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::FocusWithin, value)
    }

    /// Set activation evidence.
    #[must_use]
    pub fn with_active(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Active, value)
    }

    /// Set disabled evidence.
    #[must_use]
    pub fn with_disabled(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Disabled, value)
    }

    /// Set selection evidence.
    #[must_use]
    pub fn with_selected(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Selected, value)
    }

    /// Set checked evidence.
    #[must_use]
    pub fn with_checked(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Checked, value)
    }

    /// Set expanded evidence.
    #[must_use]
    pub fn with_expanded(self, value: bool) -> Self {
        self.with_state(StyleLocalStateKey::Expanded, value)
    }

    /// Set pointer/mouse capability evidence.
    #[must_use]
    pub fn with_mouse(mut self, value: bool) -> Self {
        self.mouse = Some(value);
        self
    }

    /// Return state evidence for one key.
    pub const fn state(&self, key: StyleLocalStateKey) -> Option<bool> {
        match key {
            StyleLocalStateKey::Hover => self.hover,
            StyleLocalStateKey::Focus => self.focus,
            StyleLocalStateKey::FocusVisible => self.focus_visible,
            StyleLocalStateKey::FocusWithin => self.focus_within,
            StyleLocalStateKey::Active => self.active,
            StyleLocalStateKey::Disabled => self.disabled,
            StyleLocalStateKey::Selected => self.selected,
            StyleLocalStateKey::Checked => self.checked,
            StyleLocalStateKey::Expanded => self.expanded,
        }
    }

    /// Add or replace one bounded data-state value.
    ///
    /// # Errors
    ///
    /// Returns an error when the key/value or context entry count exceeds its
    /// bound. Existing keys may be replaced without consuming another entry.
    pub fn set_data_state(
        &mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<(), StyleLocalVariantError> {
        let key = key.into();
        let value = value.into();
        validate_data_component(&key, MAX_STYLE_DATA_STATE_KEY_BYTES, "data-state key")?;
        validate_data_component(&value, MAX_STYLE_DATA_STATE_VALUE_BYTES, "data-state value")?;
        if self.data.len() >= MAX_STYLE_DATA_STATE_ENTRIES && !self.data.contains_key(&key) {
            return Err(StyleLocalVariantError::limit("data-state entry limit exceeded"));
        }
        self.data.insert(key, value);
        Ok(())
    }

    /// Add a data-state value while building a context.
    ///
    /// # Errors
    ///
    /// Returns the same bound or validation error as [`Self::set_data_state`].
    pub fn with_data_state(
        mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<Self, StyleLocalVariantError> {
        self.set_data_state(key, value)?;
        Ok(self)
    }

    /// Return the observed data-state value for a key.
    pub fn data_state(&self, key: &str) -> Option<&str> {
        self.data.get(key).map(String::as_str)
    }

    /// Return data-state evidence in deterministic key order.
    pub fn data_states(&self) -> &BTreeMap<String, String> {
        &self.data
    }

    /// Return the number of observed data-state entries.
    pub fn data_state_len(&self) -> usize {
        self.data.len()
    }

    /// Add or replace one bounded `aria-*` attribute (name without its prefix).
    ///
    /// # Errors
    ///
    /// Returns an error when the name/value or the entry count exceeds its bound.
    pub fn set_aria(
        &mut self,
        key: impl Into<String>,
        value: impl Into<String>,
    ) -> Result<(), StyleLocalVariantError> {
        let (key, value) = (key.into(), value.into());
        validate_data_component(&key, MAX_STYLE_DATA_STATE_KEY_BYTES, "aria key")?;
        validate_data_component(&value, MAX_STYLE_DATA_STATE_VALUE_BYTES, "aria value")?;
        if self.aria.len() >= MAX_STYLE_DATA_STATE_ENTRIES && !self.aria.contains_key(&key) {
            return Err(StyleLocalVariantError::limit("aria entry limit exceeded"));
        }
        self.aria.insert(key, value);
        Ok(())
    }

    /// Return observed `aria-*` attributes in deterministic key order.
    pub fn aria(&self) -> &BTreeMap<String, String> {
        &self.aria
    }

    /// Mark the node as a `group` marker (empty name is the bare `group`).
    ///
    /// # Errors
    ///
    /// Returns an error when the name or marker count exceeds its bound.
    pub fn add_group(&mut self, name: impl Into<String>) -> Result<(), StyleLocalVariantError> {
        Self::add_marker(&mut self.groups, name.into(), "group")
    }

    /// Mark the node as a `peer` marker (empty name is the bare `peer`).
    ///
    /// # Errors
    ///
    /// Returns an error when the name or marker count exceeds its bound.
    pub fn add_peer(&mut self, name: impl Into<String>) -> Result<(), StyleLocalVariantError> {
        Self::add_marker(&mut self.peers, name.into(), "peer")
    }

    fn add_marker(
        set: &mut BTreeSet<String>,
        name: String,
        label: &str,
    ) -> Result<(), StyleLocalVariantError> {
        if !name.is_empty() {
            validate_data_component(&name, MAX_STYLE_DATA_STATE_KEY_BYTES, "marker key")?;
        }
        if set.len() >= MAX_STYLE_MARKER_ENTRIES && !set.contains(&name) {
            return Err(StyleLocalVariantError::limit(format!("{label} marker limit exceeded")));
        }
        set.insert(name);
        Ok(())
    }

    /// Group markers in deterministic order.
    pub fn groups(&self) -> &BTreeSet<String> {
        &self.groups
    }

    /// Peer markers in deterministic order.
    pub fn peers(&self) -> &BTreeSet<String> {
        &self.peers
    }

    /// Mark (or unmark with `None`) the node as a query container; an empty name is unnamed.
    ///
    /// # Errors
    ///
    /// Returns an error when the name exceeds its bound.
    pub fn set_container(&mut self, name: Option<String>) -> Result<(), StyleLocalVariantError> {
        if let Some(name) = name.as_ref().filter(|name| !name.is_empty()) {
            validate_data_component(name, MAX_STYLE_DATA_STATE_KEY_BYTES, "container key")?;
        }
        self.container = name;
        Ok(())
    }

    /// The query-container marker name, when the node is a container.
    pub fn container(&self) -> Option<&str> {
        self.container.as_deref()
    }

    fn state_mut(&mut self, key: StyleLocalStateKey) -> &mut Option<bool> {
        match key {
            StyleLocalStateKey::Hover => &mut self.hover,
            StyleLocalStateKey::Focus => &mut self.focus,
            StyleLocalStateKey::FocusVisible => &mut self.focus_visible,
            StyleLocalStateKey::FocusWithin => &mut self.focus_within,
            StyleLocalStateKey::Active => &mut self.active,
            StyleLocalStateKey::Disabled => &mut self.disabled,
            StyleLocalStateKey::Selected => &mut self.selected,
            StyleLocalStateKey::Checked => &mut self.checked,
            StyleLocalStateKey::Expanded => &mut self.expanded,
        }
    }
}

/// One compiled runtime dependency retained by a local variant result.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleLocalVariantDependency {
    predicate: StyleLocalVariantPredicate,
    property: StylePropertyId,
    dependency: StyleCatalogDependency,
    generation: StyleContextGeneration,
    required_capability: StyleCapabilityRequirement,
}

impl StyleLocalVariantDependency {
    /// Return the predicate that produced this dependency.
    pub const fn predicate(&self) -> &StyleLocalVariantPredicate {
        &self.predicate
    }

    /// Return the canonical property identity associated with the predicate.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the runtime dependency family.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the generation scope that invalidates this dependency.
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    /// Return the required capability, if any.
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.required_capability
    }
}

/// Deterministic, deduplicated dependencies retained by a local variant
/// compilation.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct StyleLocalVariantDependencies {
    entries: Vec<StyleLocalVariantDependency>,
}

impl StyleLocalVariantDependencies {
    /// Return dependencies in canonical predicate/property order.
    pub fn iter(&self) -> impl Iterator<Item = &StyleLocalVariantDependency> {
        self.entries.iter()
    }

    /// Return the dependency count.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no local runtime dependency was compiled.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether every dependency belongs only to local frame state.
    pub fn is_local_state_only(&self) -> bool {
        self.entries.iter().all(|entry| {
            entry.dependency == StyleCatalogDependency::State
                && entry.generation == StyleContextGeneration::Frame
        })
    }
}

/// Invalidation evidence for a local variant compilation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleLocalVariantInvalidation {
    flags: DirtyFlags,
    dependency: StyleCatalogDependency,
    generation: StyleContextGeneration,
}

impl StyleLocalVariantInvalidation {
    /// Return retained work affected by a local state change.
    pub const fn dirty_flags(self) -> DirtyFlags {
        self.flags
    }

    /// Return the sole runtime dependency family.
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the generation scope for the invalidation.
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return whether this invalidation is confined to local interaction.
    pub const fn is_local_state_only(self) -> bool {
        matches!(self.dependency, StyleCatalogDependency::State)
            && matches!(self.generation, StyleContextGeneration::Frame)
    }
}

/// One resolved local variant compilation and its runtime evidence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleLocalVariantResult {
    computed: crate::TypedComputedStyle,
    dependencies: StyleLocalVariantDependencies,
    invalidation: StyleLocalVariantInvalidation,
    active_tokens: Vec<bool>,
}

impl StyleLocalVariantResult {
    /// Return the typed cascade result.
    pub const fn computed(&self) -> &crate::TypedComputedStyle {
        &self.computed
    }

    /// Alias for [`Self::computed`].
    pub const fn style(&self) -> &crate::TypedComputedStyle {
        self.computed()
    }

    /// Return one winning compiled value.
    pub fn value(&self, property: StylePropertyId) -> Option<&CompiledStyleValue> {
        self.computed.value(property)
    }

    /// Return runtime slots retained by the typed cascade.
    pub fn slots(&self) -> &[crate::StyleValueSlot] {
        self.computed.slots()
    }

    /// Return compiled local runtime dependencies.
    pub const fn dependencies(&self) -> &StyleLocalVariantDependencies {
        &self.dependencies
    }

    /// Return local-state invalidation evidence.
    pub const fn invalidation(&self) -> StyleLocalVariantInvalidation {
        self.invalidation
    }

    /// Return retained work flags affected by local state changes.
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation.dirty_flags()
    }

    /// Return whether one source-order token's predicates all matched.
    pub fn token_is_active(&self, index: usize) -> Option<bool> {
        self.active_tokens.get(index).copied()
    }

    /// Return source-order token activation decisions.
    pub fn active_tokens(&self) -> &[bool] {
        &self.active_tokens
    }
}

/// Stable classification for local variant admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLocalVariantErrorKind {
    /// Typed utility compilation failed.
    Utility,
    /// Typed cascade admission failed.
    Cascade,
    /// Class-list tokenization failed.
    Tokenizer,
    /// A supported catalog variant belongs to another runtime boundary.
    UnsupportedVariant,
    /// A data predicate is malformed or outside its bounds.
    InvalidDataPredicate,
    /// A context collection exceeded its bound.
    LimitExceeded,
}

/// Error returned when local variants cannot be compiled transactionally.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleLocalVariantError {
    /// Typed utility compilation failed.
    Utility(StyleValueCompileError),
    /// Typed cascade admission failed.
    Cascade(StyleCascadeError),
    /// Class-list tokenization failed.
    Tokenizer(UtilityParseError),
    /// A supported variant is owned by another compiler boundary.
    UnsupportedVariant { span: crate::ByteSpan, prefix: String },
    /// A data predicate is malformed or outside its bounds.
    InvalidDataPredicate { span: crate::ByteSpan, detail: String },
    /// A local bound was exceeded.
    LimitExceeded(String),
}

impl StyleLocalVariantError {
    /// Return the stable error classification.
    pub const fn kind(&self) -> StyleLocalVariantErrorKind {
        match self {
            Self::Utility(_) => StyleLocalVariantErrorKind::Utility,
            Self::Cascade(_) => StyleLocalVariantErrorKind::Cascade,
            Self::Tokenizer(_) => StyleLocalVariantErrorKind::Tokenizer,
            Self::UnsupportedVariant { .. } => StyleLocalVariantErrorKind::UnsupportedVariant,
            Self::InvalidDataPredicate { .. } => StyleLocalVariantErrorKind::InvalidDataPredicate,
            Self::LimitExceeded(_) => StyleLocalVariantErrorKind::LimitExceeded,
        }
    }

    /// Return the source span when this error came from source text.
    pub const fn span(&self) -> Option<crate::ByteSpan> {
        match self {
            Self::Tokenizer(error) => Some(error.span()),
            Self::UnsupportedVariant { span, .. } | Self::InvalidDataPredicate { span, .. } => {
                Some(*span)
            }
            Self::Utility(_) | Self::Cascade(_) | Self::LimitExceeded(_) => None,
        }
    }

    fn invalid_data(span: crate::ByteSpan, detail: impl Into<String>) -> Self {
        Self::InvalidDataPredicate { span, detail: detail.into() }
    }

    fn limit(detail: impl Into<String>) -> Self {
        Self::LimitExceeded(detail.into())
    }
}

impl fmt::Display for StyleLocalVariantError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Utility(error) => error.fmt(formatter),
            Self::Cascade(error) => error.fmt(formatter),
            Self::Tokenizer(error) => error.fmt(formatter),
            Self::UnsupportedVariant { prefix, .. } => {
                write!(formatter, "style variant {prefix:?} belongs to another runtime boundary")
            }
            Self::InvalidDataPredicate { detail, .. } | Self::LimitExceeded(detail) => {
                formatter.write_str(detail)
            }
        }
    }
}

impl std::error::Error for StyleLocalVariantError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Utility(error) => Some(error),
            Self::Cascade(error) => Some(error),
            Self::Tokenizer(error) => Some(error),
            Self::UnsupportedVariant { .. }
            | Self::InvalidDataPredicate { .. }
            | Self::LimitExceeded(_) => None,
        }
    }
}

impl From<StyleValueCompileError> for StyleLocalVariantError {
    fn from(error: StyleValueCompileError) -> Self {
        Self::Utility(error)
    }
}

impl From<StyleCascadeError> for StyleLocalVariantError {
    fn from(error: StyleCascadeError) -> Self {
        Self::Cascade(error)
    }
}

/// Compiler for local interaction and data-state variants.
pub struct StyleLocalVariantCompiler<'a> {
    catalog: &'a StyleCatalog,
}

impl<'a> StyleLocalVariantCompiler<'a> {
    /// Construct a compiler over the canonical catalog.
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog }
    }

    /// Return the catalog used for typed property admission.
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Compile local variants and compose them with static cascade layers.
    ///
    /// State predicates enter the cascade's state layer, which is stronger
    /// than ordinary class declarations while preserving source order among
    /// state declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when utility values, local predicates, cascade layers,
    /// or a bounded collection cannot be admitted.
    pub fn compile(
        &self,
        classes: &ParsedUtilityList,
        layers: &StyleCascadeInput,
        context: &StyleLocalVariantContext,
    ) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
        let mut typed_layers = StyleCascadeTypedInput::new();
        for declaration in layers.declarations() {
            typed_layers.push_declaration(
                StyleCascadeTypedDeclaration::conditional(
                    declaration.layer(),
                    declaration.property(),
                    CompiledStyleValue::Static(declaration.value().clone()),
                    declaration.is_active(),
                )
                .with_priority(declaration.priority()),
            )?;
        }
        self.compile_typed(classes, &typed_layers, context)
    }

    /// Compile local variants and compose them with typed cascade layers.
    ///
    /// # Errors
    ///
    /// Returns an error when utility values, local predicates, cascade layers,
    /// or a bounded collection cannot be admitted.
    pub fn compile_typed(
        &self,
        classes: &ParsedUtilityList,
        layers: &StyleCascadeTypedInput,
        context: &StyleLocalVariantContext,
    ) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
        if layers
            .len()
            .checked_add(classes.len())
            .is_none_or(|count| count > MAX_STYLE_CASCADE_DECLARATIONS)
        {
            return Err(StyleLocalVariantError::limit(
                "local variant cascade declaration limit exceeded",
            ));
        }
        let compilation = StyleValueCompiler::new(self.catalog).compile_list(classes)?;
        if !layers.slots().is_empty() && !compilation.slots().is_empty() {
            return Err(StyleLocalVariantError::limit(
                "local variant cascade cannot merge independent runtime slot tables",
            ));
        }
        let mut input = StyleCascadeTypedInput::new();
        for declaration in layers.declarations() {
            input.push_declaration(declaration.clone())?;
        }
        let slots =
            if compilation.slots().is_empty() { layers.slots() } else { compilation.slots() };
        input.set_slots(slots.iter().cloned())?;

        let mut dependencies = Vec::new();
        let mut active_tokens = Vec::with_capacity(classes.len());
        let mut invalidation = DirtyFlags::NONE;
        for (token, declaration) in classes.iter().zip(compilation.iter()) {
            let mut local_predicates = Vec::with_capacity(token.prefixes().len());
            for prefix in token.prefixes() {
                let predicate = parse_local_predicate(self.catalog, prefix)?;
                let property = local_property(self.catalog, &predicate)?;
                let contract = local_contract(self.catalog, &predicate)?;
                dependencies.push(StyleLocalVariantDependency {
                    predicate: predicate.clone(),
                    property,
                    dependency: contract.dependency(),
                    generation: contract.generation(),
                    required_capability: contract.required_capability(),
                });
                invalidation |= self
                    .catalog
                    .get(property)
                    .map_or(DirtyFlags::ALL, crate::StyleCatalogEntry::dirty_flags);
                local_predicates.push(predicate);
            }
            let active =
                local_predicates.iter().all(|predicate| predicate_matches(predicate, context));
            active_tokens.push(active);
            let layer = if local_predicates.is_empty() {
                StyleCascadeLayer::Class
            } else {
                StyleCascadeLayer::State
            };
            let typed = if local_predicates.is_empty() || active {
                StyleCascadeTypedDeclaration::with_token_provenance(
                    layer,
                    declaration.property(),
                    declaration.value().clone(),
                    declaration.provenance().clone(),
                )
            } else {
                StyleCascadeTypedDeclaration::conditional(
                    layer,
                    declaration.property(),
                    declaration.value().clone(),
                    false,
                )
            };
            input.push_declaration(typed)?;
        }

        dependencies.sort_unstable();
        dependencies.dedup();
        let dependencies = StyleLocalVariantDependencies { entries: dependencies };
        let invalidation = StyleLocalVariantInvalidation {
            flags: invalidation,
            dependency: if dependencies.is_empty() {
                StyleCatalogDependency::None
            } else {
                StyleCatalogDependency::State
            },
            generation: if dependencies.is_empty() {
                StyleContextGeneration::Static
            } else {
                StyleContextGeneration::Frame
            },
        };
        let computed = StyleCascade::new(self.catalog).resolve_typed(&input)?;
        Ok(StyleLocalVariantResult { computed, dependencies, invalidation, active_tokens })
    }

    /// Tokenize and compile one class-list source.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization, utility values, local predicates,
    /// cascade layers, or bounded collections are rejected.
    pub fn compile_source(
        &self,
        source: &str,
        layers: &StyleCascadeInput,
        context: &StyleLocalVariantContext,
    ) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
        let classes =
            crate::tokenize_utility_list(source).map_err(StyleLocalVariantError::Tokenizer)?;
        self.compile(&classes, layers, context)
    }

    /// Compile a parsed class list without extra cascade layers.
    ///
    /// # Errors
    ///
    /// Returns an error when utility values, local predicates, or bounded
    /// collections are rejected.
    pub fn compile_classes(
        &self,
        classes: &ParsedUtilityList,
        context: &StyleLocalVariantContext,
    ) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
        self.compile(classes, &StyleCascadeInput::new(), context)
    }

    /// Tokenize and compile a class list without extra cascade layers.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization, utility values, local predicates,
    /// or bounded collections are rejected.
    pub fn compile_class_source(
        &self,
        source: &str,
        context: &StyleLocalVariantContext,
    ) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
        self.compile_source(source, &StyleCascadeInput::new(), context)
    }
}

/// Tokenize and compile one local variant source against an empty cascade.
///
/// # Errors
///
/// Returns an error when tokenization, utility values, local predicates, or
/// bounded collections are rejected.
pub fn compile_style_local_variant_source(
    catalog: &StyleCatalog,
    source: &str,
    context: &StyleLocalVariantContext,
) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
    StyleLocalVariantCompiler::new(catalog).compile_class_source(source, context)
}

/// Compile one parsed local variant list with existing static cascade layers.
///
/// # Errors
///
/// Returns an error when utility values, local predicates, cascade layers, or
/// bounded collections are rejected.
pub fn compile_style_local_variants(
    catalog: &StyleCatalog,
    classes: &ParsedUtilityList,
    layers: &StyleCascadeInput,
    context: &StyleLocalVariantContext,
) -> Result<StyleLocalVariantResult, StyleLocalVariantError> {
    StyleLocalVariantCompiler::new(catalog).compile(classes, layers, context)
}

fn parse_local_predicate(
    catalog: &StyleCatalog,
    prefix: &crate::UtilityVariantPrefix,
) -> Result<StyleLocalVariantPredicate, StyleLocalVariantError> {
    let name = prefix.unescaped();
    if let Some(state) = StyleLocalStateKey::ALL.iter().copied().find(|key| key.as_str() == name) {
        return Ok(StyleLocalVariantPredicate::State(state));
    }
    let Some(inner) = name.strip_prefix("data-[").and_then(|value| value.strip_suffix(']')) else {
        return Err(StyleLocalVariantError::UnsupportedVariant {
            span: prefix.span(),
            prefix: name,
        });
    };
    let mut pair = inner.split('=');
    let key = pair.next().unwrap_or_default();
    let value = pair.next().unwrap_or_default();
    if pair.next().is_some() || key.is_empty() || value.is_empty() {
        return Err(StyleLocalVariantError::invalid_data(
            prefix.span(),
            "data-state predicate must use data-[key=value]",
        ));
    }
    validate_data_component(key, MAX_STYLE_DATA_STATE_KEY_BYTES, "data-state predicate key")
        .map_err(|error| StyleLocalVariantError::invalid_data(prefix.span(), error.to_string()))?;
    validate_data_component(value, MAX_STYLE_DATA_STATE_VALUE_BYTES, "data-state predicate value")
        .map_err(|error| StyleLocalVariantError::invalid_data(prefix.span(), error.to_string()))?;
    let predicate =
        StyleLocalVariantPredicate::Data { key: key.to_owned(), value: value.to_owned() };
    if local_contract(catalog, &predicate).is_err() {
        return Err(StyleLocalVariantError::UnsupportedVariant {
            span: prefix.span(),
            prefix: name,
        });
    }
    Ok(predicate)
}

fn local_contract<'a>(
    catalog: &'a StyleCatalog,
    predicate: &StyleLocalVariantPredicate,
) -> Result<&'a crate::StyleVariantContract, StyleLocalVariantError> {
    let spelling = match predicate {
        StyleLocalVariantPredicate::State(key) => key.as_str(),
        StyleLocalVariantPredicate::Data { .. } => "data-[key=value]",
    };
    catalog
        .variant_contracts()
        .iter()
        .find(|contract| {
            contract.is_supported()
                && (contract.prefix() == spelling
                    || matches!(predicate, StyleLocalVariantPredicate::Data { .. })
                        && contract.prefix() == "data-[<key>=<value>]")
        })
        .ok_or_else(|| {
            StyleLocalVariantError::limit("local variant contract is absent from catalog")
        })
}

fn local_property(
    catalog: &StyleCatalog,
    predicate: &StyleLocalVariantPredicate,
) -> Result<StylePropertyId, StyleLocalVariantError> {
    let contract = local_contract(catalog, predicate)?;
    catalog
        .get_by_name(crate::STYLE_CORE_NAMESPACE, contract.property())
        .map(crate::StyleCatalogEntry::id)
        .ok_or_else(|| {
            StyleLocalVariantError::limit("local variant property is absent from catalog")
        })
}

fn predicate_matches(
    predicate: &StyleLocalVariantPredicate,
    context: &StyleLocalVariantContext,
) -> bool {
    match predicate {
        StyleLocalVariantPredicate::State(key) => {
            context.state(*key) == Some(true)
                && (!matches!(key, StyleLocalStateKey::Hover) || context.mouse == Some(true))
        }
        StyleLocalVariantPredicate::Data { key, value } => {
            context.data_state(key) == Some(value.as_str())
        }
    }
}

fn validate_data_component(
    value: &str,
    max_bytes: usize,
    label: &str,
) -> Result<(), StyleLocalVariantError> {
    if value.is_empty() {
        return Err(StyleLocalVariantError::limit(format!("{label} must not be empty")));
    }
    if value.len() > max_bytes {
        return Err(StyleLocalVariantError::limit(format!("{label} exceeds its byte limit")));
    }
    if value.chars().any(char::is_control) {
        return Err(StyleLocalVariantError::limit(format!("{label} contains a control character")));
    }
    if label.contains("key")
        && !value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(StyleLocalVariantError::limit(format!("{label} is not an ASCII identifier")));
    }
    if label.contains("value") && value.bytes().any(|byte| byte.is_ascii_whitespace()) {
        return Err(StyleLocalVariantError::limit(format!("{label} must not contain whitespace")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CompiledStyleValue, StyleCascadeLayer, StyleValue, canonical_style_catalog};

    fn compiler() -> StyleLocalVariantCompiler<'static> {
        StyleLocalVariantCompiler::new(canonical_style_catalog().expect("catalog"))
    }

    fn property(name: &str) -> StylePropertyId {
        canonical_style_catalog()
            .expect("catalog")
            .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
            .expect("property")
            .id()
    }

    #[test]
    fn every_local_state_variant_matches_only_known_true_evidence() {
        for key in StyleLocalStateKey::ALL {
            let source = format!("{}:bg-red", key.as_str());
            let context = StyleLocalVariantContext::new().with_state(key, true).with_mouse(true);
            let result = compiler().compile_class_source(&source, &context).expect("active");
            assert_eq!(result.token_is_active(0), Some(true), "{}", key.as_str());
            assert_eq!(
                result.value(property("background-color")),
                Some(&CompiledStyleValue::Static(StyleValue::SemanticColor(
                    crate::StyleSemanticColor::Ansi16(1)
                )))
            );
            let inactive = compiler()
                .compile_class_source(&source, &StyleLocalVariantContext::new())
                .expect("unknown is inactive");
            assert_eq!(inactive.token_is_active(0), Some(false), "{}", key.as_str());
        }
    }

    #[test]
    fn focus_visible_does_not_require_pointer_capability() {
        let context = StyleLocalVariantContext::new().with_focus_visible(true);
        let result = compiler()
            .compile_class_source("focus-visible:bg-red", &context)
            .expect("keyboard focus");
        assert_eq!(result.token_is_active(0), Some(true));
        let hover =
            compiler().compile_class_source("hover:bg-red", &context).expect("unknown hover");
        assert_eq!(hover.token_is_active(0), Some(false));
    }

    #[test]
    fn focus_within_uses_committed_evidence_and_fails_closed_when_unknown() {
        let active_context = StyleLocalVariantContext::new().with_focus_within(true);
        let active = compiler()
            .compile_class_source("focus-within:bg-red", &active_context)
            .expect("focus-within");
        assert_eq!(active.token_is_active(0), Some(true));
        assert_eq!(
            active
                .dependencies()
                .iter()
                .next()
                .and_then(|dependency| dependency.predicate().state()),
            Some(StyleLocalStateKey::FocusWithin)
        );

        let unknown = compiler()
            .compile_class_source("focus-within:bg-red", &StyleLocalVariantContext::new())
            .expect("unknown focus-within");
        assert_eq!(unknown.token_is_active(0), Some(false));
    }

    #[test]
    fn data_predicates_are_exact_and_bounded() {
        let context =
            StyleLocalVariantContext::new().with_data_state("state", "open").expect("data state");
        let active = compiler()
            .compile_class_source(r"data-\[state\=open\]:bg-red", &context)
            .expect("data predicate");
        assert_eq!(active.token_is_active(0), Some(true));
        let inactive = compiler()
            .compile_class_source(r"data-\[state\=closed\]:bg-red", &context)
            .expect("data predicate");
        assert_eq!(inactive.token_is_active(0), Some(false));
        let error = StyleLocalVariantContext::new().with_data_state("k", "v").expect("data state");
        assert_eq!(error.data_state_len(), 1);
        let too_long = StyleLocalVariantContext::new()
            .with_data_state("k", "x".repeat(MAX_STYLE_DATA_STATE_VALUE_BYTES + 1));
        assert_eq!(too_long.expect_err("bound").kind(), StyleLocalVariantErrorKind::LimitExceeded);
        let too_long_key = StyleLocalVariantContext::new()
            .with_data_state("k".repeat(MAX_STYLE_DATA_STATE_KEY_BYTES + 1), "v");
        assert_eq!(
            too_long_key.expect_err("bound").kind(),
            StyleLocalVariantErrorKind::LimitExceeded
        );
        let mut bounded = StyleLocalVariantContext::new();
        for index in 0..MAX_STYLE_DATA_STATE_ENTRIES {
            bounded.set_data_state(format!("k{index}"), "v").expect("entry");
        }
        assert_eq!(
            bounded.set_data_state("overflow", "v").expect_err("entry bound").kind(),
            StyleLocalVariantErrorKind::LimitExceeded
        );
    }

    #[test]
    fn state_layer_wins_deterministically_and_reports_frame_dependencies() {
        let mut layers = StyleCascadeInput::new();
        layers
            .push(
                StyleCascadeLayer::Class,
                property("background-color"),
                StyleValue::Color(crate::PaintColor::rgb(0, 0, 128)),
            )
            .expect("class");
        let context = StyleLocalVariantContext::new().with_focus(true);
        let result = compiler().compile_source("focus:bg-red", &layers, &context).expect("variant");
        assert!(result.dependencies().is_local_state_only());
        assert_eq!(result.invalidation().dependency(), StyleCatalogDependency::State);
        assert_eq!(result.invalidation().generation(), StyleContextGeneration::Frame);
        assert!(result.dirty_flags().contains(DirtyFlags::PAINT));
        assert_eq!(
            result.computed().provenance(property("background-color")).expect("winner").layer(),
            StyleCascadeLayer::State
        );
    }

    #[test]
    fn mixed_local_prefixes_preserve_source_order_and_require_all_predicates() {
        let context = StyleLocalVariantContext::new().with_focus(true).with_active(true);
        let result = compiler()
            .compile_class_source("focus:active:bg-red bg-blue", &context)
            .expect("compound state");
        assert_eq!(result.active_tokens(), &[true, true]);
        assert_eq!(
            result.computed().provenance(property("background-color")).expect("winner").layer(),
            StyleCascadeLayer::State
        );
        let inactive = compiler()
            .compile_class_source(
                "focus:active:bg-red bg-blue",
                &StyleLocalVariantContext::new().with_focus(true),
            )
            .expect("inactive compound");
        assert_eq!(inactive.active_tokens(), &[false, true]);
    }

    #[test]
    fn typed_runtime_slots_survive_local_variant_composition() {
        let context = StyleLocalVariantContext::new().with_focus(true);
        let result = compiler()
            .compile_class_source("focus:w-(--panel-width)", &context)
            .expect("runtime slot");
        let value = result.value(property("width")).expect("width");
        assert_eq!(value.slot().expect("slot").index(), 0);
        assert_eq!(result.slots().len(), 1);
    }

    #[test]
    fn non_local_supported_variants_do_not_get_silently_evaluated() {
        let error = compiler()
            .compile_class_source("@compact:bg-red", &StyleLocalVariantContext::new())
            .expect_err("responsive boundary");
        assert_eq!(error.kind(), StyleLocalVariantErrorKind::UnsupportedVariant);
    }
}
