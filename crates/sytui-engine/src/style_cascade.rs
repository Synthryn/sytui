//! Bounded, application-oriented style precedence.
//!
//! The cascade intentionally stops at the boundary useful to a terminal
//! application.  It does not implement browser selectors or specificity;
//! callers submit already-admitted declarations and preserve source order
//! within each layer.  The canonical catalog remains the only source of
//! property identity, value schemas, and defaults.

use std::{collections::BTreeMap, fmt};

use crate::{
    CompiledStyleValue, MAX_STYLE_VALUE_SLOTS, ResolvedStyleLength, StyleCatalog,
    StyleCatalogEntry, StyleLength, StylePropertyId, StyleResolutionContext, StyleResolutionTarget,
    StyleValue, StyleValueSlot, UtilityTokenProvenance,
};

const BORDER_WIDTH_LONGHANDS: [&str; 4] =
    ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"];

/// Maximum number of authored declarations accepted by one cascade input.
pub const MAX_STYLE_CASCADE_DECLARATIONS: usize = 512;

/// The compact precedence layers, ordered from weakest to strongest.
///
/// A layer's declarations are applied in their submitted order.  This is
/// deliberately an application ordering rather than browser specificity:
/// there is one deterministic winner for each property and no selector
/// history to retain.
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
    pub const fn precedence(self) -> u8 {
        self.rank()
    }

    /// Return the stable layer spelling used by diagnostics and metadata.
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

/// Provenance retained for one winning property value.
///
/// `order` is the one-based declaration position within `layer`; zero is
/// reserved for the catalog's implicit default.  Keeping only this compact
/// pair avoids retaining selector strings, rule text, or frontend objects.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCascadeProvenance {
    layer: StyleCascadeLayer,
    order: u16,
}

impl StyleCascadeProvenance {
    /// Return provenance for the catalog's implicit default value.
    pub const fn default_value() -> Self {
        Self { layer: StyleCascadeLayer::Defaults, order: 0 }
    }

    /// Construct provenance for an authored declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when `order` is zero or exceeds the cascade bound.
    pub fn new(layer: StyleCascadeLayer, order: usize) -> Result<Self, StyleCascadeError> {
        if order == 0 || order > MAX_STYLE_CASCADE_DECLARATIONS {
            return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
        }
        let order = u16::try_from(order).map_err(|_| {
            StyleCascadeError::limit("style declaration order cannot be represented")
        })?;
        Ok(Self { layer, order })
    }

    /// Return the winning layer.
    pub const fn layer(self) -> StyleCascadeLayer {
        self.layer
    }

    /// Alias for [`Self::layer`] used by source-oriented callers.
    pub const fn source(self) -> StyleCascadeLayer {
        self.layer()
    }

    /// Return the one-based declaration order within the layer.
    pub const fn order(self) -> u16 {
        self.order
    }

    /// Return whether this is the implicit catalog default.
    pub const fn is_default(self) -> bool {
        self.order == 0 && matches!(self.layer, StyleCascadeLayer::Defaults)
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
}

impl StyleCascadeDeclaration {
    /// Construct an active declaration in one precedence layer.
    pub fn new(layer: StyleCascadeLayer, property: StylePropertyId, value: StyleValue) -> Self {
        Self { layer, property, value, active: true }
    }

    /// Construct a declaration whose value is admitted but not applied.
    pub fn conditional(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: StyleValue,
        active: bool,
    ) -> Self {
        Self { layer, property, value, active }
    }

    /// Return the declaration's precedence layer.
    pub const fn layer(&self) -> StyleCascadeLayer {
        self.layer
    }

    /// Return the stable property identity receiving this declaration.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed declaration value.
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return whether this declaration participates in resolution.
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
    pub fn declarations(&self) -> &[StyleCascadeDeclaration] {
        &self.declarations
    }

    /// Return the number of authored declarations.
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Return whether no authored declarations were submitted.
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }
}

/// One winning value and its bounded source provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeValue {
    value: StyleValue,
    provenance: StyleCascadeProvenance,
}

impl StyleCascadeValue {
    /// Return the winning typed value.
    pub const fn value(&self) -> &StyleValue {
        &self.value
    }

