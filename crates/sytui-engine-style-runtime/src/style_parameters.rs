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
    StyleCatalog, StylePropertyId, StyleValue, StyleValueSlot, StyleValueSlotId, StyleValueType,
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
    #[must_use]
    pub const fn new(value: u64) -> Option<Self> {
        if value == 0 { None } else { Some(Self(value)) }
    }

    /// Return the raw owner identity.
    #[must_use]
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
    pub(crate) const fn new(program: StyleProgramId, slot: StyleValueSlotId) -> Self {
        Self { program, slot }
    }

    /// Return the owning program.
    #[must_use]
    pub const fn program(self) -> StyleProgramId {
        self.program
    }

    /// Encode this identity for the canonical native mutation boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity cannot satisfy the protocol's
    /// lifetime bounds.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn to_protocol(self) -> Result<sytui_protocol::StyleParameterId, StyleParameterError> {
        sytui_protocol::StyleParameterId::new(
            self.program.get(),
            self.slot.owner(),
            self.slot.generation(),
            u32::try_from(self.slot.get()).map_err(|_| {
                StyleParameterError::new(
                    StyleParameterErrorKind::InvalidValue,
                    "style slot index exceeds the protocol representation",
                )
            })?,
        )
        .map_err(|error| {
            StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
        })
    }

    /// Decode one canonical native parameter identity.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is zero, out of bounds, or belongs
    /// to an unrepresentable slot.
    pub(crate) fn from_protocol(
        value: sytui_protocol::StyleParameterId,
    ) -> Result<Self, StyleParameterError> {
        let program = StyleProgramId::new(value.program()).ok_or_else(|| {
            StyleParameterError::new(
                StyleParameterErrorKind::ProgramMismatch,
                "style program identity must be non-zero",
            )
        })?;
        let slot = StyleValueSlotId::from_parts(
            value.slot_owner(),
            value.slot_generation(),
            value.slot_index(),
        )
        .ok_or_else(|| {
            StyleParameterError::new(
                StyleParameterErrorKind::InvalidValue,
                "style slot identity is outside its bound",
            )
        })?;
        Ok(Self::new(program, slot))
    }
}

pub(crate) fn style_value_to_protocol(
    value: &StyleValue,
) -> Result<sytui_protocol::StyleParameterValue, StyleParameterError> {
    use sytui_protocol::{
        BoundedBytes, BoundedText, MAX_STYLE_PARAMETER_VALUE_BYTES, StyleParameterLength,
        StyleParameterSemanticColor, StyleParameterValue,
    };
    let text = |value: &str| {
        BoundedText::try_from_str(value, MAX_STYLE_PARAMETER_VALUE_BYTES).map_err(|error| {
            StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
        })
    };
    let value = match value {
        StyleValue::Gradient(_) | StyleValue::Shadow(_) => {
            return Err(StyleParameterError::new(
                StyleParameterErrorKind::InvalidValue,
                "rich styles have no dynamic parameter carrier",
            ));
        }
        StyleValue::Boolean(value) => StyleParameterValue::Bool(*value),
        StyleValue::Integer(value) => StyleParameterValue::Integer(*value),
        StyleValue::FixedPoint { raw, scale } => {
            StyleParameterValue::FixedPoint { raw: *raw, scale: *scale }
        }
        StyleValue::Fraction { numerator, denominator } => {
            StyleParameterValue::Fraction { numerator: *numerator, denominator: *denominator }
        }
        StyleValue::Length(value) => {
            let value = match value {
                crate::LayoutLength::Auto => StyleParameterLength::Auto,
                crate::LayoutLength::Fixed(value) => StyleParameterLength::Fixed(*value),
                crate::LayoutLength::Percent(value) => StyleParameterLength::Percent(*value),
                crate::LayoutLength::Flex { grow, shrink } => {
                    StyleParameterLength::Flex { grow: *grow, shrink: *shrink }
                }
            };
            StyleParameterValue::Length(value)
        }
        StyleValue::Color(value) => StyleParameterValue::Color {
            red: value.red,
            green: value.green,
            blue: value.blue,
            alpha: value.alpha,
        },
        StyleValue::SemanticColor(crate::StyleSemanticColor::Ansi16(index)) => {
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Ansi16(*index))
        }
        StyleValue::SemanticColor(crate::StyleSemanticColor::Ansi256(index)) => {
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Ansi256(*index))
        }
        StyleValue::SemanticColor(crate::StyleSemanticColor::TerminalDefault) => {
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::TerminalDefault)
        }
        StyleValue::SemanticColor(crate::StyleSemanticColor::Token(value)) => {
            StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(text(value)?))
        }
        StyleValue::Text(value) => StyleParameterValue::Text(text(value)?),
        StyleValue::Bytes(value) => StyleParameterValue::Bytes(
            BoundedBytes::try_from_slice(value, MAX_STYLE_PARAMETER_VALUE_BYTES).map_err(
                |error| {
                    StyleParameterError::new(
                        StyleParameterErrorKind::InvalidValue,
                        error.to_string(),
                    )
                },
            )?,
        ),
        StyleValue::Enum(value) => StyleParameterValue::Enum(text(value)?),
    };
    value.validate().map_err(|error| {
        StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
    })?;
    Ok(value)
}

