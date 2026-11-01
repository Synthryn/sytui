use super::budget::{self, ThemeAccounting};
use super::token_resolution::ReferenceUse;
use super::{
    StyleDependencySet, StylePropertyId, StyleThemeDiagnostic, StyleThemeDiagnosticCode,
    StyleThemeResolver, StyleValue,
};
use crate::rich_style_budget::RichStyleMeasure;
use crate::{StylePaintColor, StyleSemanticColor};

impl StyleThemeResolver<'_> {
    pub(super) fn resolve_rich_colors<B: ThemeAccounting>(
        &self,
        value: &mut StyleValue,
        property: Option<StylePropertyId>,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<()>, B::Error> {
        match value {
            StyleValue::Gradient(Some(gradient)) => {
                for index in 0..gradient.stops().len() {
                    let StylePaintColor::Semantic(StyleSemanticColor::Token(name)) =
                        gradient.stops()[index].color()
                    else {
                        continue;
                    };
                    let Some(color) = self.resolve_rich_token(
                        name,
                        property,
                        dependencies,
                        diagnostics,
                        account,
                    )?
                    else {
                        return Ok(None);
                    };
                    let Ok(previous) = gradient.replace_color(index, color) else {
                        budget::path_diagnostic(
                            self.registry,
                            diagnostics,
                            StyleThemeDiagnosticCode::SchemaMismatch,
                            property,
                            (None, Vec::new()),
                            "invalid resolved rich color",
                            account,
                        )?;
                        return Ok(None);
                    };
                    retire_color(previous, account)?;
                }
            }
            StyleValue::Shadow(Some(shadow)) => {
                if let StylePaintColor::Semantic(StyleSemanticColor::Token(name)) = shadow.color() {
                    let Some(color) = self.resolve_rich_token(
                        name,
                        property,
                        dependencies,
                        diagnostics,
                        account,
                    )?
                    else {
                        return Ok(None);
                    };
                    let Ok(previous) = shadow.replace_color(color) else {
                        budget::path_diagnostic(
                            self.registry,
                            diagnostics,
                            StyleThemeDiagnosticCode::SchemaMismatch,
                            property,
                            (None, Vec::new()),
                            "invalid resolved rich color",
                            account,
                        )?;
                        return Ok(None);
                    };
                    retire_color(previous, account)?;
                }
            }
            _ => {}
        }
        Ok(Some(()))
    }

    fn resolve_rich_token<B: ThemeAccounting>(
        &self,
        name: &str,
        property: Option<StylePropertyId>,
        dependencies: &mut StyleDependencySet,
        diagnostics: &mut Vec<StyleThemeDiagnostic>,
        account: &mut B,
    ) -> Result<Option<StylePaintColor>, B::Error> {
        let Some(reference) = budget::named_reference(name, true, account)? else {
            budget::invalid_token_diagnostic(self.registry, diagnostics, property, name, account)?;
            return Ok(None);
        };
        let resolved = self.resolve_reference(
            &reference,
            property,
            ReferenceUse::Color,
            dependencies,
            diagnostics,
            account,
        )?;
        budget::release_reference(reference, true, account)?;
        let Some((value, path)) = resolved else {
            return Ok(None);
        };
        let bytes = if B::ACTIVE {
            super::rich_residency::token_vector_bytes(&path, RichStyleMeasure::Resident)
        } else {
            Some(0)
        };
        drop(path);
        if B::ACTIVE {
            account.release(bytes)?;
        }
        match value {
            StyleValue::Color(color) => Ok(Some(StylePaintColor::Rgba(color))),
            StyleValue::SemanticColor(color) => Ok(Some(StylePaintColor::Semantic(color))),
            _ => {
                budget::path_diagnostic(
                    self.registry,
                    diagnostics,
                    StyleThemeDiagnosticCode::SchemaMismatch,
                    property,
                    (None, Vec::new()),
                    "rich paint token does not resolve to a color",
                    account,
                )?;
                Ok(None)
            }
        }
    }
}

fn retire_color<B: ThemeAccounting>(
    color: StylePaintColor,
    account: &mut B,
) -> Result<(), B::Error> {
    let bytes = if B::ACTIVE { color.owned_capacity_bytes() } else { 0 };
    drop(color);
    if B::ACTIVE {
        account.release(Some(bytes))?;
    }
    Ok(())
}
