//! Ordered utility-class composition over the typed style cascade.
//!
//! This boundary compiles utility classes once, then composes their typed
//! declarations with already-admitted cascade layers. It keeps browser CSS
//! out of the engine and retains dynamic lengths and value slots as typed
//! data.

use std::{collections::BTreeMap, fmt};

use crate::{
    CompiledStyleDeclaration, CompiledStyleValue, MAX_STYLE_CASCADE_DECLARATIONS,
    ParsedUtilityList, StyleCascade, StyleCascadeDeclaration, StyleCascadeError,
    StyleCascadeErrorKind, StyleCascadeInput, StyleCascadeLayer, StyleCascadeProvenance,
    StyleCatalog, StylePropertyId, StyleValueCompileError, StyleValueCompiler, StyleValueSlot,
    UtilityTokenProvenance,
};

/// Stable classification for class-cascade admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleClassCascadeErrorKind {
    /// A utility token or value was rejected by the typed compiler.
    Utility,
    /// A pre-admitted layer declaration was rejected by the cascade.
    Cascade,
    /// A bounded declaration or slot collection is full.
    LimitExceeded,
}

/// Error returned when class composition cannot be admitted transactionally.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleClassCascadeError {
    /// A utility token or value failed typed compilation.
    Utility(StyleValueCompileError),
    /// A supplied layer declaration failed cascade admission.
    Cascade(StyleCascadeError),
    /// The combined declaration set exceeded its bounded capacity.
    LimitExceeded(String),
}

impl StyleClassCascadeError {
    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleClassCascadeErrorKind {
        match self {
            Self::Utility(error)
                if matches!(error.kind(), crate::StyleValueCompileErrorKind::LimitExceeded) =>
            {
                StyleClassCascadeErrorKind::LimitExceeded
            }
            Self::Utility(_) => StyleClassCascadeErrorKind::Utility,
            Self::Cascade(error)
                if matches!(error.kind(), StyleCascadeErrorKind::LimitExceeded) =>
            {
                StyleClassCascadeErrorKind::LimitExceeded
            }
            Self::Cascade(_) => StyleClassCascadeErrorKind::Cascade,
            Self::LimitExceeded(_) => StyleClassCascadeErrorKind::LimitExceeded,
        }
    }

    /// Return the underlying utility compiler error, when applicable.
    pub const fn utility(&self) -> Option<&StyleValueCompileError> {
        match self {
            Self::Utility(error) => Some(error),
            Self::Cascade(_) | Self::LimitExceeded(_) => None,
        }
    }

    /// Return the underlying cascade error, when applicable.
    pub const fn cascade(&self) -> Option<&StyleCascadeError> {
        match self {
            Self::Utility(_) | Self::LimitExceeded(_) => None,
            Self::Cascade(error) => Some(error),
        }
    }
}

impl fmt::Display for StyleClassCascadeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Utility(error) => error.fmt(formatter),
            Self::Cascade(error) => error.fmt(formatter),
            Self::LimitExceeded(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for StyleClassCascadeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Utility(error) => Some(error),
            Self::Cascade(error) => Some(error),
            Self::LimitExceeded(_) => None,
        }
    }
}

impl From<StyleValueCompileError> for StyleClassCascadeError {
    fn from(error: StyleValueCompileError) -> Self {
        Self::Utility(error)
    }
}

impl From<StyleCascadeError> for StyleClassCascadeError {
    fn from(error: StyleCascadeError) -> Self {
        Self::Cascade(error)
    }
}

/// One winning typed value and its compact source metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleClassCascadeValue {
    value: CompiledStyleValue,
    provenance: StyleCascadeProvenance,
    token_provenance: Option<UtilityTokenProvenance>,
}

impl StyleClassCascadeValue {
    /// Return the winning typed value.
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return the winning cascade layer and declaration order.
    pub const fn provenance(&self) -> StyleCascadeProvenance {
        self.provenance
    }

