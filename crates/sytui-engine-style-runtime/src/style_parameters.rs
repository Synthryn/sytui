//! Runtime values for compiled style slots, updated by program-scoped identity without
//! retokenizing or recompiling.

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

pub(crate) fn next_style_program_id() -> StyleProgramId {
    let id = NEXT_STYLE_PROGRAM_ID.fetch_add(1, Ordering::Relaxed);
    // Zero is reserved; only a u64 wraparound could produce it.
    StyleProgramId(if id == 0 { 1 } else { id })
}

/// Stable identity for one parameter in one program owner.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleParameterId {
    program: StyleProgramId,
    slot: StyleValueSlotId,
}

impl StyleParameterId {
    pub(crate) const fn new(program: StyleProgramId, slot: StyleValueSlotId) -> Self {
        Self { program, slot }
    }

    /// Return the owning program.
    #[must_use]
    pub const fn program(self) -> StyleProgramId {
        self.program
    }

    #[cfg(feature = "unsent-mutations")]
    /// Encode this identity for the canonical native mutation boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity cannot satisfy the protocol's
    /// lifetime bounds.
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

    #[cfg(feature = "unsent-mutations")]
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

#[cfg(feature = "unsent-mutations")]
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

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StyleParameterDeclaration {
    id: StyleParameterId,
    name: String,
    value_type: StyleValueType,
    default: StyleValue,
}

impl StyleParameterDeclaration {
    pub(crate) fn for_slot(
        program: StyleProgramId,
        slot: &StyleValueSlot,
        default: StyleValue,
    ) -> Result<Self, StyleParameterError> {
        let name = slot.expression().name().to_owned();
        validate_parameter_name(&name)?;
        validate_value_type(slot.value_type(), &default)?;
        Ok(Self {
            id: StyleParameterId::new(program, slot.id()),
            name,
            value_type: slot.value_type().clone(),
            default,
        })
    }

    #[cfg(feature = "unsent-mutations")]
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    #[cfg(feature = "unsent-mutations")]
    pub(crate) const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    #[cfg(feature = "unsent-mutations")]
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
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleParameterInvalidation {
    parameters: Vec<StyleParameterId>,
    properties: Vec<StylePropertyId>,
}

impl StyleParameterInvalidation {
    fn new(parameters: Vec<StyleParameterId>, properties: BTreeSet<StylePropertyId>) -> Self {
        Self { parameters, properties: properties.into_iter().collect() }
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
#[non_exhaustive]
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

    #[cfg(feature = "unsent-mutations")]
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

    pub(crate) fn try_from_compilation(
        program: StyleProgramId,
        catalog: &StyleCatalog,
        compilation: &crate::StyleValueCompilation,
        computed: &crate::StyleComputedStyle,
        mut winner_declarations: Option<&mut BTreeMap<StylePropertyId, usize>>,
    ) -> Result<Self, StyleParameterError> {
        let mut store = Self::new(program);
        for slot in compilation.slots() {
            let default = computed
                .get(slot.property())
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
            store.declare(StyleParameterDeclaration::for_slot(program, slot, default)?)?;
        }
        let mut winners = BTreeMap::new();
        for (index, declaration) in compilation.declarations().iter().enumerate() {
            if let crate::CompiledStyleValue::Slot(slot) = declaration.value() {
                winners.insert(
                    declaration.property(),
                    Some(StyleParameterId::new(program, slot.id())),
                );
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
        for (property, id) in winners {
            let Some(id) = id else { continue };
            store.reverse.entry(id).or_default().insert(property);
            store.winners.insert(property, id);
        }
        Ok(store)
    }

    pub(crate) const fn generation(&self) -> u64 {
        self.generation
    }

    #[cfg(feature = "unsent-mutations")]
    pub(crate) fn declarations(&self) -> &[StyleParameterDeclaration] {
        &self.declarations
    }

    #[cfg(feature = "unsent-mutations")]
    pub(crate) fn values(&self) -> &BTreeMap<StyleParameterId, StyleValue> {
        &self.values
    }

    pub(crate) fn declaration(&self, id: StyleParameterId) -> Option<&StyleParameterDeclaration> {
        self.declarations.iter().find(|declaration| declaration.id == id)
    }

    pub(crate) fn value(&self, id: StyleParameterId) -> Option<&StyleValue> {
        self.values.get(&id)
    }

    pub(crate) fn parameter_id(&self, name: &str) -> Option<StyleParameterId> {
        self.by_name.get(name).and_then(|ids| ids.first().copied())
    }

    pub(crate) fn parameter_for_property(
        &self,
        property: StylePropertyId,
    ) -> Option<StyleParameterId> {
        self.winners.get(&property).copied()
    }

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

    /// Every update is checked before any value changes.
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
            return Ok(StyleParameterInvalidation::default());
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
        Ok(StyleParameterInvalidation::new(changed, properties))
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

#[cfg(test)]
mod color_wire_tests {
    use super::*;

    #[test]
    fn palette_parameters_retain_named_and_indexed_identity() -> Result<(), StyleParameterError> {
        use sytui_protocol::{StyleParameterSemanticColor, StyleParameterValue};
        for (wire, expected) in [
            (StyleParameterSemanticColor::Ansi16(12), crate::StyleSemanticColor::Ansi16(12)),
            (StyleParameterSemanticColor::Ansi256(12), crate::StyleSemanticColor::Ansi256(12)),
        ] {
            let value = style_value_from_protocol(&StyleParameterValue::SemanticColor(wire))?;
            assert_eq!(value, StyleValue::SemanticColor(expected));
        }
        let out_of_range = StyleParameterSemanticColor::Ansi16(16);
        style_value_from_protocol(&StyleParameterValue::SemanticColor(out_of_range)).unwrap_err();
        Ok(())
    }
}
