//! Ordered utility-class composition over the typed style cascade.
//!
//! Classes are compiled once and submitted to the canonical cascade. This
//! boundary deliberately does not guess predicate state: prefixed utilities
//! are rejected until a later predicate boundary supplies activation evidence.

use std::fmt;

use crate::{
    ByteSpan, CompiledStyleValue, MAX_STYLE_CASCADE_DECLARATIONS, ParsedUtilityList, StyleCascade,
    StyleCascadeError, StyleCascadeErrorKind, StyleCascadeInput, StyleCascadeLayer,
    StyleCascadeTypedDeclaration, StyleCascadeTypedInput, StyleCatalog, StyleValueCompileError,
    StyleValueCompiler, UtilityParseError, UtilityToken, UtilityVariantPrefix,
};

/// Stable classification for class-cascade admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleClassCascadeErrorKind {
    /// A utility token or value was rejected by the typed compiler.
    Utility,
    /// A pre-admitted layer declaration was rejected by the cascade.
    Cascade,
    /// Class-list tokenization failed.
    Tokenizer,
    /// A prefixed utility has no evaluated predicate context yet.
    UnresolvedVariant,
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
    /// Class-list tokenization failed.
    Tokenizer(UtilityParseError),
    /// A prefixed utility was submitted without evaluated predicate context.
    UnresolvedVariant { span: ByteSpan, token: String },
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
            Self::Tokenizer(_) => StyleClassCascadeErrorKind::Tokenizer,
            Self::UnresolvedVariant { .. } => StyleClassCascadeErrorKind::UnresolvedVariant,
            Self::LimitExceeded(_) => StyleClassCascadeErrorKind::LimitExceeded,
        }
    }

    /// Return the underlying utility compiler error, when applicable.
    pub const fn utility(&self) -> Option<&StyleValueCompileError> {
        match self {
            Self::Utility(error) => Some(error),
            Self::Cascade(_)
            | Self::Tokenizer(_)
            | Self::UnresolvedVariant { .. }
            | Self::LimitExceeded(_) => None,
        }
    }

    /// Return the underlying cascade error, when applicable.
    pub const fn cascade(&self) -> Option<&StyleCascadeError> {
        match self {
            Self::Cascade(error) => Some(error),
            Self::Utility(_)
            | Self::Tokenizer(_)
            | Self::UnresolvedVariant { .. }
            | Self::LimitExceeded(_) => None,
        }
    }

    /// Return the source span associated with a tokenization or variant error.
    pub const fn span(&self) -> Option<ByteSpan> {
        match self {
            Self::Tokenizer(error) => Some(error.span()),
            Self::UnresolvedVariant { span, .. } => Some(*span),
            Self::Utility(_) | Self::Cascade(_) | Self::LimitExceeded(_) => None,
        }
    }

    /// Return the unresolved token spelling, when a predicate is missing.
    pub fn token(&self) -> Option<&str> {
        match self {
            Self::UnresolvedVariant { token, .. } => Some(token),
            Self::Utility(_) | Self::Cascade(_) | Self::Tokenizer(_) | Self::LimitExceeded(_) => {
                None
            }
        }
    }
}

