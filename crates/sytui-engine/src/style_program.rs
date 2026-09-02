//! Frontend-neutral style programs built from typed utility compilations.
//!
//! A program retains the typed utility declarations and runtime slots while
//! resolving the token-backed subset against one theme generation.  The
//! existing [`StyleThemeResolver`] remains the only token resolver; this
//! module only adapts compiled utility values to its declaration boundary.

use std::collections::{BTreeMap, BTreeSet};

use crate::{
    CompiledStyleValue, StyleCatalog, StyleComputedStyle, StyleDeclarations, StyleDependencySet,
    StylePropertyId, StyleTheme, StyleThemeIdentity, StyleValue, StyleValueCompilation,
    StyleValueSlot, StyleValueSource,
};

/// Maximum declarations retained by one style program.
pub const MAX_STYLE_PROGRAM_DECLARATIONS: usize = crate::MAX_CLASS_NAME_TOKENS;

/// A typed utility compilation plus its current theme-resolved view.
///
/// Programs do not retain frontend strings or recreate dynamic values.  The
/// original compilation keeps source provenance and local override slots;
/// `computed` contains the canonical static values and resolver fallbacks.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleProgram {
    compilation: StyleValueCompilation,
    computed: StyleComputedStyle,
    dependencies: StyleDependencySet,
    property_dependencies: BTreeMap<StylePropertyId, StyleDependencySet>,
    diagnostics: Vec<crate::StyleThemeDiagnostic>,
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

    /// Return declarations in source order.
    pub fn declarations(&self) -> &[crate::CompiledStyleDeclaration] {
        self.compilation.declarations()
    }

    /// Return runtime slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        self.compilation.slots()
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
        &self.dependencies
    }

    /// Return dependencies consulted for one property.
    pub fn property_dependencies(&self, property: StylePropertyId) -> Option<&StyleDependencySet> {
        self.property_dependencies.get(&property)
    }

    /// Return stable diagnostics from theme resolution.
    pub fn diagnostics(&self) -> &[crate::StyleThemeDiagnostic] {
        &self.diagnostics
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
        theme.invalidates_with_identity(
            &self.dependencies,
            self.theme_generation(),
            self.theme_identity(),
        )
    }

    /// Return whether one property's token dependency is stale for `theme`.
    pub fn is_property_stale(&self, theme: &StyleTheme, property: StylePropertyId) -> bool {
        self.property_dependencies(property).is_some_and(|dependencies| {
            theme.invalidates_with_identity(
                dependencies,
                self.theme_generation(),
                self.theme_identity(),
            )
        })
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
    let mut dependencies = StyleDependencySet::new();
    let mut property_dependencies: BTreeMap<StylePropertyId, StyleDependencySet> = BTreeMap::new();
    for declaration in compilation.declarations() {
        if let Some(source) = source_for(declaration.value()) {
            let resolution = resolver.resolve_value(&source);
            let property = declaration.property();
            let entry_dependencies = property_dependencies.entry(property).or_default();
            entry_dependencies.extend(resolution.dependencies());
            dependencies.extend(resolution.dependencies());
            local.set(declaration.property(), source);
        }
    }
    let computed = resolver.resolve_style(&local, None);
    let local_properties: BTreeSet<_> = property_dependencies.keys().copied().collect();
    let diagnostics = computed
        .diagnostics()
        .iter()
        .filter(|diagnostic| {
            diagnostic.property().is_some_and(|property| local_properties.contains(&property))
        })
        .cloned()
        .collect();
    StyleProgram {
        compilation: compilation.clone(),
        computed,
        dependencies,
        property_dependencies,
        diagnostics,
    }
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
