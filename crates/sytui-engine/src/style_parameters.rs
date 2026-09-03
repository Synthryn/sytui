//! Runtime values for compiled style slots.
//!
//! A style program owns its parameter declarations.  Updates therefore carry
//! a program-scoped identity instead of a bare slot index, and can be applied
//! without returning to the tokenizer or typed compiler.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    sync::atomic::{AtomicU64, Ordering},
};

use crate::{
    CompiledStyleValue, StyleCatalog, StyleLength, StylePropertyId, StyleValue, StyleValueKind,
    StyleValueSlot, StyleValueSlotId, StyleValueType,
};

/// Maximum parameter declarations retained by one style program.
pub const MAX_STYLE_PARAMETER_DECLARATIONS: usize = crate::MAX_STYLE_VALUE_SLOTS;
/// Maximum updates accepted by one parameter batch.
pub const MAX_STYLE_PARAMETER_UPDATES: usize = crate::MAX_STYLE_VALUE_SLOTS;
/// Maximum UTF-8 bytes in one parameter name.
pub const MAX_STYLE_PARAMETER_NAME_BYTES: usize = crate::MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES;

static NEXT_STYLE_PROGRAM_ID: AtomicU64 = AtomicU64::new(1);

/// Stable owner identity for one compiled style program.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleProgramId(u64);

impl StyleProgramId {
    /// Construct an owner identity from a non-zero value.
    pub const fn new(value: u64) -> Option<Self> {
        if value == 0 { None } else { Some(Self(value)) }
    }

    /// Return the raw owner identity.
    pub const fn get(self) -> u64 {
        self.0
    }
}

/// Allocate a fresh program owner identity.
pub(crate) fn next_style_program_id() -> StyleProgramId {
    let id = NEXT_STYLE_PROGRAM_ID.fetch_add(1, Ordering::Relaxed);
    // Exhausting the process-local identity space is not a recoverable style
    // input error.  Keep zero reserved and make the practically unreachable
    // wraparound deterministic.
    StyleProgramId(if id == 0 { 1 } else { id })
}

/// Stable identity for one parameter in one program owner.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleParameterId {
    program: StyleProgramId,
    slot: StyleValueSlotId,
}

impl StyleParameterId {
    /// Construct a program-scoped parameter identity.
    pub const fn new(program: StyleProgramId, slot: StyleValueSlotId) -> Self {
        Self { program, slot }
    }

    /// Return the owning program.
    pub const fn program(self) -> StyleProgramId {
        self.program
    }

    /// Alias for [`Self::program`] used by owner-oriented callers.
    pub const fn owner(self) -> StyleProgramId {
        self.program()
    }

    /// Return the compiled slot identity.
    pub const fn slot(self) -> StyleValueSlotId {
        self.slot
    }

    /// Alias for [`Self::slot`].
    pub const fn slot_id(self) -> StyleValueSlotId {
        self.slot()
    }

    /// Return the zero-based slot index.
    pub const fn index(self) -> usize {
        self.slot.get()
    }
}

/// A value accepted by a runtime style parameter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleParameterValue {
    /// A canonical registry value.
    Static(StyleValue),
    /// A context-bearing typed length retained for the layout pass.
    Length(StyleLength),
}

impl StyleParameterValue {
    /// Return a canonical value when this parameter is layout-representable.
    pub const fn as_style_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Static(value) => Some(value),
            Self::Length(_) => None,
        }
    }

    /// Return a canonical value when this parameter is layout-representable.
    pub fn style_value(&self) -> Option<StyleValue> {
        match self {
            Self::Static(value) => Some(value.clone()),
            Self::Length(length) => length.layout_length().map(StyleValue::Length),
        }
    }

    /// Return the value's schema kind.
    pub const fn kind(&self) -> StyleValueKind {
        match self {
            Self::Static(value) => value.kind(),
            Self::Length(_) => StyleValueKind::Length,
        }
    }

    /// Return this value in the existing compiled-value representation.
    pub fn as_compiled_value(&self) -> CompiledStyleValue {
        match self {
            Self::Static(value) => CompiledStyleValue::Static(value.clone()),
            Self::Length(value) => CompiledStyleValue::Length(value.clone()),
        }
    }
}