    /// Return utility-token provenance for a class winner, when applicable.
    pub const fn token_provenance(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance.as_ref()
    }

    /// Return the utility-token provenance as a source alias.
    pub const fn source(&self) -> Option<&UtilityTokenProvenance> {
        self.token_provenance()
    }
}

/// Deterministic typed winners produced by ordered class composition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleClassCascadeResult {
    values: BTreeMap<StylePropertyId, StyleClassCascadeValue>,
    slots: Vec<StyleValueSlot>,
}

impl StyleClassCascadeResult {
    /// Return a winning value by canonical property identifier.
    pub fn get(&self, property: StylePropertyId) -> Option<&StyleClassCascadeValue> {
        self.values.get(&property)
    }

    /// Return a winning typed value by canonical property identifier.
    pub fn value(&self, property: StylePropertyId) -> Option<&CompiledStyleValue> {
        self.get(property).map(StyleClassCascadeValue::value)
    }

    /// Return winning provenance by canonical property identifier.
    pub fn provenance(&self, property: StylePropertyId) -> Option<StyleCascadeProvenance> {
        self.get(property).map(StyleClassCascadeValue::provenance)
    }

    /// Return all winners in ascending canonical property order.
    pub fn values(&self) -> &BTreeMap<StylePropertyId, StyleClassCascadeValue> {
        &self.values
    }

    /// Iterate winners in ascending canonical property order.
    pub fn iter(&self) -> impl Iterator<Item = (&StylePropertyId, &StyleClassCascadeValue)> {
        self.values.iter()
    }

    /// Return dynamic slots in the compiler's stable allocation order.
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

/// Compiler that composes one parsed class list with existing cascade layers.
pub struct StyleClassCascadeCompiler<'a> {
    catalog: &'a StyleCatalog,
}

impl<'a> StyleClassCascadeCompiler<'a> {
    /// Construct a class compiler over a validated canonical catalog.
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog }
    }

    /// Return the catalog used for typed property admission.
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Compile classes and compose them after declarations already present in
    /// `layers`. Classes always enter [`StyleCascadeLayer::Class`] in source
    /// order; component recipes and inline declarations remain independent
    /// layers supplied by the caller.
    ///
    /// All values are compiled and validated before the result is published.
    /// A malformed class or layer therefore cannot leave a partial result.
    ///
    /// # Errors
    ///
    /// Returns an error when a class or supplied layer declaration is outside
    /// the bounded typed cascade contract.
    pub fn compile(
        &self,
        classes: &ParsedUtilityList,
        layers: &StyleCascadeInput,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        let compilation = StyleValueCompiler::new(self.catalog).compile_list(classes)?;
        self.compose(&compilation, layers)
    }

    fn compose(
        &self,
        compilation: &crate::StyleValueCompilation,
        layers: &StyleCascadeInput,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        let declaration_count = layers
            .len()
            .checked_add(compilation.len())
            .ok_or_else(|| limit_error("style class cascade declaration count overflow"))?;
        if declaration_count > MAX_STYLE_CASCADE_DECLARATIONS {
            return Err(limit_error("style class cascade declaration limit exceeded"));
        }

        // Reuse the existing cascade admission for all declarations that can
        // be represented by StyleValue. The typed map below adds the dynamic
        // length and slot variants without stringifying them.
        let mut static_input = StyleCascadeInput::new();
        for declaration in layers.declarations() {
            static_input.push_declaration(declaration.clone())?;
        }
        for declaration in compilation.declarations() {
            if let CompiledStyleValue::Static(value) = declaration.value() {
                static_input.push(
                    StyleCascadeLayer::Class,
                    declaration.property(),
                    value.clone(),
                )?;
            }
        }
        StyleCascade::new(self.catalog).resolve(&static_input)?;

        let mut values = self.defaults();
        let mut orders = [0_usize; StyleCascadeLayer::ALL.len()];
        let mut declarations = Vec::with_capacity(declaration_count);
        for declaration in layers.declarations() {
            declarations.push(ComposedDeclaration::from_cascade(declaration));
        }
        for declaration in compilation.declarations() {
            declarations.push(ComposedDeclaration::from_compiled(declaration));
        }
        for layer in StyleCascadeLayer::ALL {
            for declaration in declarations.iter().filter(|declaration| declaration.layer == layer)
            {
                apply_candidate(&mut values, &mut orders, declaration.clone())?;
            }
        }

        Ok(StyleClassCascadeResult { values, slots: compilation.slots().to_vec() })
    }

    /// Tokenize, compile, and compose one complete class-list source.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization, typed compilation, or layer
    /// admission fails.
    pub fn compile_source(
        &self,
        source: &str,
        layers: &StyleCascadeInput,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        let compilation = StyleValueCompiler::new(self.catalog).compile_source(source)?;
        self.compose(&compilation, layers)
    }

    /// Compile a parsed class list without additional declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when a class token or value is rejected.
    pub fn compile_classes(
        &self,
        classes: &ParsedUtilityList,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        self.compile(classes, &StyleCascadeInput::new())
    }

    /// Tokenize and compile a class list without additional declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compile_class_source(
        &self,
        source: &str,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        self.compile_source(source, &StyleCascadeInput::new())
    }

    fn defaults(&self) -> BTreeMap<StylePropertyId, StyleClassCascadeValue> {
        self.catalog
            .entries()
            .iter()
            .map(|entry| {
                (
                    entry.id(),
                    StyleClassCascadeValue {
                        value: CompiledStyleValue::Static(entry.initial_value().clone()),
                        provenance: StyleCascadeProvenance::default_value(),
                        token_provenance: None,
                    },
                )
            })
            .collect()
    }
}

