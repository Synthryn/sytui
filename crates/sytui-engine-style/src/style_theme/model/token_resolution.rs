use super::budget::{self, ThemeAccounting, Unaccounted, unaccounted};
use super::{
    MAX_STYLE_THEME_REFERENCE_DEPTH, StyleDependencySet, StylePropertyId, StyleTheme,
    StyleThemeDiagnostic, StyleThemeDiagnosticCode, StyleTokenReference, StyleTokenValue,
    StyleValue, StyleValueResolution, StyleValueSource,
};
use crate::RichStyleMeasure;
use crate::style_value_residency::btree_entry_bytes;
use crate::{StyleRegistry, StyleSemanticColor};
use std::collections::BTreeSet;

/// Resolves late-bound values against one canonical registry and theme.
#[derive(Debug)]
pub struct StyleThemeResolver<'a> {
    pub(super) registry: &'a StyleRegistry,
    pub(super) theme: &'a StyleTheme,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum ReferenceUse {
    Value,
    Color,
    Initial,
}

impl<'a> StyleThemeResolver<'a> {
    /// Construct a resolver for one registry/theme pair.
    #[must_use]
    pub const fn new(registry: &'a StyleRegistry, theme: &'a StyleTheme) -> Self {
        Self { registry, theme }
    }
}

