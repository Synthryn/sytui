use super::{
    BTreeMap, CompiledStyleValue, MAX_STYLE_CASCADE_DECLARATIONS, MAX_STYLE_VALUE_SLOTS,
    StyleCascadeError, StyleCascadeLayer, StyleCascadePriority, StyleCascadeProvenance,
    StylePropertyId, StyleValueSlot, UtilityTokenProvenance,
};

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
    priority: StyleCascadePriority,
}

impl StyleCascadeTypedDeclaration {
    /// Construct an active typed declaration in one cascade layer.
    #[must_use]
    pub fn new(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
    ) -> Self {
        Self {
            layer,
            property,
            value,
            active: true,
            token_provenance: None,
            priority: StyleCascadePriority::default(),
        }
    }

    /// Construct a typed declaration with an explicit active result.
    #[must_use]
    pub fn conditional(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
        active: bool,
    ) -> Self {
        Self {
            layer,
            property,
            value,
            active,
            token_provenance: None,
            priority: StyleCascadePriority::default(),
        }
    }

    /// Construct an active typed declaration while retaining token metadata.
    #[must_use]
    pub fn with_token_provenance(
        layer: StyleCascadeLayer,
        property: StylePropertyId,
        value: CompiledStyleValue,
        token_provenance: UtilityTokenProvenance,
    ) -> Self {
        Self {
            layer,
            property,
            value,
            active: true,
            token_provenance: Some(token_provenance),
            priority: StyleCascadePriority::default(),
        }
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

    /// Return the canonical property identity.
    #[must_use]
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed declaration value.
    #[must_use]
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return whether the declaration participates in resolution.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.active
    }

    /// Return retained utility-token metadata, when applicable.
    #[must_use]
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
    #[must_use]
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
    #[must_use]
    pub fn declarations(&self) -> &[StyleCascadeTypedDeclaration] {
        &self.declarations
    }

    /// Return runtime slots in stable allocation order.
    #[must_use]
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the number of typed declarations.
    #[must_use]
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Return whether no typed declarations were submitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }
}

/// One winning typed value and its compact source metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleCascadeTypedValue {
    pub(super) value: CompiledStyleValue,
    pub(super) provenance: StyleCascadeProvenance,
    pub(super) token_provenance: Option<UtilityTokenProvenance>,
    pub(super) priority: StyleCascadePriority,
}

impl StyleCascadeTypedValue {
    /// Return the winning typed value.
    #[must_use]
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return the winning declaration's priority metadata.
    #[must_use]
    pub const fn priority(&self) -> StyleCascadePriority {
        self.priority
    }

    /// Return the winning layer and declaration order.
    #[must_use]
    pub const fn provenance(&self) -> StyleCascadeProvenance {
        self.provenance
    }

    /// Return utility-token metadata for a class winner, when applicable.
    #[must_use]
    pub const fn token_provenance(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance.as_ref()
    }

    /// Return token metadata as a source alias.
    #[must_use]
    pub const fn source(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance()
    }
}

/// Deterministic typed cascade values keyed by canonical property identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TypedComputedStyle {
    pub(super) values: BTreeMap<StylePropertyId, StyleCascadeTypedValue>,
    pub(super) slots: Vec<StyleValueSlot>,
}

impl TypedComputedStyle {
    /// Return a winning typed value by property identifier.
    #[must_use]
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
    #[must_use]
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleCascadeTypedValue> {
        &self.values
    }

    /// Iterate winners in ascending canonical property order.
    pub fn iter(&self) -> impl Iterator<Item = (&StylePropertyId, &StyleCascadeTypedValue)> {
        self.values.iter()
    }

    /// Return runtime slots in stable allocation order.
    #[must_use]
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the number of canonical properties retained.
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

/// Alias emphasizing that typed computed style is a cascade result.
pub type StyleCascadeTypedResult = TypedComputedStyle;
