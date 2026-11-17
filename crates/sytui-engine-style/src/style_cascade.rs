//! Bounded, application-oriented style precedence.
//!
//! Callers submit already-admitted declarations and selector priority. Matching
//! remains outside this boundary; one resolver compares importance, application
//! and stylesheet layers, specificity, and source order. The canonical catalog
//! remains the source of property identity, value schemas, and defaults.

use std::{collections::BTreeMap, fmt};

use crate::{
    CompiledStyleValue, MAX_STYLE_VALUE_SLOTS, ResolvedStyleLength, StyleCatalog,
    StyleCatalogEntry, StyleLength, StylePropertyId, StyleResolutionContext, StyleResolutionTarget,
    StyleValue, StyleValueSlot, UtilityTokenProvenance,
};

mod errors;
mod helpers;
mod typed;
pub use errors::*;
pub use helpers::*;
pub use typed::*;

mod admission;
mod resolution;
mod transition;

use resolution::{CascadeCandidate, resolve_candidates};
pub use resolution::{StyleCascadePriority, StyleCascadeProvenance};

/// Maximum number of authored declarations accepted by one cascade input.
pub const MAX_STYLE_CASCADE_DECLARATIONS: usize = 512;

/// The compact precedence layers, ordered from weakest to strongest.
///
/// These application source layers are distinct from named CSS layers. At
/// equal importance they order the sources; optional selector priority then
/// resolves declarations within each application layer.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleCascadeLayer {
    /// Canonical property defaults and application defaults.
    #[default]
    Defaults,
    /// Active theme declarations.
    Theme,
    /// Component recipe base and matching variants.
    ComponentRecipe,
    /// Expanded class/utility declarations, in class order.
    Class,
    /// Already-matched stylesheet declarations, in rule order.
    Stylesheet,
    /// Typed inline declarations.
    Inline,
    /// Active state declarations.
    State,
    /// Explicit user overrides.
    User,
}

impl StyleCascadeLayer {
    /// Every layer in precedence order.
    pub const ALL: [Self; 8] = [
        Self::Defaults,
        Self::Theme,
        Self::ComponentRecipe,
        Self::Class,
        Self::Stylesheet,
        Self::Inline,
        Self::State,
        Self::User,
    ];

    /// Return the numeric precedence used when layers are resolved.
    #[must_use]
    pub const fn precedence(self) -> u8 {
        self.rank()
    }

    /// Return the stable layer spelling used by diagnostics and metadata.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Defaults => "defaults",
            Self::Theme => "theme",
            Self::ComponentRecipe => "component-recipe",
            Self::Class => "class",
            Self::Stylesheet => "stylesheet",
            Self::Inline => "inline",
            Self::State => "state",
            Self::User => "user",
        }
    }

    const fn rank(self) -> u8 {
        match self {
            Self::Defaults => 0,
            Self::Theme => 1,
            Self::ComponentRecipe => 2,
            Self::Class => 3,
            Self::Stylesheet => 4,
            Self::Inline => 5,
            Self::State => 6,
            Self::User => 7,
        }
    }
}

/// One already-admitted declaration submitted to the compact cascade.
///
/// Predicate matching and utility/alias expansion happen at the frontend
/// boundary.  The `active` bit lets a caller submit all bounded candidates so
/// malformed inactive values are still validated without affecting the
/// winner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeDeclaration {
    layer: StyleCascadeLayer,
    property: StylePropertyId,
    value: StyleValue,
    active: bool,
    priority: StyleCascadePriority,
}

impl StyleCascadeDeclaration {
    /// Construct an active declaration in one precedence layer.
    #[must_use]
    pub fn new(layer: StyleCascadeLayer, property: StylePropertyId, value: StyleValue) -> Self {
        Self { layer, property, value, active: true, priority: StyleCascadePriority::default() }
    }

    /// Construct a declaration whose value is admitted but not applied.
    #[must_use]
    pub fn conditional(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: StyleValue,
        active: bool,
    ) -> Self {
        Self { layer, property, value, active, priority: StyleCascadePriority::default() }
    }

    /// Attach admitted importance, named-layer and selector priority.
    #[must_use]
    pub const fn with_priority(mut self, priority: StyleCascadePriority) -> Self {
        self.priority = priority;
        self
    }

    /// Return this declaration's priority metadata.
    #[must_use]
    pub const fn priority(&self) -> StyleCascadePriority {
        self.priority
    }

    /// Return the declaration's precedence layer.
    #[must_use]
    pub const fn layer(&self) -> StyleCascadeLayer {
        self.layer
    }

    /// Return the stable property identity receiving this declaration.
    #[must_use]
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed declaration value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return whether this declaration participates in resolution.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.active
    }
}