impl From<StyleValue> for StyleParameterValue {
    fn from(value: StyleValue) -> Self {
        Self::Static(value)
    }
}

impl From<StyleLength> for StyleParameterValue {
    fn from(value: StyleLength) -> Self {
        Self::Length(value)
    }
}

/// One typed parameter declaration retained by a style program.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterDeclaration {
    id: StyleParameterId,
    name: String,
    value_type: StyleValueType,
    default: StyleParameterValue,
}

impl StyleParameterDeclaration {
    /// Construct a declaration with a typed default.
    ///
    /// # Errors
    ///
    /// Returns an error when the name or default is outside its schema.
    pub fn new<V>(
        id: StyleParameterId,
        name: impl Into<String>,
        value_type: StyleValueType,
        default: V,
    ) -> Result<Self, StyleParameterError>
    where
        V: Into<StyleParameterValue>,
    {
        let name = name.into();
        validate_parameter_name(&name)?;
        value_type.validate_schema().map_err(|error| {
            StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
        })?;
        let default = default.into();
        validate_value_type(&value_type, &default)?;
        Ok(Self { id, name, value_type, default })
    }

    /// Construct a declaration directly from a compiled slot.
    ///
    /// # Errors
    ///
    /// Returns an error when the slot expression or default is invalid.
    pub fn for_slot<V>(
        program: StyleProgramId,
        slot: &StyleValueSlot,
        default: V,
    ) -> Result<Self, StyleParameterError>
    where
        V: Into<StyleParameterValue>,
    {
        let name = slot.expression().name().to_owned();
        let value = default.into();
        validate_parameter_name(&name)?;
        validate_value_type(slot.value_type(), &value)?;
        Ok(Self {
            id: StyleParameterId::new(program, slot.id()),
            name,
            value_type: slot.value_type().clone(),
            default: value,
        })
    }

    /// Alias for [`Self::for_slot`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::for_slot`].
    pub fn from_slot<V>(
        program: StyleProgramId,
        slot: &StyleValueSlot,
        default: V,
    ) -> Result<Self, StyleParameterError>
    where
        V: Into<StyleParameterValue>,
    {
        Self::for_slot(program, slot, default)
    }

    /// Return the stable program-scoped identity.
    pub const fn id(&self) -> StyleParameterId {
        self.id
    }

    /// Return the compiled slot identity backing this declaration.
    pub const fn slot(&self) -> StyleValueSlotId {
        self.id.slot()
    }

    /// Alias for [`Self::id`] used by parameter-oriented callers.
    pub const fn parameter(&self) -> StyleParameterId {
        self.id()
    }

    /// Return the stable parameter name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the complete value schema and its bounds.
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Alias emphasizing that schema bounds are the parameter bounds.
    pub const fn bounds(&self) -> &StyleValueType {
        self.value_type()
    }

    /// Alias for [`Self::value_type`].
    pub const fn schema(&self) -> &StyleValueType {
        self.value_type()
    }

    /// Return the declared default value.
    pub const fn default_value(&self) -> &StyleParameterValue {
        &self.default
    }

    /// Alias for [`Self::default_value`].
    pub const fn default(&self) -> &StyleParameterValue {
        self.default_value()
    }
}

/// One update in a transactional parameter batch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterUpdate {
    id: StyleParameterId,
    value: StyleParameterValue,
}

impl StyleParameterUpdate {
    /// Construct one typed update.
    pub fn new<V>(id: StyleParameterId, value: V) -> Self
    where
        V: Into<StyleParameterValue>,
    {
        Self { id, value: value.into() }
    }