pub(crate) fn style_value_from_protocol(
    value: &sytui_protocol::StyleParameterValue,
) -> Result<StyleValue, StyleParameterError> {
    use sytui_protocol::{StyleParameterLength, StyleParameterSemanticColor, StyleParameterValue};
    value.validate().map_err(|error| {
        StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
    })?;
    Ok(match value {
        StyleParameterValue::Bool(value) => StyleValue::Boolean(*value),
        StyleParameterValue::Integer(value) => StyleValue::Integer(*value),
        StyleParameterValue::FixedPoint { raw, scale } => StyleValue::fixed_point(*raw, *scale),
        StyleParameterValue::Fraction { numerator, denominator } => {
            StyleValue::fraction(*numerator, *denominator)
        }
        StyleParameterValue::Length(value) => StyleValue::Length(match value {
            StyleParameterLength::Auto => crate::LayoutLength::Auto,
            StyleParameterLength::Fixed(value) => crate::LayoutLength::Fixed(*value),
            StyleParameterLength::Percent(value) => crate::LayoutLength::Percent(*value),
            StyleParameterLength::Flex { grow, shrink } => {
                crate::LayoutLength::Flex { grow: *grow, shrink: *shrink }
            }
        }),
        StyleParameterValue::Color { red, green, blue, alpha } => {
            StyleValue::Color(crate::PaintColor::rgba(*red, *green, *blue, *alpha))
        }
        StyleParameterValue::SemanticColor(value) => StyleValue::SemanticColor(match value {
            StyleParameterSemanticColor::TerminalDefault => {
                crate::StyleSemanticColor::TerminalDefault
            }
            StyleParameterSemanticColor::Ansi16(index) => crate::StyleSemanticColor::Ansi16(*index),
            StyleParameterSemanticColor::Ansi256(index) => {
                crate::StyleSemanticColor::Ansi256(*index)
            }
            StyleParameterSemanticColor::Token(value) => {
                crate::StyleSemanticColor::token(value.as_str()).map_err(|error| {
                    StyleParameterError::new(
                        StyleParameterErrorKind::InvalidValue,
                        error.to_string(),
                    )
                })?
            }
        }),
        StyleParameterValue::Text(value) => StyleValue::text(value.as_str()),
        StyleParameterValue::Bytes(value) => StyleValue::bytes(value.as_slice().to_vec()),
        StyleParameterValue::Enum(value) => StyleValue::enum_member(value.as_str()),
    })
}

/// One typed parameter declaration retained by a style program.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StyleParameterDeclaration {
    id: StyleParameterId,
    name: String,
    value_type: StyleValueType,
    default: StyleValue,
}

impl StyleParameterDeclaration {
    /// Construct a declaration directly from a compiled slot.
    ///
    /// # Errors
    ///
    /// Returns an error when the slot expression or default is invalid.
    pub(crate) fn for_slot<V>(
        program: StyleProgramId,
        slot: &StyleValueSlot,
        default: V,
    ) -> Result<Self, StyleParameterError>
    where
        V: Into<StyleValue>,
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

    /// Return the stable parameter name.
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    /// Return the complete value schema and its bounds.
    pub(crate) const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the declared default value.
    pub(crate) const fn default_value(&self) -> &StyleValue {
        &self.default
    }
}