/// Input declarations retained in source order.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleCascadeInput {
    declarations: Vec<StyleCascadeDeclaration>,
}

impl StyleCascadeInput {
    /// Construct an empty cascade input.
    #[must_use]
    pub const fn new() -> Self {
        Self { declarations: Vec::new() }
    }

    /// Construct an input from bounded declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration count exceeds the hard bound.
    pub fn from_declarations<I>(declarations: I) -> Result<Self, StyleCascadeError>
    where
        I: IntoIterator<Item = StyleCascadeDeclaration>,
    {
        let mut input = Self::new();
        for declaration in declarations {
            input.push_declaration(declaration)?;
        }
        Ok(input)
    }

    /// Append an active declaration while retaining source order.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push(
        &mut self,
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: StyleValue,
    ) -> Result<(), StyleCascadeError> {
        self.push_declaration(StyleCascadeDeclaration::new(layer, property, value))
    }

    /// Append a declaration with an explicit active predicate result.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push_conditional(
        &mut self,
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: StyleValue,
        active: bool,
    ) -> Result<(), StyleCascadeError> {
        self.push_declaration(StyleCascadeDeclaration::conditional(layer, property, value, active))
    }

    /// Append a preconstructed declaration.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push_declaration(
        &mut self,
        declaration: StyleCascadeDeclaration,
    ) -> Result<(), StyleCascadeError> {
        if self.declarations.len() >= MAX_STYLE_CASCADE_DECLARATIONS {
            return Err(StyleCascadeError::limit("style cascade declaration limit exceeded"));
        }
        self.declarations.push(declaration);
        Ok(())
    }

    /// Append active declarations for one layer in iterator order.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the combined input is full.
    pub fn extend<I>(
        &mut self,
        layer: StyleCascadeLayer,
        declarations: I,
    ) -> Result<(), StyleCascadeError>
    where
        I: IntoIterator<Item = (StylePropertyId, StyleValue)>,
    {
        for (property, value) in declarations {
            self.push(layer, property, value)?;
        }
        Ok(())
    }

    /// Return declarations in their submitted order.
    #[must_use]
    pub fn declarations(&self) -> &[StyleCascadeDeclaration] {
        &self.declarations
    }

    /// Return the number of authored declarations.
    #[must_use]
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Return whether no authored declarations were submitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }
}

/// One winning value and its bounded source provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeValue {
    value: StyleValue,
    provenance: StyleCascadeProvenance,
    priority: StyleCascadePriority,
}

impl StyleCascadeValue {
    /// Return the winning typed value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return the underlying authored declaration's priority metadata.
    #[must_use]
    pub const fn priority(&self) -> StyleCascadePriority {
        self.priority
    }

    /// Return authored provenance and any active native transition marker.
    #[must_use]
    pub const fn provenance(&self) -> StyleCascadeProvenance {
        self.provenance
    }
}

/// Deterministic computed style values keyed by canonical property identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ComputedStyle {
    values: BTreeMap<StylePropertyId, StyleCascadeValue>,
}

impl ComputedStyle {
    /// Return a winning value by stable property identifier.
    #[must_use]
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleCascadeValue> {
        self.values.get(&property)
    }

    /// Return a winning value by canonical namespace and property name.
    #[must_use]
    pub fn get_by_name<'a>(
        &'a self,
        catalog: &StyleCatalog,
        namespace: &str,
        name: &str,
    ) -> Option<&'a StyleCascadeValue> {
        let property = catalog.get_by_name(namespace, name)?.id();
        self.get(property)
    }

    /// Return a winning typed value by stable property identifier.
    pub fn value(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.get(property).map(StyleCascadeValue::value)
    }

    /// Return winning provenance by stable property identifier.
    pub fn provenance(&self, property: StylePropertyId) -> Option<StyleCascadeProvenance> {
        self.get(property).map(StyleCascadeValue::provenance)
    }

    /// Return all winning values in ascending canonical property order.
    #[must_use]
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleCascadeValue> {
        &self.values
    }

    /// Iterate winning values in ascending canonical property order.
    pub fn iter(&self) -> impl Iterator<Item = (&StylePropertyId, &StyleCascadeValue)> {
        self.values.iter()
    }

    /// Return the number of retained canonical properties.
    #[must_use]
    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// Return whether no canonical properties were retained.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }
}

/// Alias emphasizing that a computed style is the cascade result.
pub type StyleCascadeResult = ComputedStyle;

/// Compatibility spelling for callers that refer to a cascade layer as a
/// style layer.
pub type StyleLayer = StyleCascadeLayer;

/// Compatibility spelling for callers that refer to a cascade declaration as
/// a style declaration.
pub type StyleDeclaration = StyleCascadeDeclaration;

