use crate::{StyleInheritance, StyleRegistry, StyleSemanticColor};

use super::validation::schema_diagnostic;
use super::{
    StyleComputedStyle, StyleDeclarations, StyleDependencySet, StyleTheme, StyleThemeDiagnostic,
    StyleThemeDiagnosticCode, StyleThemeResolver, StyleTokenReference, StyleValue,
    StyleValueOrigin, StyleValueProvenance,
};

impl StyleThemeResolver<'_> {
    /// Resolve all registry properties with local declarations and an
    /// optional already-computed parent.
    pub fn resolve_style(
        &self,
        local: &StyleDeclarations,
        parent: Option<&StyleComputedStyle>,
    ) -> StyleComputedStyle {
        let mut computed = StyleComputedStyle {
            theme_generation: self.theme.generation(),
            theme_identity: self.theme.identity(),
            ..StyleComputedStyle::default()
        };
        if let Some(parent) = parent {
            computed.diagnostics.extend(parent.diagnostics().iter().cloned());
        }

        for entry in self.registry.entries() {
            let property = entry.id();
            let Some(source) = local.get(property) else {
                let mut dependencies = StyleDependencySet::new();
                self.inherit_or_initial(entry, parent, &mut computed, &mut dependencies);
                computed.property_dependencies.insert(property, dependencies.clone());
                computed.dependencies.extend(&dependencies);
                continue;
            };

            let mut dependencies = StyleDependencySet::new();
            let resolved = self.resolve_source(
                source,
                Some(property),
                &mut dependencies,
                &mut computed.diagnostics,
            );
            if let Some((value, token_chain)) = resolved {
                if entry.validate_value(&value).is_ok() {
                    let origin = if token_chain.is_empty() {
                        StyleValueOrigin::Local
                    } else {
                        StyleValueOrigin::ThemeToken
                    };
                    let mut provenance = StyleValueProvenance::new(origin);
                    provenance.token_chain = token_chain;
                    computed.values.insert(property, value);
                    computed.provenance.insert(property, provenance);
                    computed.property_dependencies.insert(property, dependencies.clone());
                    computed.dependencies.extend(&dependencies);
                } else {
                    computed.diagnostics.push(schema_diagnostic(property, &token_chain));
                    self.inherit_or_initial_with_fallback(
                        entry,
                        parent,
                        &mut computed,
                        &mut dependencies,
                    );
                    computed.property_dependencies.insert(property, dependencies.clone());
                    computed.dependencies.extend(&dependencies);
                }
            } else {
                self.inherit_or_initial_with_fallback(
                    entry,
                    parent,
                    &mut computed,
                    &mut dependencies,
                );
                computed.property_dependencies.insert(property, dependencies.clone());
                computed.dependencies.extend(&dependencies);
            }
        }

        for property in local.values().keys().filter(|id| self.registry.get(**id).is_none()) {
            computed.diagnostics.push(StyleThemeDiagnostic {
                code: StyleThemeDiagnosticCode::UnknownProperty,
                property: Some(*property),
                token: None,
                provenance: Vec::new(),
                message: format!(
                    "{}: property {} is absent from the style registry",
                    StyleThemeDiagnosticCode::UnknownProperty.as_str(),
                    property.get()
                ),
            });
        }
        computed
    }

    fn inherit_or_initial(
        &self,
        entry: &crate::StyleRegistryEntry,
        parent: Option<&StyleComputedStyle>,
        computed: &mut StyleComputedStyle,
        dependencies: &mut StyleDependencySet,
    ) {
        if entry.inheritance() == StyleInheritance::Inherited {
            if let Some(parent) = parent {
                if let (Some(value), Some(provenance)) =
                    (parent.value(entry.id()), parent.provenance(entry.id()))
                {
                    computed.values.insert(entry.id(), value.clone());
                    let mut inherited = provenance.clone();
                    inherited.origin = StyleValueOrigin::Inherited;
                    computed.provenance.insert(entry.id(), inherited);
                    if let Some(parent_dependencies) = parent.property_dependencies(entry.id()) {
                        dependencies.extend(parent_dependencies);
                    }
                    return;
                }
            }
        }
        if let StyleValue::SemanticColor(StyleSemanticColor::Token(name)) = entry.initial_value() {
            if let Ok(reference) = StyleTokenReference::named(name.clone()) {
                dependencies.tokens.insert(reference.clone());
                if self.theme.token(&reference).is_some() {
                    let mut diagnostics = Vec::new();
                    if let Some((value, token_chain)) = self.resolve_reference(
                        &reference,
                        Some(entry.id()),
                        dependencies,
                        &mut diagnostics,
                    ) {
                        if entry.validate_value(&value).is_ok() {
                            computed.values.insert(entry.id(), value);
                            let mut provenance =
                                StyleValueProvenance::new(StyleValueOrigin::ThemeToken);
                            provenance.token_chain = token_chain;
                            computed.provenance.insert(entry.id(), provenance);
                            computed.diagnostics.extend(diagnostics);
                            return;
                        }
                    }
                    computed.diagnostics.extend(diagnostics);
                }
            }
        }
        computed.values.insert(entry.id(), entry.initial_value().clone());
        computed
            .provenance
            .insert(entry.id(), StyleValueProvenance::new(StyleValueOrigin::Initial));
    }

    fn inherit_or_initial_with_fallback(
        &self,
        entry: &crate::StyleRegistryEntry,
        parent: Option<&StyleComputedStyle>,
        computed: &mut StyleComputedStyle,
        dependencies: &mut StyleDependencySet,
    ) {
        let attempted_chain =
            computed.diagnostics.last().map(|diagnostic| diagnostic.provenance.clone());
        self.inherit_or_initial(entry, parent, computed, dependencies);
        if let Some(provenance) = computed.provenance.get_mut(&entry.id()) {
            provenance.fallback = true;
            if let Some(chain) = attempted_chain {
                provenance.token_chain = chain;
            }
        }
    }
}
/// Resolve one node's style against a registry/theme pair.
pub fn resolve_style(
    registry: &StyleRegistry,
    theme: &StyleTheme,
    local: &StyleDeclarations,
    parent: Option<&StyleComputedStyle>,
) -> StyleComputedStyle {
    StyleThemeResolver::new(registry, theme).resolve_style(local, parent)
}