/// One update in a transactional parameter batch.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleParameterUpdate {
    id: StyleParameterId,
    value: StyleValue,
}

impl StyleParameterUpdate {
    /// Construct one typed update.
    pub fn new<V>(id: StyleParameterId, value: V) -> Self
    where
        V: Into<StyleValue>,
    {
        Self { id, value: value.into() }
    }

    /// Return the target parameter identity.
    #[must_use]
    pub const fn id(&self) -> StyleParameterId {
        self.id
    }

    /// Return the replacement value.
    #[must_use]
    pub const fn value(&self) -> &StyleValue {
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

    /// Construct an empty batch.
    #[must_use]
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
    #[must_use]
    pub fn updates(&self) -> &[StyleParameterUpdate] {
        &self.updates
    }

    /// Return the update count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.updates.len()
    }

    /// Return whether no updates were submitted.
    #[must_use]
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
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return changed parameter identities.
    #[must_use]
    pub fn parameters(&self) -> &[StyleParameterId] {
        &self.parameters
    }

    /// Return computed properties whose winning slot changed.
    #[must_use]
    pub fn properties(&self) -> &[StylePropertyId] {
        &self.properties
    }

    /// Return whether no winning computed property was affected.
    #[must_use]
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

    pub(crate) fn unknown(id: StyleParameterId) -> Self {
        Self::new(
            StyleParameterErrorKind::UnknownParameter,
            format!("style parameter {id:?} is not declared"),
        )
    }

    pub(crate) fn unknown_program(program: StyleProgramId) -> Self {
        Self::new(
            StyleParameterErrorKind::UnknownParameter,
            format!("style program {program:?} is not resident"),
        )
    }