    /// Return the source that supplied the winning value.
    pub const fn provenance(&self) -> StyleCascadeProvenance {
        self.provenance
    }
}

/// One declaration carrying a typed value that may remain late-bound.
///
/// This is the shared cascade input for compiled utility values. Static
/// [`StyleValue`] declarations use [`StyleCascadeInput`] and are adapted to
/// this representation by the canonical resolver.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeTypedDeclaration {
    layer: StyleCascadeLayer,
    property: StylePropertyId,
    value: CompiledStyleValue,
    active: bool,
    token_provenance: Option<UtilityTokenProvenance>,
}

impl StyleCascadeTypedDeclaration {
    /// Construct an active typed declaration in one cascade layer.
    pub fn new(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
    ) -> Self {
        Self { layer, property, value, active: true, token_provenance: None }
    }

    /// Construct a typed declaration with an explicit active result.
    pub fn conditional(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
        active: bool,
    ) -> Self {
        Self { layer, property, value, active, token_provenance: None }
    }

    /// Construct an active typed declaration while retaining token metadata.
    pub fn with_token_provenance(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
        token_provenance: UtilityTokenProvenance,
    ) -> Self {
        Self { layer, property, value, active: true, token_provenance: Some(token_provenance) }
    }

    /// Return the declaration's precedence layer.
    pub const fn layer(&self) -> StyleCascadeLayer {
        self.layer
    }

    /// Return the canonical property identity.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed declaration value.
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return whether the declaration participates in resolution.
    pub const fn is_active(&self) -> bool {
        self.active
    }

    /// Return retained utility-token metadata, when applicable.
    pub const fn token_provenance(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance.as_ref()
    }
}

/// Bounded typed declarations and their runtime slots.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleCascadeTypedInput {
    declarations: Vec<StyleCascadeTypedDeclaration>,
    slots: Vec<StyleValueSlot>,
}

impl StyleCascadeTypedInput {
    /// Construct an empty typed cascade input.
    pub const fn new() -> Self {
        Self { declarations: Vec::new(), slots: Vec::new() }
    }

    /// Construct an input from bounded typed declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration count exceeds the cascade bound.
    pub fn from_declarations<I>(declarations: I) -> Result<Self, StyleCascadeError>
    where
        I: IntoIterator<Item = StyleCascadeTypedDeclaration>,
    {
        let mut input = Self::new();
        for declaration in declarations {
            input.push_declaration(declaration)?;
        }
        Ok(input)
    }

    /// Append an active typed declaration.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push(
        &mut self,
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
    ) -> Result<(), StyleCascadeError> {
        self.push_declaration(StyleCascadeTypedDeclaration::new(layer, property, value))
    }

    /// Append a typed declaration with an explicit active result.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push_conditional(
        &mut self,
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
        active: bool,
    ) -> Result<(), StyleCascadeError> {
        self.push_declaration(StyleCascadeTypedDeclaration::conditional(
            layer, property, value, active,
        ))
    }

    /// Append a preconstructed typed declaration.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the input is full.
    pub fn push_declaration(
        &mut self,
        declaration: StyleCascadeTypedDeclaration,
    ) -> Result<(), StyleCascadeError> {
        if self.declarations.len() >= MAX_STYLE_CASCADE_DECLARATIONS {
            return Err(StyleCascadeError::limit("style cascade declaration limit exceeded"));
        }
        self.declarations.push(declaration);
        Ok(())
    }

    /// Replace the bounded runtime slot table for this input.
    ///
    /// # Errors
    ///
    /// Returns a limit error when the slot table exceeds its hard bound.
    pub fn set_slots<I>(&mut self, slots: I) -> Result<(), StyleCascadeError>
    where
        I: IntoIterator<Item = StyleValueSlot>,
    {
        let mut retained = Vec::new();
        for slot in slots {
            if retained.len() >= MAX_STYLE_VALUE_SLOTS {
                return Err(StyleCascadeError::limit("style value slot limit exceeded"));
            }
            retained.push(slot);
        }
        self.slots = retained;
        Ok(())
    }

    /// Return declarations in submitted order.
    pub fn declarations(&self) -> &[StyleCascadeTypedDeclaration] {
        &self.declarations
    }

    /// Return runtime slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the number of typed declarations.
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Return whether no typed declarations were submitted.
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }
}