    /// Return the target parameter identity.
    pub const fn id(&self) -> StyleParameterId {
        self.id
    }

    /// Alias for [`Self::id`] used by parameter-oriented callers.
    pub const fn parameter(&self) -> StyleParameterId {
        self.id()
    }

    /// Return the replacement value.
    pub const fn value(&self) -> &StyleParameterValue {
        &self.value
    }
}

/// Bounded, duplicate-free parameter updates.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleParameterBatch {
    updates: Vec<StyleParameterUpdate>,
}

impl StyleParameterBatch {
    /// Construct a validated batch from updates.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is too large or targets one parameter
    /// more than once.
    pub fn new<I>(updates: I) -> Result<Self, StyleParameterError>
    where
        I: IntoIterator<Item = StyleParameterUpdate>,
    {
        let mut batch = Self::default();
        for update in updates {
            batch.push(update)?;
        }
        Ok(batch)
    }

    /// Alias for [`Self::new`] using update-oriented terminology.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::new`].
    pub fn from_updates<I>(updates: I) -> Result<Self, StyleParameterError>
    where
        I: IntoIterator<Item = StyleParameterUpdate>,
    {
        Self::new(updates)
    }

    /// Construct an empty batch.
    pub const fn empty() -> Self {
        Self { updates: Vec::new() }
    }

    /// Append one update while preserving source order.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is full or contains a duplicate ID.
    pub fn push(&mut self, update: StyleParameterUpdate) -> Result<(), StyleParameterError> {
        if self.updates.len() >= MAX_STYLE_PARAMETER_UPDATES {
            return Err(StyleParameterError::limit("style parameter update limit exceeded"));
        }
        if self.updates.iter().any(|current| current.id == update.id) {
            return Err(StyleParameterError::duplicate_update(update.id));
        }
        self.updates.push(update);
        Ok(())
    }

    /// Return updates in submitted order.
    pub fn updates(&self) -> &[StyleParameterUpdate] {
        &self.updates
    }

    /// Return the update count.
    pub fn len(&self) -> usize {
        self.updates.len()
    }

    /// Return whether no updates were submitted.
    pub fn is_empty(&self) -> bool {
        self.updates.is_empty()
    }
}

/// Parameter changes committed by one update batch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterInvalidation {
    generation: u64,
    parameters: Vec<StyleParameterId>,
    properties: Vec<StylePropertyId>,
}

impl StyleParameterInvalidation {
    fn empty(generation: u64) -> Self {
        Self { generation, parameters: Vec::new(), properties: Vec::new() }
    }

    fn new(
        generation: u64,
        parameters: Vec<StyleParameterId>,
        properties: BTreeSet<StylePropertyId>,
    ) -> Self {
        Self { generation, parameters, properties: properties.into_iter().collect() }
    }

    /// Return the parameter generation after the batch.
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return changed parameter identities.
    pub fn parameters(&self) -> &[StyleParameterId] {
        &self.parameters
    }

    /// Alias for [`Self::parameters`].
    pub fn changed_parameters(&self) -> &[StyleParameterId] {
        self.parameters()
    }

    /// Return computed properties whose winning slot changed.
    pub fn properties(&self) -> &[StylePropertyId] {
        &self.properties
    }

    /// Alias for [`Self::properties`].
    pub fn affected_properties(&self) -> &[StylePropertyId] {
        self.properties()
    }

    /// Alias for [`Self::properties`] used by invalidation consumers.
    pub fn invalidated_properties(&self) -> &[StylePropertyId] {
        self.properties()
    }

    /// Return whether no winning computed property was affected.
    pub fn is_empty(&self) -> bool {
        self.properties.is_empty()
    }
}

