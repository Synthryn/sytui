//! Frontend-neutral style programs built from typed utility compilations.
//!
//! A program retains the typed utility declarations and runtime slots while
//! resolving the token-backed subset against one theme generation.  The
//! existing [`StyleThemeResolver`] remains the only token resolver; this
//! module only adapts compiled utility values to its declaration boundary.

use std::collections::BTreeMap;

use crate::{
    CompiledStyleValue, StyleCatalog, StyleComputedStyle, StyleDeclarations, StyleDependencySet,
    StyleParameterBatch, StyleParameterError, StyleParameterId, StyleParameterInvalidation,
    StyleParameterStore, StyleParameterValue, StyleProgramId, StylePropertyId, StyleTheme,
    StyleThemeIdentity, StyleValue, StyleValueCompilation, StyleValueSlot, StyleValueSource,
};

/// Maximum declarations retained by one style program.
pub const MAX_STYLE_PROGRAM_DECLARATIONS: usize = crate::MAX_CLASS_NAME_TOKENS;

/// A typed utility compilation plus its current theme-resolved view.
///
/// Programs do not retain frontend strings or recreate dynamic values.  The
/// original compilation keeps source provenance and local override slots;
/// `computed` contains the canonical static values and resolver fallbacks.
#[derive(Clone, Debug)]
pub struct StyleProgram {
    id: StyleProgramId,
    compilation: StyleValueCompilation,
    computed: StyleComputedStyle,
    parameters: StyleParameterStore,
    parameter_values: BTreeMap<StylePropertyId, StyleParameterValue>,
}

impl StyleProgram {
    /// Compile one typed utility list against the current theme generation.
    #[must_use]
    pub fn compile(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
    ) -> Self {
        compile_style_program(catalog, theme, compilation)
    }

    /// Return the original typed utility compilation.
    pub const fn compilation(&self) -> &StyleValueCompilation {
        &self.compilation
    }

    /// Return the stable identity of this compiled program owner.
    pub const fn id(&self) -> StyleProgramId {
        self.id
    }

    /// Alias for [`Self::id`] used by owner-oriented callers.
    pub const fn owner(&self) -> StyleProgramId {
        self.id()
    }

    /// Alias for [`Self::id`] used by cache owners.
    pub const fn program_id(&self) -> StyleProgramId {
        self.id()
    }

    /// Return declarations in source order.
    pub fn declarations(&self) -> &[crate::CompiledStyleDeclaration] {
        self.compilation.declarations()
    }