/// One winning typed value and its compact source metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeTypedValue {
    value: CompiledStyleValue,
    provenance: StyleCascadeProvenance,
    token_provenance: Option<UtilityTokenProvenance>,
}

impl StyleCascadeTypedValue {
    /// Return the winning typed value.
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return the winning layer and declaration order.
    pub const fn provenance(&self) -> StyleCascadeProvenance {
        self.provenance
    }

    /// Return utility-token metadata for a class winner, when applicable.
    pub const fn token_provenance(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance.as_ref()
    }

    /// Return token metadata as a source alias.
    pub const fn source(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance()
    }
}

/// Deterministic typed cascade values keyed by canonical property identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TypedComputedStyle {
    values: BTreeMap<StylePropertyId, StyleCascadeTypedValue>,
    slots: Vec<StyleValueSlot>,
}

impl TypedComputedStyle {
    /// Return a winning typed value by property identifier.
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleCascadeTypedValue> {
        self.values.get(&property)
    }

    /// Return a winning compiled value by property identifier.
    pub fn value(&self, property: StylePropertyId) -> Option<&CompiledStyleValue> {
        self.get(property).map(StyleCascadeTypedValue::value)
    }

    /// Return winning provenance by property identifier.
    pub fn provenance(&self, property: StylePropertyId) -> Option<StyleCascadeProvenance> {
        self.get(property).map(StyleCascadeTypedValue::provenance)
    }

    /// Return all winners in ascending canonical property order.
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleCascadeTypedValue> {
        &self.values
    }

    /// Iterate winners in ascending canonical property order.
    pub fn iter(&self) -> impl Iterator<Item = (&StylePropertyId, &StyleCascadeTypedValue)> {
        self.values.iter()
    }

    /// Return runtime slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the number of canonical properties retained.
    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// Return whether no canonical properties were retained.
    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }
}

/// Alias emphasizing that typed computed style is a cascade result.
pub type StyleCascadeTypedResult = TypedComputedStyle;

#[derive(Clone)]
struct CascadeCandidate<T, M> {
    layer: StyleCascadeLayer,
    property: StylePropertyId,
    value: T,
    active: bool,
    metadata: M,
    authored_order: usize,
}

struct CascadeWinner<T, M> {
    value: T,
    provenance: StyleCascadeProvenance,
    metadata: M,
}

fn resolve_candidates<T, M, F>(
    catalog: &StyleCatalog,
    candidates: &[CascadeCandidate<T, M>],
    initial: F,
) -> Result<BTreeMap<StylePropertyId, CascadeWinner<T, M>>, StyleCascadeError>
where
    T: Clone,
    M: Clone + Default,
    F: Fn(&StyleCatalogEntry) -> T,
{
    let mut values = catalog
        .entries()
        .iter()
        .map(|entry| {
            (
                entry.id(),
                CascadeWinner {
                    value: initial(entry),
                    provenance: StyleCascadeProvenance::default_value(),
                    metadata: M::default(),
                },
            )
        })
        .collect::<BTreeMap<_, _>>();
    for layer in StyleCascadeLayer::ALL {
        for candidate in candidates.iter().filter(|candidate| candidate.layer == layer) {
            if candidate.authored_order == 0
                || candidate.authored_order > MAX_STYLE_CASCADE_DECLARATIONS
            {
                return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
            }
            if candidate.active {
                values.insert(
                    candidate.property,
                    CascadeWinner {
                        value: candidate.value.clone(),
                        provenance: StyleCascadeProvenance::new(layer, candidate.authored_order)?,
                        metadata: candidate.metadata.clone(),
                    },
                );
            }
        }
    }
    Ok(values)
}

/// Deterministic computed style values keyed by canonical property identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ComputedStyle {
    values: BTreeMap<StylePropertyId, StyleCascadeValue>,
}

impl ComputedStyle {
    /// Return a winning value by stable property identifier.
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleCascadeValue> {
        self.values.get(&property)
    }

    /// Return a winning value by canonical namespace and property name.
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
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleCascadeValue> {
        &self.values
    }