/// Stable classification for parameter declaration/update failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleParameterErrorKind {
    /// A parameter identity belongs to another program.
    ProgramMismatch,
    /// A parameter identity is not declared by the owner.
    UnknownParameter,
    /// A declaration name is malformed or oversized.
    InvalidName,
    /// A value does not satisfy its declared type or bounds.
    InvalidValue,
    /// A declaration identity was registered more than once.
    DuplicateDeclaration,
    /// An update targets one parameter more than once.
    DuplicateUpdate,
    /// A bounded parameter collection is full.
    LimitExceeded,
    /// The parameter generation cannot advance.
    GenerationExhausted,
}

/// Error returned when parameter declarations or updates are rejected.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterError {
    kind: StyleParameterErrorKind,
    message: String,
}

impl StyleParameterError {
    fn new(kind: StyleParameterErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(crate) fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleParameterErrorKind::LimitExceeded, message)
    }

    fn duplicate_update(id: StyleParameterId) -> Self {
        Self::new(
            StyleParameterErrorKind::DuplicateUpdate,
            format!("style parameter update targets {id:?} more than once"),
        )
    }

    fn unknown(id: StyleParameterId) -> Self {
        Self::new(
            StyleParameterErrorKind::UnknownParameter,
            format!("style parameter {id:?} is not declared"),
        )
    }

    pub(crate) fn unknown_name(name: &str) -> Self {
        Self::new(
            StyleParameterErrorKind::UnknownParameter,
            format!("style parameter {name:?} is not declared"),
        )
    }

    pub(crate) fn unknown_program(program: StyleProgramId) -> Self {
        Self::new(
            StyleParameterErrorKind::UnknownParameter,
            format!("style program {program:?} is not resident"),
        )
    }

    fn mismatch(id: StyleParameterId) -> Self {
        Self::new(
            StyleParameterErrorKind::ProgramMismatch,
            format!("style parameter {id:?} belongs to another program"),
        )
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleParameterErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleParameterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleParameterError {}

/// Program-owned parameter declarations, values, and reverse dependencies.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterStore {
    program: StyleProgramId,
    declarations: Vec<StyleParameterDeclaration>,
    values: BTreeMap<StyleParameterId, StyleParameterValue>,
    by_name: BTreeMap<String, Vec<StyleParameterId>>,
    reverse: BTreeMap<StyleParameterId, BTreeSet<StylePropertyId>>,
    winners: BTreeMap<StylePropertyId, StyleParameterId>,
    generation: u64,
}

impl StyleParameterStore {
    /// Construct an empty store owned by `program`.
    pub fn new(program: StyleProgramId) -> Self {
        Self {
            program,
            declarations: Vec::new(),
            values: BTreeMap::new(),
            by_name: BTreeMap::new(),
            reverse: BTreeMap::new(),
            winners: BTreeMap::new(),
            generation: 0,
        }
    }

    /// Build declarations from one typed compilation and its computed
    /// defaults.
    #[must_use]
    pub fn from_compilation(
        program: StyleProgramId,
        catalog: &StyleCatalog,
        compilation: &crate::StyleValueCompilation,
        computed: &crate::StyleComputedStyle,
    ) -> Self {
        parameters_for_program(program, catalog, compilation, computed)
    }

    /// Return the owning program identity.
    pub const fn program(&self) -> StyleProgramId {
        self.program
    }

    /// Alias for [`Self::program`].
    pub const fn owner(&self) -> StyleProgramId {
        self.program()
    }

    /// Return the current parameter generation.
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return declarations in stable slot order.
    pub fn declarations(&self) -> &[StyleParameterDeclaration] {
        &self.declarations
    }

    /// Return current parameter values in stable identity order.
    pub fn values(&self) -> &BTreeMap<StyleParameterId, StyleParameterValue> {
        &self.values
    }