/// Compile one parsed class list with existing cascade layers.
///
/// # Errors
///
/// Returns an error when a class or supplied layer declaration is rejected.
pub fn compile_style_class_cascade(
    catalog: &StyleCatalog,
    classes: &ParsedUtilityList,
    layers: &StyleCascadeInput,
) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
    StyleClassCascadeCompiler::new(catalog).compile(classes, layers)
}

/// Tokenize and compile one class-list source with existing cascade layers.
///
/// # Errors
///
/// Returns an error when tokenization, typed compilation, or layer admission
/// fails.
pub fn compile_style_class_source(
    catalog: &StyleCatalog,
    source: &str,
    layers: &StyleCascadeInput,
) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
    StyleClassCascadeCompiler::new(catalog).compile_source(source, layers)
}

#[derive(Clone)]
struct ComposedDeclaration {
    layer: StyleCascadeLayer,
    property: StylePropertyId,
    value: CompiledStyleValue,
    active: bool,
    token_provenance: Option<UtilityTokenProvenance>,
}

impl ComposedDeclaration {
    fn from_cascade(declaration: &StyleCascadeDeclaration) -> Self {
        Self {
            layer: declaration.layer(),
            property: declaration.property(),
            value: CompiledStyleValue::Static(declaration.value().clone()),
            active: declaration.is_active(),
            token_provenance: None,
        }
    }

    fn from_compiled(declaration: &CompiledStyleDeclaration) -> Self {
        Self {
            layer: StyleCascadeLayer::Class,
            property: declaration.property(),
            value: declaration.value().clone(),
            active: true,
            token_provenance: Some(declaration.provenance().clone()),
        }
    }
}

fn apply_candidate(
    values: &mut BTreeMap<StylePropertyId, StyleClassCascadeValue>,
    orders: &mut [usize; StyleCascadeLayer::ALL.len()],
    declaration: ComposedDeclaration,
) -> Result<(), StyleClassCascadeError> {
    let layer_index = usize::from(declaration.layer.precedence());
    let order = orders[layer_index]
        .checked_add(1)
        .ok_or_else(|| limit_error("style class cascade declaration order overflow"))?;
    if order > MAX_STYLE_CASCADE_DECLARATIONS {
        return Err(limit_error("style class cascade declaration order exceeds its bound"));
    }
    orders[layer_index] = order;
    if !declaration.active {
        return Ok(());
    }
    let provenance = StyleCascadeProvenance::new(declaration.layer, order)?;
    values.insert(
        declaration.property,
        StyleClassCascadeValue {
            value: declaration.value,
            provenance,
            token_provenance: declaration.token_provenance,
        },
    );
    Ok(())
}

