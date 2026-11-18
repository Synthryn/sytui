use super::budget::{self, ThemeAccounting, Unaccounted, unaccounted};
use super::token_resolution::ReferenceUse;
use super::{
    StyleComputedStyle, StyleDeclarations, StyleDependencySet, StyleTheme, StyleThemeResolver,
    StyleTokenReference, StyleValue, StyleValueOrigin, StyleValueProvenance,
};
use crate::RichStyleMeasure;
use crate::style_value_residency::{btree_entry_bytes, is_rich, value_bytes};
use crate::{StyleInheritance, StyleRegistry, StyleSemanticColor};

impl StyleThemeResolver<'_> {
    /// Resolve all registry properties with local declarations and an optional parent.
    pub fn resolve_style(
        &self,
        local: &StyleDeclarations,
        parent: Option<&StyleComputedStyle>,
    ) -> StyleComputedStyle {
        unaccounted(self.resolve_style_inner(local, parent, &mut Unaccounted))
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn resolve_style_with_rich_budget(
        &self,
        local: &StyleDeclarations,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> crate::EngineResult<StyleComputedStyle> {
        let mut parent = Some(budget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let result = self.resolve_style_inner(local, None, &mut scope);
        let retained = match &result {
            Ok(value) => {
                value.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(budget::overflow)?
            }
            Err(_) => 0,
        };
        scope.finish(retained)?;
        result
    }

    fn resolve_style_inner<B: ThemeAccounting>(
        &self,
        local: &StyleDeclarations,
        parent: Option<&StyleComputedStyle>,
        account: &mut B,
    ) -> Result<StyleComputedStyle, B::Error> {
        let mut computed = StyleComputedStyle {
            theme_generation: self.theme.generation(),
            theme_identity: self.theme.identity(),
            ..StyleComputedStyle::default()
        };
        if let Some(parent) = parent {
            computed.diagnostics.extend(parent.diagnostics().iter().cloned());
        }
        for entry in self.registry.entries() {
            let tracked = B::ACTIVE
                && (budget::rich_property(self.registry, Some(entry.id()))
                    || computed.diagnostics.iter().any(|diagnostic| {
                        budget::rich_property(self.registry, diagnostic.property)
                    }));
            let checkpoint = account.checkpoint();
            let before = if tracked {
                computed.rich_style_bytes(RichStyleMeasure::Resident)
            } else {
                Some(0)
            };
            self.resolve_property(entry, local, parent, &mut computed, account)?;
            if tracked {
                let retained = computed
                    .rich_style_bytes(RichStyleMeasure::Resident)
                    .and_then(|bytes| bytes.checked_sub(before?));
                account.settle(checkpoint, retained)?;
            }
        }
        for property in local.values().keys().filter(|id| self.registry.get(**id).is_none()) {
            budget::unknown_property_diagnostic(
                self.registry,
                &mut computed.diagnostics,
                *property,
                account,
            )?;
        }
        Ok(computed)
    }

    fn resolve_property<B: ThemeAccounting>(
        &self,
        entry: &crate::StyleRegistryEntry,
        local: &StyleDeclarations,
        parent: Option<&StyleComputedStyle>,
        computed: &mut StyleComputedStyle,
        account: &mut B,
    ) -> Result<(), B::Error> {
        let property = entry.id();
        let rich = budget::rich_property(self.registry, Some(property));
        let mut dependencies = StyleDependencySet::new();
        if let Some(source) = local.get(property) {
            let resolved = self.resolve_source(
                source,
                Some(property),
                &mut dependencies,
                &mut computed.diagnostics,
                account,
            )?;
            if let Some((value, token_chain)) = resolved {
                let origin = if token_chain.is_empty() {
                    StyleValueOrigin::Local
                } else {
                    StyleValueOrigin::ThemeToken
                };
                let mut provenance = StyleValueProvenance::new(origin);
                provenance.token_chain = token_chain;
                insert_value(computed, property, value, rich, account)?;
                insert_provenance(computed, property, provenance, rich, account)?;
            } else {
                let attempted = if let Some(diagnostic) = computed.diagnostics.last() {
                    if B::ACTIVE && rich {
                        account.charge(super::rich_residency::token_vector_bytes(
                            &diagnostic.provenance,
                            RichStyleMeasure::Clone,
                        ))?;
                    }
                    Some(diagnostic.provenance.clone())
                } else {
                    None
                };
                self.inherit_or_initial(entry, parent, computed, &mut dependencies, account)?;
                if let Some(provenance) = computed.provenance.get_mut(&property) {
                    provenance.fallback = true;
                    if let Some(chain) = attempted {
                        let previous = core::mem::replace(&mut provenance.token_chain, chain);
                        let bytes = if B::ACTIVE && rich {
                            super::rich_residency::token_vector_bytes(
                                &previous,
                                RichStyleMeasure::Resident,
                            )
                        } else {
                            Some(0)
                        };
                        drop(previous);
                        if B::ACTIVE && rich {
                            account.release(bytes)?;
                        }
                    }
                }
            }
        } else {
            self.inherit_or_initial(entry, parent, computed, &mut dependencies, account)?;
        }
        attach_dependencies(computed, property, &dependencies, rich, account)
    }

    fn inherit_or_initial<B: ThemeAccounting>(
        &self,
        entry: &crate::StyleRegistryEntry,
        parent: Option<&StyleComputedStyle>,
        computed: &mut StyleComputedStyle,
        dependencies: &mut StyleDependencySet,
        account: &mut B,
    ) -> Result<(), B::Error> {
        let property = entry.id();
        let rich = budget::rich_property(self.registry, Some(property));
        if entry.inheritance() == StyleInheritance::Inherited {
            if let Some(parent) = parent {
                if let (Some(value), Some(provenance)) =
                    (parent.value(property), parent.provenance(property))
                {
                    let value = budget::clone_value(value, account)?;
                    insert_value(computed, property, value, rich, account)?;
                    if B::ACTIVE && rich {
                        account.charge(super::rich_residency::token_vector_bytes(
                            &provenance.token_chain,
                            RichStyleMeasure::Clone,
                        ))?;
                    }
                    let mut inherited = provenance.clone();
                    inherited.origin = StyleValueOrigin::Inherited;
                    insert_provenance(computed, property, inherited, rich, account)?;
                    if let Some(parent_dependencies) = parent.property_dependencies(property) {
                        budget::extend_dependencies(
                            dependencies,
                            parent_dependencies,
                            rich,
                            account,
                        )?;
                    }
                    return Ok(());
                }
            }
        }
        if let StyleValue::SemanticColor(StyleSemanticColor::Token(name)) = entry.initial_value() {
            if let Ok(reference) = StyleTokenReference::named(name.clone()) {
                budget::insert_dependency(dependencies, &reference, false, account)?;
                if self.theme.token(&reference).is_some() {
                    if let Some((value, token_chain)) = self.resolve_reference(
                        &reference,
                        Some(property),
                        ReferenceUse::Initial,
                        dependencies,
                        &mut computed.diagnostics,
                        account,
                    )? {
                        insert_value(computed, property, value, rich, account)?;
                        let mut provenance =
                            StyleValueProvenance::new(StyleValueOrigin::ThemeToken);
                        provenance.token_chain = token_chain;
                        insert_provenance(computed, property, provenance, rich, account)?;
                        return Ok(());
                    }
                }
            }
        }
        let mut initial = budget::clone_value(entry.initial_value(), account)?;
        let resolved = self
            .resolve_rich_colors(
                &mut initial,
                Some(property),
                dependencies,
                &mut computed.diagnostics,
                account,
            )?
            .is_some();
        if !resolved {
            let bytes =
                if B::ACTIVE { value_bytes(&initial, RichStyleMeasure::Resident) } else { Some(0) };
            initial = match initial {
                StyleValue::Gradient(_) => StyleValue::Gradient(None),
                StyleValue::Shadow(_) => StyleValue::Shadow(None),
                value => value,
            };
            if B::ACTIVE {
                account.release(bytes)?;
            }
        }
        insert_value(computed, property, initial, rich, account)?;
        let mut provenance = StyleValueProvenance::new(StyleValueOrigin::Initial);
        provenance.fallback = !resolved;
        insert_provenance(computed, property, provenance, rich, account)
    }
}

fn insert_value<B: ThemeAccounting>(
    computed: &mut StyleComputedStyle,
    property: crate::StylePropertyId,
    value: StyleValue,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    if B::ACTIVE && rich {
        account.charge(btree_entry_bytes::<crate::StylePropertyId, StyleValue>())?;
    }
    computed.values.insert(property, value);
    Ok(())
}

fn insert_provenance<B: ThemeAccounting>(
    computed: &mut StyleComputedStyle,
    property: crate::StylePropertyId,
    value: StyleValueProvenance,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    if B::ACTIVE && rich {
        account.charge(btree_entry_bytes::<crate::StylePropertyId, StyleValueProvenance>())?;
    }
    computed.provenance.insert(property, value);
    Ok(())
}

fn attach_dependencies<B: ThemeAccounting>(
    computed: &mut StyleComputedStyle,
    property: crate::StylePropertyId,
    dependencies: &StyleDependencySet,
    rich: bool,
    account: &mut B,
) -> Result<(), B::Error> {
    if B::ACTIVE && rich {
        account.charge(
            btree_entry_bytes::<crate::StylePropertyId, StyleDependencySet>().and_then(|bytes| {
                bytes.checked_add(dependencies.rich_storage_bytes(RichStyleMeasure::Clone)?)
            }),
        )?;
        for token in &dependencies.tokens {
            let already_rich = computed.property_dependencies.iter().any(|(id, values)| {
                computed.values.get(id).is_some_and(is_rich) && values.tokens.contains(token)
            });
            if !already_rich {
                let key_bytes = match computed.dependencies.tokens.get(token) {
                    Some(key) => key.rich_storage_bytes(RichStyleMeasure::Resident),
                    None => token.rich_storage_bytes(RichStyleMeasure::Clone),
                };
                account.charge(
                    btree_entry_bytes::<StyleTokenReference, ()>()
                        .and_then(|bytes| bytes.checked_add(key_bytes?)),
                )?;
            }
        }
    }
    computed.property_dependencies.insert(property, dependencies.clone());
    budget::extend_dependencies(&mut computed.dependencies, dependencies, false, account)
}

/// Resolve one node's style against a registry/theme pair.
#[must_use]
pub fn resolve_style(
    registry: &StyleRegistry,
    theme: &StyleTheme,
    local: &StyleDeclarations,
    parent: Option<&StyleComputedStyle>,
) -> StyleComputedStyle {
    StyleThemeResolver::new(registry, theme).resolve_style(local, parent)
}