    /// Return the declaration count.
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Return whether no parameters are declared.
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }

    /// Return the declared parameter for an identity.
    pub fn declaration(&self, id: StyleParameterId) -> Option<&StyleParameterDeclaration> {
        self.declarations.iter().find(|declaration| declaration.id == id)
    }

    /// Return the current value for an identity.
    pub fn value(&self, id: StyleParameterId) -> Option<&StyleParameterValue> {
        self.values.get(&id)
    }

    /// Alias for [`Self::value`].
    pub fn get(&self, id: StyleParameterId) -> Option<&StyleParameterValue> {
        self.value(id)
    }

    /// Return the first parameter identity with this name.
    pub fn parameter_id(&self, name: &str) -> Option<StyleParameterId> {
        self.by_name.get(name).and_then(|ids| ids.first().copied())
    }

    /// Return parameter identities with this name.
    pub fn parameter_ids(&self, name: &str) -> &[StyleParameterId] {
        self.by_name.get(name).map_or(&[], Vec::as_slice)
    }

    /// Return computed properties that use this parameter as their winner.
    pub fn dependents(&self, id: StyleParameterId) -> Vec<StylePropertyId> {
        self.reverse
            .get(&id)
            .map_or_else(Vec::new, |properties| properties.iter().copied().collect())
    }

    /// Return the winning parameter for one computed property.
    pub fn parameter_for_property(&self, property: StylePropertyId) -> Option<StyleParameterId> {
        self.winners.get(&property).copied()
    }

    /// Declare one parameter before runtime updates are accepted.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration belongs to another program,
    /// duplicates an identity, or exceeds the declaration bound.
    pub fn declare(
        &mut self,
        declaration: StyleParameterDeclaration,
    ) -> Result<(), StyleParameterError> {
        if declaration.id.program() != self.program {
            return Err(StyleParameterError::mismatch(declaration.id));
        }
        if self.declarations.len() >= MAX_STYLE_PARAMETER_DECLARATIONS {
            return Err(StyleParameterError::limit("style parameter declaration limit exceeded"));
        }
        if self.values.contains_key(&declaration.id) {
            return Err(StyleParameterError::new(
                StyleParameterErrorKind::DuplicateDeclaration,
                format!("style parameter {:?} is declared more than once", declaration.id),
            ));
        }
        validate_value_type(&declaration.value_type, &declaration.default)?;
        self.by_name.entry(declaration.name.clone()).or_default().push(declaration.id);
        self.values.insert(declaration.id, declaration.default.clone());
        self.declarations.push(declaration);
        Ok(())
    }

    /// Record a winning property reverse dependency for one parameter.
    ///
    /// The compiler calls this only for the final declaration for a property;
    /// lower-precedence slots therefore do not invalidate computed output.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity belongs to another program or is
    /// not declared by this store.
    pub fn add_dependency(
        &mut self,
        id: StyleParameterId,
        property: StylePropertyId,
    ) -> Result<(), StyleParameterError> {
        if id.program() != self.program {
            return Err(StyleParameterError::mismatch(id));
        }
        if !self.values.contains_key(&id) {
            return Err(StyleParameterError::unknown(id));
        }
        self.reverse.entry(id).or_default().insert(property);
        if let Some(previous) = self.winners.insert(property, id) {
            if previous != id {
                if let Some(properties) = self.reverse.get_mut(&previous) {
                    properties.remove(&property);
                }
            }
        }
        Ok(())
    }

    /// Apply a validated batch atomically.
    ///
    /// All identities, schemas, bounds, and generation arithmetic are checked
    /// before any current value changes.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is unknown, belongs to another
    /// program, or receives a value outside its schema.
    pub fn update_batch(
        &mut self,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleParameterError> {
        let mut changed = Vec::new();
        for update in batch.updates() {
            if update.id.program() != self.program {
                return Err(StyleParameterError::mismatch(update.id));
            }
            let declaration = self
                .declaration(update.id)
                .ok_or_else(|| StyleParameterError::unknown(update.id))?;
            validate_value_type(&declaration.value_type, &update.value)?;
            if self.values.get(&update.id) != Some(&update.value) {
                changed.push(update.id);
            }
        }
        if changed.is_empty() {
            return Ok(StyleParameterInvalidation::empty(self.generation));
        }
        let generation = self.generation.checked_add(1).ok_or_else(|| {
            StyleParameterError::new(
                StyleParameterErrorKind::GenerationExhausted,
                "style parameter generation is exhausted",
            )
        })?;
        for update in batch.updates() {
            if changed.contains(&update.id) {
                self.values.insert(update.id, update.value.clone());
            }
        }
        self.generation = generation;
        let properties = changed
            .iter()
            .flat_map(|id| self.reverse.get(id).into_iter().flatten().copied())
            .collect();
        Ok(StyleParameterInvalidation::new(generation, changed, properties))
    }

    /// Alias for [`Self::update_batch`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update_batch`].
    pub fn apply(
        &mut self,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleParameterError> {
        self.update_batch(batch)
    }

    /// Apply one update atomically.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update_batch`].
    pub fn update<V>(
        &mut self,
        id: StyleParameterId,
        value: V,
    ) -> Result<StyleParameterInvalidation, StyleParameterError>
    where
        V: Into<StyleParameterValue>,
    {
        let batch = StyleParameterBatch::new([StyleParameterUpdate::new(id, value)])?;
        self.update_batch(&batch)
    }

    /// Apply a named update to every slot sharing that parameter name.
    ///
    /// # Errors
    ///
    /// Returns an error when the name is unknown or any matching declaration
    /// rejects the value.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The owned value is cloned once for every slot sharing a parameter name."
    )]
    pub fn update_named<V>(
        &mut self,
        name: &str,
        value: V,
    ) -> Result<StyleParameterInvalidation, StyleParameterError>
    where
        V: Into<StyleParameterValue> + Clone,
    {
        let ids = self
            .by_name
            .get(name)
            .ok_or_else(|| {
                StyleParameterError::new(
                    StyleParameterErrorKind::UnknownParameter,
                    format!("style parameter {name:?} is not declared"),
                )
            })?
            .clone();
        let batch = StyleParameterBatch::new(
            ids.into_iter().map(|id| StyleParameterUpdate::new(id, value.clone())),
        )?;
        self.update_batch(&batch)
    }

    /// Restore all declarations to their defaults atomically.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update_batch`].
    pub fn reset(&mut self) -> Result<StyleParameterInvalidation, StyleParameterError> {
        let updates = self.declarations.iter().map(|declaration| {
            StyleParameterUpdate::new(declaration.id, declaration.default.clone())
        });
        let batch = StyleParameterBatch::new(updates)?;
        self.update_batch(&batch)
    }
}