fn limit_error(message: &str) -> StyleClassCascadeError {
    StyleClassCascadeError::LimitExceeded(message.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{StyleCascadeLayer, StyleValue, canonical_style_catalog, tokenize_utility_list};

    fn catalog() -> &'static StyleCatalog {
        canonical_style_catalog().expect("canonical catalog")
    }

    fn property(name: &str) -> StylePropertyId {
        catalog().get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id()
    }

    #[test]
    fn class_order_and_layer_precedence_are_deterministic() {
        let mut layers = StyleCascadeInput::new();
        layers
            .push(
                StyleCascadeLayer::ComponentRecipe,
                property("background-color"),
                StyleValue::SemanticColor(crate::StyleSemanticColor::Token("recipe".to_owned())),
            )
            .expect("recipe");
        layers
            .push(
                StyleCascadeLayer::Inline,
                property("background-color"),
                StyleValue::SemanticColor(crate::StyleSemanticColor::Token("inline".to_owned())),
            )
            .expect("inline");
        let compiler = StyleClassCascadeCompiler::new(catalog());
        let first = compiler.compile_class_source("bg-red bg-blue").expect("first");
        let second = compiler.compile_source("bg-red bg-blue", &layers).expect("second");
        assert_eq!(first, compiler.compile_class_source("bg-red bg-blue").expect("repeat"));
        assert_eq!(
            second.value(property("background-color")),
            Some(&CompiledStyleValue::Static(StyleValue::SemanticColor(
                crate::StyleSemanticColor::Token("inline".to_owned())
            )))
        );
        let classes = compiler
            .compile(
                &tokenize_utility_list("bg-red bg-blue").expect("classes"),
                &StyleCascadeInput::new(),
            )
            .expect("classes");
        assert_eq!(
            classes.value(property("background-color")),
            Some(&CompiledStyleValue::Static(StyleValue::Color(crate::PaintColor::rgb(0, 0, 128))))
        );
        assert_eq!(
            classes.provenance(property("background-color")).expect("provenance").order(),
            2
        );
    }

    #[test]
    fn typed_length_and_runtime_slot_survive_composition() {
        let compiler = StyleClassCascadeCompiler::new(catalog());
        let result =
            compiler.compile_class_source("w-[12vw] h-(--height)").expect("typed class values");
        assert_eq!(
            result.value(property("width")).and_then(CompiledStyleValue::style_length),
            Some(&crate::StyleLength::viewport_width(1_200))
        );
        let slot = result.value(property("height")).and_then(CompiledStyleValue::slot);
        assert_eq!(slot.expect("height slot").index(), 0);
        assert_eq!(result.slots().len(), 1);
        assert_eq!(
            result.value(property("width")),
            Some(&CompiledStyleValue::Length(crate::StyleLength::viewport_width(1_200)))
        );
    }

    #[test]
    fn malformed_classes_and_layers_publish_nothing() {
        let compiler = StyleClassCascadeCompiler::new(catalog());
        let error =
            compiler.compile_class_source("w-1 unknown-utility").expect_err("malformed classes");
        assert_eq!(error.kind(), StyleClassCascadeErrorKind::Utility);
        let mut layers = StyleCascadeInput::new();
        layers
            .push(
                StyleCascadeLayer::Inline,
                property("direction"),
                StyleValue::enum_member("not-a-direction"),
            )
            .expect("declaration");
        let error = compiler.compile_source("w-1", &layers).expect_err("malformed layer");
        assert_eq!(error.kind(), StyleClassCascadeErrorKind::Cascade);
    }
}