impl fmt::Display for StyleClassCascadeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Utility(error) => error.fmt(formatter),
            Self::Cascade(error) => error.fmt(formatter),
            Self::Tokenizer(error) => error.fmt(formatter),
            Self::UnresolvedVariant { token, .. } => {
                write!(formatter, "utility variant context is unresolved for {token:?}")
            }
            Self::LimitExceeded(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for StyleClassCascadeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Utility(error) => Some(error),
            Self::Cascade(error) => Some(error),
            Self::Tokenizer(error) => Some(error),
            Self::UnresolvedVariant { .. } | Self::LimitExceeded(_) => None,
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

/// Alias for the canonical typed cascade winner used by class composition.
pub type StyleClassCascadeValue = crate::StyleCascadeTypedValue;
/// Alias for the canonical typed cascade result used by class composition.
pub type StyleClassCascadeResult = crate::TypedComputedStyle;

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

    /// Compile classes and compose them with declarations already present in
    /// `layers`. Classes always enter [`StyleCascadeLayer::Class`] in source
    /// order; component recipes and inline declarations remain separate.
    ///
    /// Prefixed utilities are rejected until an evaluated predicate context is
    /// supplied by the predicate-variant boundary. This fail-closed behavior
    /// prevents unknown context from becoming an active style.
    ///
    /// # Errors
    ///
    /// Returns an error when a class, prefixed utility, or supplied layer
    /// declaration is outside the bounded typed cascade contract.
    pub fn compile(
        &self,
        classes: &ParsedUtilityList,
        layers: &StyleCascadeInput,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        if let Some(token) = classes.iter().find(|token| !token.has_no_variants()) {
            return Err(unresolved_variant(token));
        }
        let compilation = StyleValueCompiler::new(self.catalog).compile_list(classes)?;
        self.compose(&compilation, layers)
    }

    /// Tokenize, compile, and compose one complete class-list source.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization, typed compilation, predicate
    /// admission, or layer admission fails.
    pub fn compile_source(
        &self,
        source: &str,
        layers: &StyleCascadeInput,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        let parsed =
            crate::tokenize_utility_list(source).map_err(StyleClassCascadeError::Tokenizer)?;
        self.compile(&parsed, layers)
    }

    /// Compile a parsed class list without additional declarations.
    ///
    /// # Errors
    ///
    /// Returns an error when a class token, value, or predicate is rejected.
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
    /// Returns an error when tokenization, typed value, or predicate admission
    /// fails.
    pub fn compile_class_source(
        &self,
        source: &str,
    ) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
        self.compile_source(source, &StyleCascadeInput::new())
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

        let mut input = StyleCascadeTypedInput::new();
        for declaration in layers.declarations() {
            let typed = if declaration.is_active() {
                StyleCascadeTypedDeclaration::new(
                    declaration.layer(),
                    declaration.property(),
                    CompiledStyleValue::Static(declaration.value().clone()),
                )
            } else {
                StyleCascadeTypedDeclaration::conditional(
                    declaration.layer(),
                    declaration.property(),
                    CompiledStyleValue::Static(declaration.value().clone()),
                    false,
                )
            };
            input.push_declaration(typed.with_priority(declaration.priority()))?;
        }
        for declaration in compilation.declarations() {
            input.push_declaration(StyleCascadeTypedDeclaration::with_token_provenance(
                StyleCascadeLayer::Class,
                declaration.property(),
                declaration.value().clone(),
                declaration.provenance().clone(),
            ))?;
        }
        input.set_slots(compilation.slots().iter().cloned())?;
        Ok(StyleCascade::new(self.catalog).resolve_typed(&input)?)
    }
}

/// Compile one parsed class list with existing cascade layers.
///
/// # Errors
///
/// Returns an error when a class, prefixed utility, or supplied layer
/// declaration is rejected.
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
/// Returns an error when tokenization, typed compilation, predicate admission,
/// or layer admission fails.
pub fn compile_style_class_source(
    catalog: &StyleCatalog,
    source: &str,
    layers: &StyleCascadeInput,
) -> Result<StyleClassCascadeResult, StyleClassCascadeError> {
    StyleClassCascadeCompiler::new(catalog).compile_source(source, layers)
}

fn unresolved_variant(token: &UtilityToken) -> StyleClassCascadeError {
    let span = token.prefixes().first().map_or(token.span(), UtilityVariantPrefix::span);
    StyleClassCascadeError::UnresolvedVariant { span, token: token.raw().to_owned() }
}

fn limit_error(message: &str) -> StyleClassCascadeError {
    StyleClassCascadeError::LimitExceeded(message.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        StyleCascadeLayer, StylePropertyId, StyleValue, canonical_style_catalog,
        tokenize_utility_list,
    };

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
            Some(&CompiledStyleValue::Static(StyleValue::SemanticColor(
                crate::StyleSemanticColor::Ansi16(4)
            )))
        );
        assert_eq!(
            classes.provenance(property("background-color")).expect("provenance").order(),
            2
        );
    }

    #[test]
    fn border_class_expansion_reuses_one_authored_order_per_utility() {
        let compiler = StyleClassCascadeCompiler::new(catalog());
        let result = compiler.compile_class_source("border-2 border-t-8").expect("classes");
        assert_eq!(
            result.provenance(property("border-top-width")).expect("top provenance").order(),
            2
        );
        assert_eq!(
            result.provenance(property("border-right-width")).expect("right provenance").order(),
            1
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
    }

    #[test]
    fn prefixed_utilities_fail_closed_without_predicate_context() {
        let error = StyleClassCascadeCompiler::new(catalog())
            .compile_class_source("hover:bg-red")
            .expect_err("unknown hover context");
        assert_eq!(error.kind(), StyleClassCascadeErrorKind::UnresolvedVariant);
        assert_eq!(error.token(), Some("hover:bg-red"));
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