fn validate_parameter_name(name: &str) -> Result<(), StyleParameterError> {
    if name.is_empty() || name.len() > MAX_STYLE_PARAMETER_NAME_BYTES {
        return Err(StyleParameterError::new(
            StyleParameterErrorKind::InvalidName,
            format!(
                "style parameter name is empty or exceeds {MAX_STYLE_PARAMETER_NAME_BYTES} bytes"
            ),
        ));
    }
    if name
        .chars()
        .any(|character| character.is_whitespace() || character.is_control() || character == ':')
    {
        return Err(StyleParameterError::new(
            StyleParameterErrorKind::InvalidName,
            "style parameter name contains whitespace, a control character, or ':'",
        ));
    }
    Ok(())
}

fn validate_value_type(
    schema: &StyleValueType,
    value: &StyleParameterValue,
) -> Result<(), StyleParameterError> {
    match value {
        StyleParameterValue::Static(value) => schema.validate_value(value).map_err(|error| {
            StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
        }),
        StyleParameterValue::Length(value) => {
            let StyleValueType::Length { max_fixed, max_percent, max_flex_weight } = schema else {
                return Err(StyleParameterError::new(
                    StyleParameterErrorKind::InvalidValue,
                    "style parameter length does not match its schema",
                ));
            };
            value.validate().map_err(|error| {
                StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
            })?;
            validate_length_schema(value, *max_fixed, *max_percent, *max_flex_weight)
        }
    }
}

