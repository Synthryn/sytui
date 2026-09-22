use std::collections::BTreeSet;

use crate::{StyleRegistry, StyleSemanticColor};

use super::validation::path_diagnostic;
use super::{
    MAX_STYLE_THEME_REFERENCE_DEPTH, StyleDependencySet, StylePropertyId, StyleTheme,
    StyleThemeDiagnostic, StyleThemeDiagnosticCode, StyleTokenReference, StyleTokenValue,
    StyleValue, StyleValueResolution, StyleValueSource,
};

/// Resolves late-bound values against one canonical registry and theme.
pub struct StyleThemeResolver<'a> {
    pub(super) registry: &'a StyleRegistry,
    pub(super) theme: &'a StyleTheme,
}

impl<'a> StyleThemeResolver<'a> {
    /// Construct a resolver for one registry/theme pair.
    pub const fn new(registry: &'a StyleRegistry, theme: &'a StyleTheme) -> Self {
        Self { registry, theme }
    }
}

impl StyleThemeResolver<'_> {
    /// Resolve one token without applying a property schema.
    pub fn resolve_token(&self, reference: &StyleTokenReference) -> StyleValueResolution {
        let mut dependencies = StyleDependencySet::new();
        let mut diagnostics = Vec::new();
        let resolved = self.resolve_reference(reference, None, &mut dependencies, &mut diagnostics);
        let (value, token_chain) = match resolved {
            Some((value, path)) => (Some(value), path),
            None => (None, Vec::new()),
        };
        StyleValueResolution { value, dependencies, diagnostics, token_chain }
    }

    /// Resolve one local value source without applying a property schema.
    pub fn resolve_value(&self, source: &StyleValueSource) -> StyleValueResolution {
        let mut dependencies = StyleDependencySet::new();
        let mut diagnostics = Vec::new();
        let resolved = self.resolve_source(source, None, &mut dependencies, &mut diagnostics);
        let (value, token_chain) = match resolved {
            Some((value, path)) => (Some(value), path),
            None => (None, Vec::new()),
        };
        StyleValueResolution { value, dependencies, diagnostics, token_chain }
    }
}

impl StyleThemeResolver<'_> {
    pub(super) fn resolve_source(
        &self,
        source: &StyleValueSource,
        property: Option<StylePropertyId>,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
    ) -> Option<(StyleValue, Vec<StyleTokenReference>)> {
        match source {
            StyleValueSource::Token(reference) => {
                self.resolve_reference(reference, property, dependencies, diagnostics)
            }
            StyleValueSource::Literal(StyleValue::SemanticColor(StyleSemanticColor::Token(
                name,
            ))) => {
                let Ok(reference) = StyleTokenReference::named(name.clone()) else {
                    diagnostics.push(StyleThemeDiagnostic {
                        code: StyleThemeDiagnosticCode::Unresolved,
                        property,
                        token: None,
                        provenance: Vec::new(),
                        message: format!(
                            "{}: semantic color token {:?} is invalid",
                            StyleThemeDiagnosticCode::Unresolved.as_str(),
                            name
                        ),
                    });
                    return None;
                };
                self.resolve_reference(&reference, property, dependencies, diagnostics)
            }
            StyleValueSource::Literal(value) => Some((value.clone(), Vec::new())),
        }
    }

    pub(super) fn resolve_reference(
        &self,
        reference: &StyleTokenReference,
        property: Option<StylePropertyId>,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
    ) -> Option<(StyleValue, Vec<StyleTokenReference>)> {
        let root = reference.clone();
        let mut current = root.clone();
        let mut path = Vec::new();
        let mut visited = BTreeSet::new();

        for _ in 0..MAX_STYLE_THEME_REFERENCE_DEPTH {
            dependencies.tokens.insert(current.clone());
            let already_visited = !visited.insert(current.clone());
            path.push(current.clone());
            if already_visited {
                diagnostics.push(path_diagnostic(
                    StyleThemeDiagnosticCode::Cycle,
                    property,
                    Some(root),
                    path,
                    "reference cycle",
                ));
                return None;
            }
            let Some(value) = self.theme.token(&current) else {
                diagnostics.push(path_diagnostic(
                    StyleThemeDiagnosticCode::Unresolved,
                    property,
                    Some(root),
                    path,
                    "unresolved token",
                ));
                return None;
            };
            match value {
                StyleTokenValue::Reference(next) => current = next.clone(),
                StyleTokenValue::Literal(StyleValue::SemanticColor(StyleSemanticColor::Token(
                    name,
                ))) => {
                    let Ok(next) = StyleTokenReference::named(name.clone()) else {
                        diagnostics.push(path_diagnostic(
                            StyleThemeDiagnosticCode::Unresolved,
                            property,
                            Some(root),
                            path,
                            "invalid semantic color token",
                        ));
                        return None;
                    };
                    current = next;
                }
                StyleTokenValue::Literal(value) => return Some((value.clone(), path)),
            }
        }
        dependencies.tokens.insert(current.clone());
        path.push(current);
        diagnostics.push(path_diagnostic(
            StyleThemeDiagnosticCode::DepthExceeded,
            property,
            Some(root),
            path,
            "reference depth exceeded",
        ));
        None
    }
}

/// Resolve one token against a registry/theme pair.
pub fn resolve_style_token(
    registry: &StyleRegistry,
    theme: &StyleTheme,
    reference: &StyleTokenReference,
) -> StyleValueResolution {
    StyleThemeResolver::new(registry, theme).resolve_token(reference)
}