/// Compatibility spelling for callers that refer to cascade provenance as
/// style provenance.
pub type StyleProvenance = StyleCascadeProvenance;

/// Compact resolver over the canonical style catalog.
#[derive(Debug)]
pub struct StyleCascade<'a> {
    catalog: &'a StyleCatalog,
}

impl<'a> StyleCascade<'a> {
    /// Construct a resolver over a validated canonical catalog.
    #[must_use]
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog }
    }

    /// Return the catalog used by this resolver.
    #[must_use]
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Resolve one bounded set of declarations in documented precedence order.
    ///
    /// The resolver first installs every catalog initial value as an implicit
    /// default.  It then processes explicit layers from [`StyleCascadeLayer::Defaults`]
    /// through [`StyleCascadeLayer::User`].  Declarations in one layer are
    /// applied left-to-right, so the last active declaration for a property
    /// wins and carries that declaration's layer and order. Uniform border
    /// widths become four physical candidates before that ordering is applied.
    ///
    /// # Errors
    ///
    /// Returns an error when a declaration names an unknown, unsupported, or
    /// context-only property, supplies a value outside its catalog schema, or
    /// exceeds the bounded source order.
    pub fn resolve(&self, input: &StyleCascadeInput) -> Result<ComputedStyle, StyleCascadeError> {
        let values = self.resolve_borrowed(input)?;
        Ok(ComputedStyle {
            values: values
                .into_iter()
                .map(|(property, winner)| {
                    (
                        property,
                        StyleCascadeValue {
                            value: winner.value.clone(),
                            provenance: winner.provenance,
                            priority: winner.priority,
                        },
                    )
                })
                .collect(),
        })
    }

    fn resolve_borrowed<'input>(
        &'input self,
        input: &'input StyleCascadeInput,
    ) -> Result<
        BTreeMap<StylePropertyId, resolution::CascadeWinner<&'input StyleValue, ()>>,
        StyleCascadeError,
    > {
        ensure_source_declaration_bound(input.len())?;
        let mut candidates = Vec::with_capacity(input.len());
        let mut layer_orders = [0_usize; StyleCascadeLayer::ALL.len()];
        for declaration in input.declarations() {
            let entry = self
                .catalog
                .get(declaration.property())
                .ok_or_else(|| StyleCascadeError::unknown_property(declaration.property()))?;
            if !entry.is_supported() {
                return Err(StyleCascadeError::unsupported_property(entry.name()));
            }
            if declaration.layer() != StyleCascadeLayer::State && !entry.is_authorable() {
                return Err(StyleCascadeError::context_only_property(entry.name()));
            }
            entry.validate_value(declaration.value()).map_err(|error| {
                let detail = error.to_string();
                StyleCascadeError::invalid_value(entry.name(), &detail)
            })?;
            let (properties, count) =
                if crate::style_catalog::shorthand_properties(entry.name()).is_empty() {
                    ([declaration.property(); 5], 1)
                } else {
                    expanded_properties(self.catalog, declaration.property(), entry.name())?
                };
            let authored_order = next_authored_order(&mut layer_orders, declaration.layer())?;
            for property in properties.into_iter().take(count) {
                let entry = self
                    .catalog
                    .get(property)
                    .ok_or_else(|| StyleCascadeError::unknown_property(property))?;
                if !entry.is_supported() {
                    return Err(StyleCascadeError::unsupported_property(entry.name()));
                }
                if declaration.layer() != StyleCascadeLayer::State && !entry.is_authorable() {
                    return Err(StyleCascadeError::context_only_property(entry.name()));
                }
                entry.validate_value(declaration.value()).map_err(|error| {
                    let detail = error.to_string();
                    StyleCascadeError::invalid_value(entry.name(), &detail)
                })?;
                candidates.push(CascadeCandidate {
                    layer: declaration.layer(),
                    property,
                    value: declaration.value(),
                    active: declaration.is_active(),
                    priority: declaration.priority(),
                    metadata: (),
                    authored_order,
                });
            }
        }
        let values = resolve_candidates(self.catalog, &candidates, |entry| entry.initial_value())?;
        Ok(values)
    }

    /// Resolve typed compiled values through the same layer/order path as
    /// [`Self::resolve`]. Context-bearing lengths and runtime slots remain
    /// typed instead of being converted to CSS text.
    ///
    /// # Errors
    ///
    /// Returns an error when a declaration or slot is unknown, unsupported,
    /// malformed, or outside the bounded cascade contract.
    pub fn resolve_typed(
        &self,
        input: &StyleCascadeTypedInput,
    ) -> Result<TypedComputedStyle, StyleCascadeError> {
        ensure_source_declaration_bound(input.len())?;
        let mut candidates = Vec::with_capacity(input.len());
        let mut layer_orders = [0_usize; StyleCascadeLayer::ALL.len()];
        let mut previous_compiler_group: Option<(
            StyleCascadeLayer,
            UtilityTokenProvenance,
            usize,
        )> = None;
        for declaration in input.declarations() {
            let entry = self
                .catalog
                .get(declaration.property())
                .ok_or_else(|| StyleCascadeError::unknown_property(declaration.property()))?;
            if !entry.is_supported() {
                return Err(StyleCascadeError::unsupported_property(entry.name()));
            }
            if declaration.layer() != StyleCascadeLayer::State && !entry.is_authorable() {
                return Err(StyleCascadeError::context_only_property(entry.name()));
            }
            validate_compiled_value(entry, declaration.value(), input.slots())?;
            let authored_order = if let Some(provenance) = declaration.token_provenance() {
                match previous_compiler_group.as_ref() {
                    Some((layer, previous, order))
                        if *layer == declaration.layer() && previous == provenance =>
                    {
                        *order
                    }
                    _ => next_authored_order(&mut layer_orders, declaration.layer())?,
                }
            } else {
                next_authored_order(&mut layer_orders, declaration.layer())?
            };
            previous_compiler_group = declaration
                .token_provenance()
                .cloned()
                .map(|provenance| (declaration.layer(), provenance, authored_order));
            // ponytail: bounded 512-entry scan; precompute groups only if this boundary grows.
            let compiler_emitted_edges = declaration.token_provenance().is_some()
                && input.declarations().iter().any(|candidate| {
                    candidate.layer() == declaration.layer()
                        && candidate.token_provenance() == declaration.token_provenance()
                        && is_shorthand_longhand(self.catalog, candidate.property(), entry.name())
                });
            let (properties, count) = if !crate::style_catalog::shorthand_properties(entry.name())
                .is_empty()
                && !matches!(declaration.value(), CompiledStyleValue::Slot(_))
                && !compiler_emitted_edges
            {
                expanded_properties(self.catalog, declaration.property(), entry.name())?
            } else {
                ([declaration.property(); 5], 1)
            };
            for property in properties.into_iter().take(count) {
                let entry = self
                    .catalog
                    .get(property)
                    .ok_or_else(|| StyleCascadeError::unknown_property(property))?;
                if !entry.is_supported() {
                    return Err(StyleCascadeError::unsupported_property(entry.name()));
                }
                if declaration.layer() != StyleCascadeLayer::State && !entry.is_authorable() {
                    return Err(StyleCascadeError::context_only_property(entry.name()));
                }
                validate_compiled_value(entry, declaration.value(), input.slots())?;
                candidates.push(CascadeCandidate {
                    layer: declaration.layer(),
                    property,
                    value: declaration.value().clone(),
                    active: declaration.is_active(),
                    priority: declaration.priority(),
                    metadata: declaration.token_provenance().cloned(),
                    authored_order,
                });
            }
        }
        let values = resolve_candidates(self.catalog, &candidates, |entry| {
            CompiledStyleValue::Static(entry.initial_value().clone())
        })?;
        Ok(TypedComputedStyle {
            values: values
                .into_iter()
                .map(|(property, winner)| {
                    (
                        property,
                        StyleCascadeTypedValue {
                            value: winner.value,
                            provenance: winner.provenance,
                            token_provenance: winner.metadata,
                            priority: winner.priority,
                        },
                    )
                })
                .collect(),
            slots: input.slots().to_vec(),
        })
    }

    /// Resolve cascade winners through the existing `StyleIR` length boundary.
    ///
    /// This is the canonical handoff for layout and native paint callers:
    /// cascade values are first adapted into `StyleIR`, then context-dependent
    /// lengths are resolved and snapped by [`StyleLength`](crate::StyleLength).
    /// The returned tuple is `(width, height)` and keeps unresolved runtime
    /// evidence explicit.
    ///
    /// # Errors
    ///
    /// Returns a cascade admission error when values cannot be adapted to
    /// `StyleIR` or when the resolution context violates its bounds.
    pub fn resolve_lengths(
        &self,
        input: &StyleCascadeInput,
        context: &StyleResolutionContext,
        target: StyleResolutionTarget,
    ) -> Result<(ResolvedStyleLength, ResolvedStyleLength), StyleCascadeError> {
        let cascade = self.resolve(input)?;
        let style = crate::style_ir::StyleIR::try_from_cascade(self.catalog, &cascade)
            .map_err(|error| StyleCascadeError::invalid_value("StyleIR", &error.to_string()))?;
        let layout = style
            .resolve_layout_lengths(context, target)
            .map_err(|error| StyleCascadeError::invalid_value("StyleIR", &error.to_string()))?;
        Ok((layout.width(), layout.height()))
    }
}