fn validate_length_schema(
    length: &StyleLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), StyleParameterError> {
    match length {
        StyleLength::Layout(crate::LayoutLength::Fixed(value)) if *value <= max_fixed => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Fixed(_)) => {
            invalid_length("cell length exceeds the parameter schema")
        }
        StyleLength::Layout(crate::LayoutLength::Percent(value)) if *value <= max_percent => Ok(()),
        StyleLength::Layout(crate::LayoutLength::Percent(_)) => {
            invalid_length("percentage exceeds the parameter schema")
        }
        StyleLength::Layout(crate::LayoutLength::Flex { grow, shrink })
            if *grow <= max_flex_weight && *shrink <= max_flex_weight =>
        {
            Ok(())
        }
        StyleLength::Layout(crate::LayoutLength::Flex { .. }) => {
            invalid_length("fraction length exceeds the parameter schema")
        }
        StyleLength::Layout(crate::LayoutLength::Auto) => Ok(()),
        StyleLength::PixelLogical(value) if *value <= max_fixed => Ok(()),
        StyleLength::PixelLogical(_) => {
            invalid_length("logical pixels exceed the parameter schema")
        }
        StyleLength::Viewport { basis_points, .. }
        | StyleLength::Container { basis_points, .. }
            if *basis_points <= max_percent =>
        {
            Ok(())
        }
        StyleLength::Viewport { .. } | StyleLength::Container { .. } => {
            invalid_length("relative percentage exceeds the parameter schema")
        }
        StyleLength::MinMax { minimum, maximum } => {
            validate_length_schema(minimum, max_fixed, max_percent, max_flex_weight)?;
            validate_length_schema(maximum, max_fixed, max_percent, max_flex_weight)
        }
    }
}

fn invalid_length(message: &str) -> Result<(), StyleParameterError> {
    Err(StyleParameterError::new(StyleParameterErrorKind::InvalidValue, message))
}

impl StyleParameterValue {
    /// Return a static value when one can be adapted from this parameter.
    pub(crate) fn into_style_value(self) -> Option<StyleValue> {
        match self {
            Self::Static(value) => Some(value),
            Self::Length(length) => length.layout_length().map(StyleValue::Length),
        }
    }
}

/// Construct program-owned declarations from compiled slots and computed
/// defaults. The compiler only supplies values already admitted by the
/// catalog, so this boundary is infallible after typed compilation.
pub(crate) fn parameters_for_program(
    program: StyleProgramId,
    catalog: &StyleCatalog,
    compilation: &crate::StyleValueCompilation,
    computed: &crate::StyleComputedStyle,
) -> StyleParameterStore {
    let mut store = StyleParameterStore::new(program);
    for slot in compilation.slots() {
        let default = computed
            .value(slot.property())
            .cloned()
            .map(StyleParameterValue::Static)
            .or_else(|| {
                catalog
                    .get(slot.property())
                    .map(|entry| StyleParameterValue::Static(entry.initial_value().clone()))
            })
            .unwrap_or(StyleParameterValue::Static(StyleValue::Boolean(false)));
        let Ok(declaration) = StyleParameterDeclaration::for_slot(program, slot, default) else {
            continue;
        };
        let _ = store.declare(declaration);
    }
    let mut winners = BTreeMap::new();
    for declaration in compilation.declarations() {
        if let crate::CompiledStyleValue::Slot(slot) = declaration.value() {
            winners.insert(declaration.property(), Some(StyleParameterId::new(program, slot.id())));
        } else {
            winners.insert(declaration.property(), None);
        }
    }
    store.reverse.clear();
    store.winners.clear();
    for (property, id) in winners {
        let Some(id) = id else { continue };
        store.reverse.entry(id).or_default().insert(property);
        store.winners.insert(property, id);
    }
    store
}