    /// Return runtime slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        self.compilation.slots()
    }

    /// Return the program-owned parameter declarations and values.
    pub const fn parameters(&self) -> &StyleParameterStore {
        &self.parameters
    }

    /// Alias for [`Self::parameters`].
    pub const fn parameter_store(&self) -> &StyleParameterStore {
        self.parameters()
    }

    /// Return the program-owned parameter declarations.
    pub fn parameter_declarations(&self) -> &[crate::StyleParameterDeclaration] {
        self.parameters.declarations()
    }

    /// Return the current parameter value for one program-owned identity.
    pub fn parameter_value(&self, id: StyleParameterId) -> Option<&StyleParameterValue> {
        self.parameters.value(id)
    }

    /// Return the current typed value for one computed property.
    pub fn typed_value(&self, property: StylePropertyId) -> Option<CompiledStyleValue> {
        self.parameter_values
            .get(&property)
            .map(StyleParameterValue::as_compiled_value)
            .or_else(|| self.value(property).cloned().map(CompiledStyleValue::Static))
    }

    /// Look up the first parameter identity with a stable name.
    pub fn parameter_id(&self, name: &str) -> Option<StyleParameterId> {
        self.parameters.parameter_id(name)
    }

    /// Apply a transactional batch of runtime parameter values.
    ///
    /// The compiled source and slot table remain unchanged. Only computed
    /// properties whose winning declaration uses a changed parameter are
    /// returned as invalidated.
    ///
    /// # Errors
    ///
    /// Returns an error when an update is unknown, belongs to another
    /// program, or violates its declared schema.
    pub fn update_parameters(
        &mut self,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleParameterError> {
        let invalidation = self.parameters.update_batch(batch)?;
        for property in invalidation.properties() {
            let Some(parameter) = self.parameters.parameter_for_property(*property) else {
                continue;
            };
            let Some(value) = self.parameters.value(parameter).cloned() else {
                continue;
            };
            self.parameter_values.insert(*property, value.clone());
            self.computed.apply_parameter_value(*property, value.into_style_value());
        }
        Ok(invalidation)
    }

    /// Alias for [`Self::update_parameters`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update_parameters`].
    pub fn apply_parameters(
        &mut self,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleParameterError> {
        self.update_parameters(batch)
    }

    /// Apply one runtime parameter value transactionally.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update_parameters`].
    pub fn update_parameter<V>(
        &mut self,
        id: StyleParameterId,
        value: V,
    ) -> Result<StyleParameterInvalidation, StyleParameterError>
    where
        V: Into<StyleParameterValue>,
    {
        let batch = StyleParameterBatch::new([crate::StyleParameterUpdate::new(id, value)])?;
        self.update_parameters(&batch)
    }

    /// Apply a named update to every slot sharing that name.
    ///
    /// # Errors
    ///
    /// Returns an error when the name is unknown or any matching slot rejects
    /// the value.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The owned value is cloned once for every slot sharing a parameter name."
    )]
    pub fn update_named_parameter<V>(
        &mut self,
        name: &str,
        value: V,
    ) -> Result<StyleParameterInvalidation, StyleParameterError>
    where
        V: Into<StyleParameterValue> + Clone,
    {
        let ids = self.parameters.parameter_ids(name).to_vec();
        if ids.is_empty() {
            return Err(StyleParameterError::unknown_name(name));
        }
        let batch = StyleParameterBatch::new(
            ids.into_iter().map(|id| crate::StyleParameterUpdate::new(id, value.clone())),
        )?;
        self.update_parameters(&batch)
    }

    /// Return the current parameter generation.
    pub const fn parameter_generation(&self) -> u64 {
        self.parameters.generation()
    }

    /// Return the resolved canonical style view.
    pub const fn computed(&self) -> &StyleComputedStyle {
        &self.computed
    }

    /// Return resolved values in stable property order.
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleValue> {
        self.computed.values()
    }

    /// Return one resolved value, including a resolver-selected fallback.
    pub fn value(&self, property: StylePropertyId) -> Option<&StyleValue> {
        self.computed.value(property)
    }

    /// Return all theme token dependencies consulted by this program.
    pub const fn dependencies(&self) -> &StyleDependencySet {
        self.computed.dependencies()
    }

    /// Return dependencies consulted for one property.
    pub fn property_dependencies(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.computed.property_dependencies(property)
    }

    /// Return stable diagnostics from theme resolution.
    pub fn diagnostics(&self) -> &[crate::StyleThemeDiagnostic] {
        self.computed.diagnostics()
    }

    /// Return the theme generation used for this program.
    pub const fn theme_generation(&self) -> u64 {
        self.computed.theme_generation()
    }

    /// Return the theme identity used for this program.
    pub const fn theme_identity(&self) -> StyleThemeIdentity {
        self.computed.theme_identity()
    }

    /// Return whether any token dependency is stale for `theme`.
    pub fn is_stale(&self, theme: &StyleTheme) -> bool {
        self.computed.is_stale(theme)
    }

    /// Return whether one property's token dependency is stale for `theme`.
    pub fn is_property_stale(&self, theme: &StyleTheme, property: StylePropertyId) -> bool {
        self.computed.is_property_stale(theme, property)
    }

    /// Return whether this program has no compiled declarations.
    pub fn is_empty(&self) -> bool {
        self.compilation.is_empty()
    }

    /// Return the declaration count.
    pub fn len(&self) -> usize {
        self.compilation.len()
    }

    /// Iterate declarations in source order.
    pub fn iter(&self) -> impl Iterator<Item = &crate::CompiledStyleDeclaration> {
        self.compilation.iter()
    }
}

