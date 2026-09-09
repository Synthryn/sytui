//! Frontend-neutral style programs built from typed utility compilations.
//!
//! A program retains the typed utility declarations and runtime slots while
//! resolving the token-backed subset against one theme generation.  The
//! existing [`StyleThemeResolver`] remains the only token resolver; this
//! module only adapts compiled utility values to its declaration boundary.

use std::collections::BTreeMap;

use crate::style_parameters::StyleParameterStore;
use crate::{
    CompiledStyleValue, StyleCatalog, StyleCatalogIdentity, StyleComputedStyle, StyleDeclarations,
    StyleDependencySet, StyleExtensionError, StyleExtensionIdentity, StyleExtensionRegistry,
    StyleParameterBatch, StyleParameterError, StyleParameterId, StyleParameterInvalidation,
    StyleProgramId, StylePropertyId, StyleTheme, StyleThemeIdentity, StyleValue,
    StyleValueCompilation, StyleValueSlot, StyleValueSource,
};

/// Maximum declarations retained by one style program.
pub const MAX_STYLE_PROGRAM_DECLARATIONS: usize = crate::MAX_CLASS_NAME_TOKENS;
/// Maximum compiled programs retained by one engine state.
pub(crate) const MAX_STYLE_PROGRAMS: usize = 256;

/// Failure returned while constructing a style program owner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleProgramError {
    /// Source tokenization or typed utility compilation failed.
    Compiler(crate::StyleValueCompileError),
    /// The compilation was admitted by a different catalog revision.
    CatalogMismatch { expected: StyleCatalogIdentity, actual: StyleCatalogIdentity },
    /// The compilation was admitted by a different declarative extension set.
    ExtensionMismatch { expected: StyleExtensionIdentity, actual: StyleExtensionIdentity },
    /// A compiled declaration or slot no longer matches the supplied catalog.
    InvalidCompilation(String),
    /// The supplied declarative extension registry is not valid for the catalog.
    Extensions(StyleExtensionError),
    /// A compiled slot could not become a typed parameter declaration.
    Parameters(StyleParameterError),
}

impl std::fmt::Display for StyleProgramError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Compiler(error) => error.fmt(formatter),
            Self::CatalogMismatch { expected, actual } => write!(
                formatter,
                "style program catalog identity mismatch (expected {expected:?}, got {actual:?})"
            ),
            Self::ExtensionMismatch { expected, actual } => write!(
                formatter,
                "style program extension identity mismatch (expected {expected:?}, got {actual:?})"
            ),
            Self::InvalidCompilation(message) => formatter.write_str(message),
            Self::Extensions(error) => error.fmt(formatter),
            Self::Parameters(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for StyleProgramError {}

impl From<StyleParameterError> for StyleProgramError {
    fn from(error: StyleParameterError) -> Self {
        Self::Parameters(error)
    }
}

impl From<crate::StyleValueCompileError> for StyleProgramError {
    fn from(error: crate::StyleValueCompileError) -> Self {
        Self::Compiler(error)
    }
}

impl From<StyleExtensionError> for StyleProgramError {
    fn from(error: StyleExtensionError) -> Self {
        Self::Extensions(error)
    }
}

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
    parameter_values: BTreeMap<StylePropertyId, StyleValue>,
}

impl StyleProgram {
    /// Compile one typed utility list against the current theme generation.
    ///
    /// # Errors
    ///
    /// Returns a catalog or parameter error when the compilation cannot be
    /// admitted as a program.
    pub fn compile(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
    ) -> Result<Self, StyleProgramError> {
        compile_style_program(catalog, theme, compilation)
    }

    /// Compile one typed utility list against a declarative extension set.
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry, catalog identity, or
    /// compiled parameters are incompatible.
    pub fn compile_with_extensions(
        catalog: &StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
        compilation: &StyleValueCompilation,
    ) -> Result<Self, StyleProgramError> {
        compile_style_program_with_extensions(catalog, extensions, theme, compilation)
    }

    /// Return the original typed utility compilation.
    pub const fn compilation(&self) -> &StyleValueCompilation {
        &self.compilation
    }

    /// Return the catalog/registry identity that admitted this program.
    pub const fn catalog_identity(&self) -> StyleCatalogIdentity {
        self.compilation.catalog_identity()
    }