impl StyleThemeResolver<'_> {
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn resolve_authoring_token_with_budget(
        &self,
        reference: &StyleTokenReference,
        color_only: bool,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> crate::EngineResult<Option<StyleValue>> {
        let mut parent = Some(budget);
        let mut account = budget::AuthoringAccounting(crate::RichStyleScope::new(&mut parent));
        let result = {
            let mut dependencies = StyleDependencySet::new();
            let mut diagnostics = Vec::new();
            let usage = if color_only { ReferenceUse::Color } else { ReferenceUse::Value };
            self.resolve_reference(
                reference,
                None,
                usage,
                &mut dependencies,
                &mut diagnostics,
                &mut account,
            )
            .map(|resolved| resolved.map(|(value, _path)| value))
        };
        let retained = match &result {
            Ok(Some(value)) => {
                crate::style_value_residency::owned_value_bytes(value, RichStyleMeasure::Resident)
            }
            _ => Some(0),
        };
        let Some(retained) = retained else {
            drop(result);
            account.0.finish(0)?;
            return Err(budget::overflow());
        };
        account.0.finish(retained)?;
        result
    }

    /// Resolve one token without applying a property schema.
    #[must_use]
    pub fn resolve_token(&self, reference: &StyleTokenReference) -> StyleValueResolution {
        let mut dependencies = StyleDependencySet::new();
        let mut diagnostics = Vec::new();
        let mut account = Unaccounted;
        let resolved = unaccounted(self.resolve_reference(
            reference,
            None,
            ReferenceUse::Value,
            &mut dependencies,
            &mut diagnostics,
            &mut account,
        ));
        let resolved = resolved.and_then(|(mut value, path)| {
            unaccounted(self.resolve_rich_colors(
                &mut value,
                None,
                &mut dependencies,
                &mut diagnostics,
                &mut account,
            ))?;
            Some((value, path))
        });
        resolution(resolved, dependencies, diagnostics)
    }

    /// Resolve one local value source without applying a property schema.
    pub fn resolve_value(&self, source: &StyleValueSource) -> StyleValueResolution {
        let mut dependencies = StyleDependencySet::new();
        let mut diagnostics = Vec::new();
        let resolved = unaccounted(self.resolve_source(
            source,
            None,
            &mut dependencies,
            &mut diagnostics,
            &mut Unaccounted,
        ));
        resolution(resolved, dependencies, diagnostics)
    }

    pub(super) fn resolve_source<B: ThemeAccounting>(
        &self,
        source: &StyleValueSource,
        property: Option<StylePropertyId>,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<(StyleValue, Vec<StyleTokenReference>)>, B::Error> {
        let resolved = match source {
            StyleValueSource::Token(reference) => self.resolve_reference(
                reference,
                property,
                ReferenceUse::Value,
                dependencies,
                diagnostics,
                account,
            )?,
            StyleValueSource::Literal(StyleValue::SemanticColor(StyleSemanticColor::Token(
                name,
            ))) if name != crate::style_catalog::CSS_INHERIT_BACKGROUND => {
                let rich = budget::rich_property(self.registry, property);
                let Some(reference) = budget::named_reference(name, rich, account)? else {
                    budget::invalid_token_diagnostic(
                        self.registry,
                        diagnostics,
                        property,
                        name,
                        account,
                    )?;
                    return Ok(None);
                };
                let result = self.resolve_reference(
                    &reference,
                    property,
                    ReferenceUse::Value,
                    dependencies,
                    diagnostics,
                    account,
                )?;
                budget::release_reference(reference, rich, account)?;
                result
            }
            StyleValueSource::Literal(value) => {
                if let Some(property) = property {
                    if self
                        .registry
                        .get(property)
                        .is_some_and(|entry| entry.validate_value(value).is_err())
                    {
                        budget::schema_diagnostic(
                            self.registry,
                            diagnostics,
                            property,
                            None,
                            Vec::new(),
                            account,
                        )?;
                        return Ok(None);
                    }
                }
                Some((budget::clone_value(value, account)?, Vec::new()))
            }
        };
        let Some((mut value, path)) = resolved else {
            return Ok(None);
        };
        if self
            .resolve_rich_colors(&mut value, property, dependencies, diagnostics, account)?
            .is_none()
        {
            let released = if B::ACTIVE {
                budget::tracked_value_bytes::<B>(&value, RichStyleMeasure::Resident).and_then(
                    |bytes| {
                        bytes.checked_add(super::rich_residency::token_vector_bytes(
                            &path,
                            RichStyleMeasure::Resident,
                        )?)
                    },
                )
            } else {
                Some(0)
            };
            drop(value);
            drop(path);
            if B::ACTIVE {
                account.release(released)?;
            }
            return Ok(None);
        }
        Ok(Some((value, path)))
    }

    pub(super) fn resolve_reference<B: ThemeAccounting>(
        &self,
        reference: &StyleTokenReference,
        property: Option<StylePropertyId>,
        usage: ReferenceUse,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<(StyleValue, Vec<StyleTokenReference>)>, B::Error> {
        let rich = B::UNSCOPED_VALUES
            || usage == ReferenceUse::Color
            || budget::rich_property(self.registry, property);
        let checkpoint = account.checkpoint();
        let before_dependencies = if B::ACTIVE && rich {
            dependencies.rich_storage_bytes(RichStyleMeasure::Resident)
        } else {
            Some(0)
        };
        let before_diagnostics = if B::ACTIVE {
            budget::diagnostic_bytes::<B>(self.registry, diagnostics)
        } else {
            Some(0)
        };
        let result = self.resolve_reference_inner(
            reference,
            property,
            usage,
            dependencies,
            diagnostics,
            account,
        )?;
        if B::ACTIVE {
            let after_dependencies = if rich {
                dependencies.rich_storage_bytes(RichStyleMeasure::Resident)
            } else {
                Some(0)
            };
            let after_diagnostics = budget::diagnostic_bytes::<B>(self.registry, diagnostics);
            let returned = match &result {
                Some((value, path)) => budget::tracked_value_bytes::<B>(
                    value,
                    RichStyleMeasure::Resident,
                )
                .and_then(|bytes| {
                    bytes.checked_add(if rich {
                        super::rich_residency::token_vector_bytes(path, RichStyleMeasure::Resident)?
                    } else {
                        0
                    })
                }),
                None => Some(0),
            };
            let retained = after_dependencies
                .and_then(|bytes| bytes.checked_sub(before_dependencies?))
                .and_then(|bytes| {
                    bytes.checked_add(after_diagnostics?.checked_sub(before_diagnostics?)?)
                })
                .and_then(|bytes| bytes.checked_add(returned?));
            account.settle(checkpoint, retained)?;
        }
        Ok(result)
    }

    /// Validate the literal a token chain ends in and return it with its chain.
    #[expect(
        clippy::too_many_arguments,
        reason = "one chain step needs the whole resolution state"
    )]
    fn resolve_literal<B: ThemeAccounting>(
        &self,
        value: &StyleValue,
        property: Option<StylePropertyId>,
        usage: ReferenceUse,
        root: StyleTokenReference,
        path: Vec<StyleTokenReference>,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<(StyleValue, Vec<StyleTokenReference>)>, B::Error> {
        if usage == ReferenceUse::Color
            && !matches!(value, StyleValue::Color(_) | StyleValue::SemanticColor(_))
        {
            budget::path_diagnostic(
                self.registry,
                diagnostics,
                StyleThemeDiagnosticCode::SchemaMismatch,
                property,
                (Some(root), path),
                "rich paint token does not resolve to a color",
                account,
            )?;
            return Ok(None);
        }
        if usage != ReferenceUse::Color {
            if let Some(property) = property {
                if self
                    .registry
                    .get(property)
                    .is_some_and(|entry| entry.validate_value(value).is_err())
                {
                    if usage == ReferenceUse::Value {
                        budget::schema_diagnostic(
                            self.registry,
                            diagnostics,
                            property,
                            Some(root),
                            path,
                            account,
                        )?;
                    }
                    return Ok(None);
                }
            }
        }
        return Ok(Some((budget::clone_value(value, account)?, path)));
    }

    fn resolve_reference_inner<B: ThemeAccounting>(
        &self,
        reference: &StyleTokenReference,
        property: Option<StylePropertyId>,
        usage: ReferenceUse,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<(StyleValue, Vec<StyleTokenReference>)>, B::Error> {
        let rich = B::UNSCOPED_VALUES
            || usage == ReferenceUse::Color
            || budget::rich_property(self.registry, property);
        let root = budget::clone_reference(reference, rich, account)?;
        let mut current = budget::clone_reference(&root, rich, account)?;
        let mut path = Vec::new();
        let mut path_charge = 0;
        let mut visited = BTreeSet::new();
        for _ in 0..MAX_STYLE_THEME_REFERENCE_DEPTH {
            budget::insert_dependency(dependencies, &current, rich, account)?;
            let already_visited = visited.contains(&current);
            if !already_visited {
                if B::ACTIVE && rich {
                    account.charge(btree_entry_bytes::<StyleTokenReference, ()>())?;
                }
                visited.insert(budget::clone_reference(&current, rich, account)?);
            }
            if B::ACTIVE && rich {
                account.vector(&mut path, 1, &mut path_charge)?;
            }
            path.push(budget::clone_reference(&current, rich, account)?);
            if already_visited {
                budget::path_diagnostic(
                    self.registry,
                    diagnostics,
                    StyleThemeDiagnosticCode::Cycle,
                    property,
                    (Some(root), path),
                    "reference cycle",
                    account,
                )?;
                return Ok(None);
            }
            let Some(value) = self.theme.token(&current) else {
                budget::path_diagnostic(
                    self.registry,
                    diagnostics,
                    StyleThemeDiagnosticCode::Unresolved,
                    property,
                    (Some(root), path),
                    "unresolved token",
                    account,
                )?;
                return Ok(None);
            };
            let next = match value {
                StyleTokenValue::Reference(next) => budget::clone_reference(next, rich, account)?,
                StyleTokenValue::Literal(StyleValue::SemanticColor(StyleSemanticColor::Token(
                    name,
                ))) => {
                    let Some(next) = budget::named_reference(name, rich, account)? else {
                        budget::path_diagnostic(
                            self.registry,
                            diagnostics,
                            StyleThemeDiagnosticCode::Unresolved,
                            property,
                            (Some(root), path),
                            "invalid semantic color token",
                            account,
                        )?;
                        return Ok(None);
                    };
                    next
                }
                StyleTokenValue::Literal(value) => {
                    return self.resolve_literal(
                        value,
                        property,
                        usage,
                        root,
                        path,
                        diagnostics,
                        account,
                    );
                }
            };
            let previous = core::mem::replace(&mut current, next);
            budget::release_reference(previous, rich, account)?;
        }
        budget::insert_dependency(dependencies, &current, rich, account)?;
        if B::ACTIVE && rich {
            account.vector(&mut path, 1, &mut path_charge)?;
        }
        path.push(current);
        budget::path_diagnostic(
            self.registry,
            diagnostics,
            StyleThemeDiagnosticCode::DepthExceeded,
            property,
            (Some(root), path),
            "reference depth exceeded",
            account,
        )?;
        Ok(None)
    }
}

fn resolution(
    resolved: Option<(StyleValue, Vec<StyleTokenReference>)>,
    dependencies: StyleDependencySet,
    diagnostics: Vec<StyleThemeDiagnostic>,
) -> StyleValueResolution {
    let (value, token_chain) = match resolved {
        Some((value, path)) => (Some(value), path),
        None => (None, Vec::new()),
    };
    StyleValueResolution { value, dependencies, diagnostics, token_chain }
}

/// Resolve one token against a registry/theme pair.
#[must_use]
pub fn resolve_style_token(
    registry: &StyleRegistry,
    theme: &StyleTheme,
    reference: &StyleTokenReference,
) -> StyleValueResolution {
    StyleThemeResolver::new(registry, theme).resolve_token(reference)
}