impl PartialEq for StyleProgram {
    fn eq(&self, other: &Self) -> bool {
        equivalent_compilations(&self.compilation, &other.compilation)
            && self.computed == other.computed
            && self.parameter_values == other.parameter_values
    }
}

impl Eq for StyleProgram {}

fn equivalent_compilations(left: &StyleValueCompilation, right: &StyleValueCompilation) -> bool {
    left.declarations().len() == right.declarations().len()
        && left.slots().len() == right.slots().len()
        && left.declarations().iter().zip(right.declarations()).all(|(left, right)| {
            left.property() == right.property()
                && left.provenance() == right.provenance()
                && equivalent_values(left.value(), right.value())
        })
        && left.slots().iter().zip(right.slots()).all(|(left, right)| {
            left.property() == right.property()
                && left.value_type() == right.value_type()
                && left.source() == right.source()
                && left.expression() == right.expression()
        })
}

fn equivalent_values(left: &CompiledStyleValue, right: &CompiledStyleValue) -> bool {
    match (left, right) {
        (CompiledStyleValue::Static(left), CompiledStyleValue::Static(right)) => left == right,
        (CompiledStyleValue::Length(left), CompiledStyleValue::Length(right)) => left == right,
        (CompiledStyleValue::Slot(left), CompiledStyleValue::Slot(right)) => {
            left.property() == right.property()
                && left.value_type() == right.value_type()
                && left.source() == right.source()
                && left.expression() == right.expression()
        }
        _ => false,
    }
}

/// Compile one typed utility list against a theme.
///
/// The utility compiler has already admitted the declarations and slots.  The
/// only additional work here is resolving values which can be represented as
/// [`StyleValueSource`]s.  Contextual lengths and function slots remain in
/// the original compilation for the runtime owner to fill.
#[must_use]
pub fn compile_style_program(
    catalog: &StyleCatalog,
    theme: &StyleTheme,
    compilation: &StyleValueCompilation,
) -> StyleProgram {
    debug_assert!(compilation.len() <= MAX_STYLE_PROGRAM_DECLARATIONS);
    let mut local = StyleDeclarations::new();
    let resolver = crate::StyleThemeResolver::new(catalog.registry(), theme);
    for declaration in compilation.declarations() {
        if let Some(source) = source_for(declaration.value()) {
            local.set(declaration.property(), source);
        }
    }
    let computed = resolver.resolve_style(&local, None);
    let id = crate::style_parameters::next_style_program_id();
    let parameters = StyleParameterStore::from_compilation(id, catalog, compilation, &computed);
    let parameter_values = compilation
        .declarations()
        .iter()
        .filter_map(|declaration| {
            let CompiledStyleValue::Slot(slot) = declaration.value() else { return None };
            let parameter = StyleParameterId::new(id, slot.id());
            if parameters.parameter_for_property(declaration.property()) != Some(parameter) {
                return None;
            }
            parameters.value(parameter).cloned().map(|value| (declaration.property(), value))
        })
        .collect();
    StyleProgram { id, compilation: compilation.clone(), computed, parameters, parameter_values }
}

/// Tokenize, type-check, and compile one source list into a style program.
///
/// # Errors
///
/// Returns the existing typed compiler error when source tokenization or
/// value admission fails.
pub fn compile_style_program_source(
    catalog: &StyleCatalog,
    theme: &StyleTheme,
    source: &str,
) -> Result<StyleProgram, crate::StyleValueCompileError> {
    let compilation = crate::compile_style_source(catalog, source)?;
    Ok(compile_style_program(catalog, theme, &compilation))
}

fn source_for(value: &CompiledStyleValue) -> Option<StyleValueSource> {
    match value {
        CompiledStyleValue::Static(value) => Some(StyleValueSource::literal(value.clone())),
        CompiledStyleValue::Length(length) => {
            length.layout_length().map(|value| StyleValueSource::literal(StyleValue::Length(value)))
        }
        CompiledStyleValue::Slot(slot) => {
            slot.expression().reference().cloned().map(StyleValueSource::token)
        }
    }
}