    /// Return the declarative extension identity that admitted this program.
    pub const fn extension_identity(&self) -> StyleExtensionIdentity {
        self.compilation.extension_identity()
    }

    /// Alias for [`Self::extension_identity`].
    pub const fn extensions(&self) -> StyleExtensionIdentity {
        self.extension_identity()
    }

    /// Return the stable identity of this compiled program owner.
    pub const fn id(&self) -> StyleProgramId {
        self.id
    }

    /// Return declarations in source order.
    pub fn declarations(&self) -> &[crate::CompiledStyleDeclaration] {
        self.compilation.declarations()
    }

    /// Return the last typed length declaration for one property.
    ///
    /// Context-bearing lengths are intentionally absent from the
    /// theme-resolved scalar map. Looking at the last declaration here keeps
    /// ordinary class ordering intact: a later static value or slot suppresses
    /// an earlier contextual value instead of allowing it to leak through as
    /// a fallback.
    pub(crate) fn contextual_length(
        &self,
        property: StylePropertyId,
    ) -> Option<&crate::StyleLength> {
        self.declarations()
            .iter()
            .rev()
            .find(|declaration| declaration.property() == property)
            .and_then(|declaration| declaration.value().style_length())
    }

    /// Return runtime slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        self.compilation.slots()
    }

    /// Return the program-owned parameter declarations and values.
    pub(crate) const fn parameters(&self) -> &StyleParameterStore {
        &self.parameters
    }

    /// Return the current parameter value for one program-owned identity.
    pub fn parameter_value(&self, id: StyleParameterId) -> Option<&StyleValue> {
        self.parameters.value(id)
    }

    /// Encode one current parameter value for the canonical mutation boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is unknown or the value cannot be
    /// represented by the protocol.
    pub fn protocol_parameter_value(
        &self,
        id: StyleParameterId,
    ) -> Result<sytui_protocol::StyleParameterValue, StyleParameterError> {
        let value = self.parameter_value(id).ok_or_else(|| StyleParameterError::unknown(id))?;
        crate::style_parameters::style_value_to_protocol(value)
    }

    /// Return the current typed value for one computed property.
    pub fn typed_value(&self, property: StylePropertyId) -> Option<CompiledStyleValue> {
        self.parameter_values
            .get(&property)
            .map(|value| CompiledStyleValue::Static(value.clone()))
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
            self.computed.apply_parameter_value(*property, value);
        }
        Ok(invalidation)
    }

    /// Apply one canonical protocol parameter update without parsing source.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity belongs to another owner, the value
    /// is outside its declaration, or contextual lengths are not executable.
    pub fn update_protocol_parameter(
        &mut self,
        parameter: sytui_protocol::StyleParameterId,
        value: &sytui_protocol::StyleParameterValue,
    ) -> Result<StyleParameterInvalidation, StyleParameterError> {
        let parameter = StyleParameterId::from_protocol(parameter)?;
        if parameter.program() != self.id {
            return Err(StyleParameterError::mismatch(parameter));
        }
        let value = crate::style_parameters::style_value_from_protocol(value)?;
        let batch = StyleParameterBatch::new([crate::StyleParameterUpdate::new(parameter, value)])?;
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
    left.catalog_identity() == right.catalog_identity()
        && left.extension_identity() == right.extension_identity()
        && left.declarations().len() == right.declarations().len()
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
///
/// # Errors
///
/// Returns a catalog or parameter error when the compilation cannot be
/// admitted as a program.
pub fn compile_style_program(
    catalog: &StyleCatalog,
    theme: &StyleTheme,
    compilation: &StyleValueCompilation,
) -> Result<StyleProgram, StyleProgramError> {
    compile_style_program_inner(catalog, None, theme, compilation)
}

/// Compile one typed utility list against a declarative extension set.
///
/// # Errors
///
/// Returns an error when the extension registry, catalog identity, or
/// compiled parameters are incompatible.
pub fn compile_style_program_with_extensions(
    catalog: &StyleCatalog,
    extensions: &StyleExtensionRegistry,
    theme: &StyleTheme,
    compilation: &StyleValueCompilation,
) -> Result<StyleProgram, StyleProgramError> {
    extensions.validate_against(catalog)?;
    compile_style_program_inner(catalog, Some(extensions), theme, compilation)
}

fn compile_style_program_inner(
    catalog: &StyleCatalog,
    extensions: Option<&StyleExtensionRegistry>,
    theme: &StyleTheme,
    compilation: &StyleValueCompilation,
) -> Result<StyleProgram, StyleProgramError> {
    debug_assert!(compilation.len() <= MAX_STYLE_PROGRAM_DECLARATIONS);
    let expected_catalog = StyleCatalogIdentity::from_catalog(catalog);
    if compilation.catalog_identity() != expected_catalog {
        return Err(StyleProgramError::CatalogMismatch {
            expected: expected_catalog,
            actual: compilation.catalog_identity(),
        });
    }
    let expected_extensions =
        extensions.map_or_else(StyleExtensionIdentity::empty, StyleExtensionRegistry::identity);
    if compilation.extension_identity() != expected_extensions {
        return Err(StyleProgramError::ExtensionMismatch {
            expected: expected_extensions,
            actual: compilation.extension_identity(),
        });
    }
    validate_compilation_against_catalog(catalog, compilation)?;
    let mut local = StyleDeclarations::new();
    let resolver = crate::StyleThemeResolver::new(catalog.registry(), theme);
    for declaration in compilation.declarations() {
        if let Some(source) = source_for(declaration.value()) {
            local.set(declaration.property(), source);
        }
    }
    let computed = resolver.resolve_style(&local, None);
    let id = crate::style_parameters::next_style_program_id();
    let parameters =
        StyleParameterStore::try_from_compilation(id, catalog, compilation, &computed)?;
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
    Ok(StyleProgram {
        id,
        compilation: compilation.clone(),
        computed,
        parameters,
        parameter_values,
    })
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
) -> Result<StyleProgram, StyleProgramError> {
    let compilation = crate::compile_style_source(catalog, source)?;
    compile_style_program(catalog, theme, &compilation)
}

/// Tokenize, type-check, and compile one source list with declarative
/// extensions against a theme.
///
/// # Errors
///
/// Returns an error when tokenization, extension admission, catalog identity,
/// theme resolution, or parameters are incompatible.
pub fn compile_style_program_source_with_extensions(
    catalog: &StyleCatalog,
    extensions: &StyleExtensionRegistry,
    theme: &StyleTheme,
    source: &str,
) -> Result<StyleProgram, StyleProgramError> {
    let compilation = crate::compile_style_source_with_extensions(catalog, extensions, source)?;
    compile_style_program_with_extensions(catalog, extensions, theme, &compilation)
}

fn validate_compilation_against_catalog(
    catalog: &StyleCatalog,
    compilation: &StyleValueCompilation,
) -> Result<(), StyleProgramError> {
    if compilation.len() > MAX_STYLE_PROGRAM_DECLARATIONS
        || compilation.slots().len() > crate::MAX_STYLE_VALUE_SLOTS
    {
        return Err(StyleProgramError::InvalidCompilation(
            "style compilation exceeds its declaration or slot limit".to_owned(),
        ));
    }
    for slot in compilation.slots() {
        let entry = catalog.get(slot.property()).ok_or_else(|| {
            StyleProgramError::InvalidCompilation(
                "style compilation slot property is absent from the catalog".to_owned(),
            )
        })?;
        if entry.value_type() != slot.value_type() {
            return Err(StyleProgramError::InvalidCompilation(
                "style compilation slot schema differs from the catalog".to_owned(),
            ));
        }
        if !entry.is_supported() || !entry.is_authorable() {
            return Err(StyleProgramError::InvalidCompilation(
                "style compilation slot targets a non-authorable property".to_owned(),
            ));
        }
    }
    for declaration in compilation.declarations() {
        let entry = catalog.get(declaration.property()).ok_or_else(|| {
            StyleProgramError::InvalidCompilation(
                "style compilation declaration property is absent from the catalog".to_owned(),
            )
        })?;
        if !entry.is_supported() || !entry.is_authorable() {
            return Err(StyleProgramError::InvalidCompilation(
                "style compilation declaration targets a non-authorable property".to_owned(),
            ));
        }
        match declaration.value() {
            CompiledStyleValue::Static(value) => entry
                .validate_value(value)
                .map_err(|error| StyleProgramError::InvalidCompilation(error.to_string()))?,
            CompiledStyleValue::Length(value) => {
                value
                    .validate()
                    .map_err(|error| StyleProgramError::InvalidCompilation(error.to_string()))?;
                if let Some(layout) = value.layout_length() {
                    entry.validate_value(&StyleValue::Length(layout)).map_err(|error| {
                        StyleProgramError::InvalidCompilation(error.to_string())
                    })?;
                } else if !matches!(entry.value_policy(), crate::StyleCatalogValuePolicy::Registry)
                {
                    return Err(StyleProgramError::InvalidCompilation(
                        "context-bearing length is outside the catalog value policy".to_owned(),
                    ));
                }
            }
            CompiledStyleValue::Slot(slot) => {
                if slot.property() != declaration.property() {
                    return Err(StyleProgramError::InvalidCompilation(
                        "style declaration slot property differs from its declaration".to_owned(),
                    ));
                }
            }
        }
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{STYLE_CORE_NAMESPACE, StyleCatalogEntry, StyleRegistryEntry, StyleValueType};

    fn catalog() -> &'static StyleCatalog {
        crate::canonical_style_catalog().expect("canonical catalog")
    }

    #[test]
    fn current_catalog_program_revalidates_static_lengths_and_slots() {
        let catalog = catalog();
        let program =
            compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw] h-(--height) p-2")
                .expect("current catalog program");

        let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
        let height = catalog.get_by_name(STYLE_CORE_NAMESPACE, "height").expect("height").id();
        let padding = catalog.get_by_name(STYLE_CORE_NAMESPACE, "padding").expect("padding").id();
        assert_eq!(program.catalog_identity(), StyleCatalogIdentity::from_catalog(catalog));
        assert_eq!(program.declarations().len(), 3);
        assert_eq!(program.slots().len(), 1);
        assert_eq!(program.declarations()[0].property(), width);
        assert_eq!(program.declarations()[1].property(), height);
        assert_eq!(program.declarations()[2].property(), padding);
        assert_eq!(program.slots()[0].property(), height);
        assert_eq!(
            program.declarations()[0].value().style_length(),
            Some(&crate::StyleLength::viewport_width(1_200))
        );
    }

    #[test]
    fn contextual_length_lookup_preserves_last_class_declaration() {
        let catalog = catalog();
        let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
        let contextual = compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw]")
            .expect("contextual program");
        assert_eq!(
            contextual.contextual_length(width),
            Some(&crate::StyleLength::viewport_width(1_200))
        );

        let overridden = compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw] w-4")
            .expect("overridden program");
        assert_eq!(overridden.contextual_length(width), None);
    }

    #[test]
    fn catalog_content_mismatch_is_rejected_before_theme_substitution() {
        let canonical = catalog();
        let direction =
            canonical.get_by_name(STYLE_CORE_NAMESPACE, "direction").expect("direction");
        let metadata = StyleRegistryEntry::new(
            direction.id(),
            direction.namespace(),
            direction.name(),
            StyleValueType::enumeration(["column", "row", "diagonal"]).expect("schema"),
            direction.initial_value().clone(),
            direction.inheritance(),
            direction.fallback(),
        )
        .expect("metadata");
        let replacement = StyleCatalogEntry::new(
            metadata,
            direction.family(),
            direction.invalidation(),
            direction.support().clone(),
        );
        let changed = StyleCatalog::new_with_registry_revision(
            canonical.revision(),
            canonical.registry_revision(),
            canonical.entries().iter().map(|entry| {
                if entry.id() == direction.id() { replacement.clone() } else { entry.clone() }
            }),
        )
        .expect("changed catalog");
        let compilation = crate::compile_style_source(canonical, "row").expect("compilation");

        let error = compile_style_program(&changed, &StyleTheme::new(), &compilation)
            .expect_err("stale catalog must be rejected");
        match error {
            StyleProgramError::CatalogMismatch { expected, actual } => {
                assert_eq!(expected, StyleCatalogIdentity::from_catalog(&changed));
                assert_eq!(actual, StyleCatalogIdentity::from_catalog(canonical));
                assert_ne!(expected, actual);
            }
            other => panic!("expected catalog mismatch, got {other:?}"),
        }
    }
}