    /// Iterate winning values in ascending canonical property order.
    pub fn iter(&self) -> impl Iterator<Item = (&StylePropertyId, &StyleCascadeValue)> {
        self.values.iter()
    }

    /// Return the number of retained canonical properties.
    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// Return whether no canonical properties were retained.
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
pub struct StyleCascade<'a> {
    catalog: &'a StyleCatalog,
}

impl<'a> StyleCascade<'a> {
    /// Construct a resolver over a validated canonical catalog.
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog }
    }

    /// Return the catalog used by this resolver.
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
            let properties = if entry.name() == "border-width" {
                border_width_longhands(self.catalog, declaration.property())?
            } else {
                vec![declaration.property()]
            };
            let authored_order = next_authored_order(&mut layer_orders, declaration.layer())?;
            for property in properties {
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
                    value: declaration.value().clone(),
                    active: declaration.is_active(),
                    metadata: (),
                    authored_order,
                });
            }
        }
        let values =
            resolve_candidates(self.catalog, &candidates, |entry| entry.initial_value().clone())?;
        Ok(ComputedStyle {
            values: values
                .into_iter()
                .map(|(property, winner)| {
                    (
                        property,
                        StyleCascadeValue { value: winner.value, provenance: winner.provenance },
                    )
                })
                .collect(),
        })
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
                        && is_border_width_longhand(self.catalog, candidate.property())
                });
            let properties = if entry.name() == "border-width"
                && !matches!(declaration.value(), CompiledStyleValue::Slot(_))
                && !compiler_emitted_edges
            {
                border_width_longhands(self.catalog, declaration.property())?
            } else {
                vec![declaration.property()]
            };
            for property in properties {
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

fn validate_compiled_value(
    entry: &StyleCatalogEntry,
    value: &CompiledStyleValue,
    slots: &[StyleValueSlot],
) -> Result<(), StyleCascadeError> {
    match value {
        CompiledStyleValue::Static(value) => entry
            .validate_value(value)
            .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string())),
        CompiledStyleValue::Length(length) => validate_compiled_length(entry, length),
        CompiledStyleValue::Slot(slot) => {
            if slot.property() != entry.id() || slot.value_type() != entry.value_type() {
                return Err(StyleCascadeError::invalid_value(
                    entry.name(),
                    "runtime slot schema does not match the property",
                ));
            }
            if slots.get(slot.index()) != Some(slot) {
                return Err(StyleCascadeError::invalid_value(
                    entry.name(),
                    "runtime slot is not present at its declared index",
                ));
            }
            Ok(())
        }
    }
}

fn validate_compiled_length(
    entry: &StyleCatalogEntry,
    length: &StyleLength,
) -> Result<(), StyleCascadeError> {
    let crate::StyleValueType::Length { max_fixed, max_percent, max_flex_weight } =
        entry.value_type()
    else {
        return Err(StyleCascadeError::invalid_value(
            entry.name(),
            "typed length does not match the property schema",
        ));
    };
    length
        .validate()
        .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string()))?;
    validate_length_schema(length, *max_fixed, *max_percent, *max_flex_weight)
        .map_err(|detail| StyleCascadeError::invalid_value(entry.name(), &detail))?;
    if !matches!(entry.value_policy(), crate::StyleCatalogValuePolicy::Registry)
        && length.layout_length().is_none()
    {
        return Err(StyleCascadeError::invalid_value(
            entry.name(),
            "this property only accepts canonical layout lengths",
        ));
    }
    if let Some(length) = length.layout_length() {
        entry
            .validate_value(&StyleValue::Length(length))
            .map_err(|error| StyleCascadeError::invalid_value(entry.name(), &error.to_string()))?;
    }
    Ok(())
}