    pub(crate) fn mismatch(id: StyleParameterId) -> Self {
        Self::new(
            StyleParameterErrorKind::ProgramMismatch,
            format!("style parameter {id:?} belongs to another program"),
        )
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleParameterErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleParameterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StyleParameterError {}

/// Program-owned parameter declarations, values, and reverse dependencies.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StyleParameterStore {
    program: StyleProgramId,
    declarations: Vec<StyleParameterDeclaration>,
    values: BTreeMap<StyleParameterId, StyleValue>,
    by_name: BTreeMap<String, Vec<StyleParameterId>>,
    reverse: BTreeMap<StyleParameterId, BTreeSet<StylePropertyId>>,
    winners: BTreeMap<StylePropertyId, StyleParameterId>,
    generation: u64,
}

impl StyleParameterStore {
    /// Construct an empty store owned by `program`.
    pub(crate) fn new(program: StyleProgramId) -> Self {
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
    ///
    /// # Errors
    ///
    /// Returns an error when a slot cannot become a bounded declaration.
    pub(crate) fn try_from_compilation(
        program: StyleProgramId,
        catalog: &StyleCatalog,
        compilation: &crate::StyleValueCompilation,
        computed: &crate::StyleComputedStyle,
        winner_declarations: Option<&mut BTreeMap<StylePropertyId, usize>>,
    ) -> Result<Self, StyleParameterError> {
        parameters_for_program(program, catalog, compilation, computed, winner_declarations)
    }

    /// Return the current parameter generation.
    pub(crate) const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return declarations in stable slot order.
    pub(crate) fn declarations(&self) -> &[StyleParameterDeclaration] {
        &self.declarations
    }

    /// Return current parameter values in stable identity order.
    pub(crate) fn values(&self) -> &BTreeMap<StyleParameterId, StyleValue> {
        &self.values
    }

    /// Return the declaration count.
    /// Return the declared parameter for an identity.
    pub(crate) fn declaration(&self, id: StyleParameterId) -> Option<&StyleParameterDeclaration> {
        self.declarations.iter().find(|declaration| declaration.id == id)
    }

    /// Return the current value for an identity.
    pub(crate) fn value(&self, id: StyleParameterId) -> Option<&StyleValue> {
        self.values.get(&id)
    }

    /// Return the first parameter identity with this name.
    pub(crate) fn parameter_id(&self, name: &str) -> Option<StyleParameterId> {
        self.by_name.get(name).and_then(|ids| ids.first().copied())
    }

    /// Return the winning parameter for one computed property.
    pub(crate) fn parameter_for_property(
        &self,
        property: StylePropertyId,
    ) -> Option<StyleParameterId> {
        self.winners.get(&property).copied()
    }

    /// Declare one parameter before runtime updates are accepted.
    ///
    /// # Errors
    ///
    /// Returns an error when the declaration belongs to another program,
    /// duplicates an identity, or exceeds the declaration bound.
    pub(crate) fn declare(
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

    /// Apply a validated batch atomically.
    ///
    /// All identities, schemas, bounds, and generation arithmetic are checked
    /// before any current value changes.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is unknown, belongs to another
    /// program, or receives a value outside its schema.
    pub(crate) fn update_batch(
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
}

pub(crate) fn validate_parameter_name(name: &str) -> Result<(), StyleParameterError> {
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

pub(crate) fn validate_value_type(
    schema: &StyleValueType,
    value: &StyleValue,
) -> Result<(), StyleParameterError> {
    if matches!(schema, StyleValueType::Gradient | StyleValueType::Shadow) {
        return Err(StyleParameterError::new(
            StyleParameterErrorKind::InvalidValue,
            "rich styles have no dynamic parameter carrier",
        ));
    }
    schema.validate_value(value).map_err(|error| {
        StyleParameterError::new(StyleParameterErrorKind::InvalidValue, error.to_string())
    })
}

/// Construct program-owned declarations from compiled slots and computed
/// defaults. The compiler only supplies values already admitted by the
/// catalog, so this boundary is infallible after typed compilation.
pub(crate) fn parameters_for_program(
    program: StyleProgramId,
    catalog: &StyleCatalog,
    compilation: &crate::StyleValueCompilation,
    computed: &crate::StyleComputedStyle,
    mut winner_declarations: Option<&mut BTreeMap<StylePropertyId, usize>>,
) -> Result<StyleParameterStore, StyleParameterError> {
    let mut store = StyleParameterStore::new(program);
    for slot in compilation.slots() {
        let default = computed
            .value(slot.property())
            .cloned()
            .or_else(|| catalog.get(slot.property()).map(|entry| entry.initial_value().clone()))
            .ok_or_else(|| {
                StyleParameterError::new(
                    StyleParameterErrorKind::InvalidValue,
                    format!(
                        "style parameter property {:?} has no admitted default",
                        slot.property()
                    ),
                )
            })?;
        let declaration = StyleParameterDeclaration::for_slot(program, slot, default)?;
        store.declare(declaration)?;
    }
    let mut winners = BTreeMap::new();
    for (index, declaration) in compilation.declarations().iter().enumerate() {
        if let crate::CompiledStyleValue::Slot(slot) = declaration.value() {
            winners.insert(declaration.property(), Some(StyleParameterId::new(program, slot.id())));
            if let Some(winner_declarations) = &mut winner_declarations {
                winner_declarations.insert(declaration.property(), index);
            }
        } else {
            winners.insert(declaration.property(), None);
            if let Some(winner_declarations) = &mut winner_declarations {
                winner_declarations.remove(&declaration.property());
            }
        }
    }
    store.reverse.clear();
    store.winners.clear();
    for (property, id) in winners {
        let Some(id) = id else { continue };
        store.reverse.entry(id).or_default().insert(property);
        store.winners.insert(property, id);
    }
    Ok(store)
}

#[cfg(test)]
mod color_wire_tests {
    use super::*;

    #[test]
    fn palette_parameters_retain_named_and_indexed_identity() -> Result<(), StyleParameterError> {
        use sytui_protocol::{StyleParameterSemanticColor, StyleParameterValue};
        for (semantic, expected) in [
            (crate::StyleSemanticColor::Ansi16(12), StyleParameterSemanticColor::Ansi16(12)),
            (crate::StyleSemanticColor::Ansi256(12), StyleParameterSemanticColor::Ansi256(12)),
        ] {
            let source = StyleValue::SemanticColor(semantic);
            let wire = style_value_to_protocol(&source)?;
            assert_eq!(wire, StyleParameterValue::SemanticColor(expected));
            assert_eq!(style_value_from_protocol(&wire)?, source);
        }
        style_value_to_protocol(&StyleValue::SemanticColor(crate::StyleSemanticColor::Ansi16(16)))
            .unwrap_err();
        Ok(())
    }
}