fn validate_length_schema(
    length: &StyleLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), String> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Fixed(value)) if *value <= max_fixed => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Fixed(_)) => {
            Err("cell length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Percent(value)) if *value <= max_percent => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Percent(_)) => {
            Err("percentage exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Flex { grow, shrink })
            if *grow <= max_flex_weight && *shrink <= max_flex_weight =>
        {
            Ok(())
        }
        StyleLength::Layout(crate::LayoutLength::Flex { .. }) => {
            Err("fraction length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(crate::LayoutLength::Auto) => Ok(()),
        StyleLength::PixelLogical(value) if *value <= max_fixed => Ok(()),
        StyleLength::PixelLogical(_) => Err("logical pixels exceed the property schema".to_owned()),
        StyleLength::Viewport { basis_points, .. }
        | StyleLength::Container { basis_points, .. }
            if *basis_points <= max_percent =>
        {
            Ok(())
        }
        StyleLength::Viewport { .. } | StyleLength::Container { .. } => {
            Err("relative percentage exceeds the property schema".to_owned())
        }
        StyleLength::MinMax { minimum, maximum } => {
            validate_length_schema(minimum, max_fixed, max_percent, max_flex_weight)?;
            validate_length_schema(maximum, max_fixed, max_percent, max_flex_weight)
        }
    }
}

/// Resolve a cascade without retaining a resolver value.
///
/// # Errors
///
/// Returns the same bounded admission errors as [`StyleCascade::resolve`].
pub fn resolve_style_cascade(
    catalog: &StyleCatalog,
    input: &StyleCascadeInput,
) -> Result<ComputedStyle, StyleCascadeError> {
    StyleCascade::new(catalog).resolve(input)
}

fn border_width_longhands(
    catalog: &StyleCatalog,
    property: StylePropertyId,
) -> Result<Vec<StylePropertyId>, StyleCascadeError> {
    BORDER_WIDTH_LONGHANDS
        .iter()
        .map(|name| {
            catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                .ok_or_else(|| StyleCascadeError::unknown_property(property))
                .map(StyleCatalogEntry::id)
        })
        .collect()
}

fn is_border_width_longhand(catalog: &StyleCatalog, property: StylePropertyId) -> bool {
    catalog.get(property).is_some_and(|entry| BORDER_WIDTH_LONGHANDS.contains(&entry.name()))
}

fn ensure_source_declaration_bound(len: usize) -> Result<(), StyleCascadeError> {
    if len > MAX_STYLE_CASCADE_DECLARATIONS {
        Err(StyleCascadeError::limit("style cascade declaration limit exceeded"))
    } else {
        Ok(())
    }
}

fn next_authored_order(
    layer_orders: &mut [usize; StyleCascadeLayer::ALL.len()],
    layer: StyleCascadeLayer,
) -> Result<usize, StyleCascadeError> {
    let index = usize::from(layer.precedence());
    let order = layer_orders[index]
        .checked_add(1)
        .ok_or_else(|| StyleCascadeError::limit("style declaration order overflow"))?;
    if order > MAX_STYLE_CASCADE_DECLARATIONS {
        return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
    }
    layer_orders[index] = order;
    Ok(order)
}

/// Stable classification for cascade admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleCascadeErrorKind {
    /// A declaration names no canonical property.
    UnknownProperty,
    /// A declaration targets an explicit unsupported catalog boundary.
    UnsupportedProperty,
    /// A frontend attempted to author a runtime context-only property.
    ContextOnlyProperty,
    /// A declaration value does not satisfy the canonical catalog schema.
    InvalidValue,
    /// A declaration count or source order exceeds the hard bound.
    LimitExceeded,
}

/// Error returned when cascade declarations cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeError {
    kind: StyleCascadeErrorKind,
    message: String,
}

impl StyleCascadeError {
    fn new(kind: StyleCascadeErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn unknown_property(property: StylePropertyId) -> Self {
        Self::new(
            StyleCascadeErrorKind::UnknownProperty,
            format!("style property identifier {property} is not registered"),
        )
    }

    fn unsupported_property(name: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::UnsupportedProperty,
            format!("style property {name} is an unsupported catalog boundary"),
        )
    }

    fn context_only_property(name: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::ContextOnlyProperty,
            format!("style property {name} is supplied by runtime context"),
        )
    }

    fn invalid_value(name: &str, detail: &str) -> Self {
        Self::new(
            StyleCascadeErrorKind::InvalidValue,
            format!("style property {name} has an invalid cascade value: {detail}"),
        )
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleCascadeErrorKind::LimitExceeded, message)
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleCascadeErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleCascadeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleCascadeError {}
