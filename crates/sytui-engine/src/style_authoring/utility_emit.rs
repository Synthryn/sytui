use super::{
    AuthoringError, AuthoringResult, colors::Colors, layer::Layer, utility::Prepared, utility_color,
};
use crate::rich_style_budget::{RichStyleMeasure, RichStyleScope};
use crate::style_value_compiler::compiled_bytes;
use crate::{
    CompiledStyleDeclaration, CompiledStyleValue, LayoutLength, RichStyleBudget, StyleCatalog,
    StyleValue,
};

// The enclosing assembly transaction drops its layers and color caches before
// settling a failed scope; no partially applied layer is published.
pub(super) fn apply(
    prepared: Vec<Prepared>,
    catalog: &StyleCatalog,
    colors: &mut Colors<'_>,
    layer: &mut Layer<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<bool> {
    let prepared_bytes =
        prepared.capacity().checked_mul(core::mem::size_of::<Prepared>()).ok_or_else(overflow)?;
    let mut legacy_grow = false;
    for prepared in prepared {
        let Prepared { source, compilation, active, .. } = prepared;
        let provenance = compilation
            .declarations()
            .first()
            .ok_or(AuthoringError::invalid("empty utility compilation"))?
            .provenance();
        let raw = source
            .get(provenance.body().as_range())
            .ok_or(AuthoringError::invalid("utility body span"))?;
        let decoded = if raw.contains('\\') {
            budget.reserve(raw.len())?;
            Some(crate::style_utility::unescape(raw))
        } else {
            None
        };
        let body = decoded.as_deref().unwrap_or(raw);
        validate_body(body)?;
        if active {
            match body {
                "grow" => legacy_grow = true,
                "grow-0" => legacy_grow = false,
                _ => {}
            }
        }
        let declarations = compilation.into_declarations_admitted(budget)?;
        let declaration_bytes = declarations
            .capacity()
            .checked_mul(core::mem::size_of::<CompiledStyleDeclaration>())
            .ok_or_else(overflow)?;
        for declaration in declarations {
            let (property, value) = declaration.into_value_admitted(budget)?;
            let entry = catalog.get(property).ok_or(AuthoringError::invalid("utility property"))?;
            if let Some(value) = normalize(body, entry.name(), value, active, colors, budget)? {
                layer.set_property(property, value, budget)?;
            }
        }
        budget.release_after_drop(declaration_bytes)?;
        let decoded_bytes = decoded.as_ref().map_or(0, String::capacity);
        drop(decoded);
        budget.release_after_drop(decoded_bytes)?;
        let source_bytes = source.capacity();
        drop(source);
        budget.release_after_drop(source_bytes)?;
    }
    budget.release_after_drop(prepared_bytes)?;
    Ok(legacy_grow)
}

fn validate_body(body: &str) -> AuthoringResult<()> {
    if matches!(body, "pointer-events-auto" | "pointer-events-none") {
        return Err(AuthoringError::Unsupported("pointer-events utility spelling"));
    }
    if body.starts_with("opacity-") && body.ends_with('%') {
        return Err(AuthoringError::invalid("opacity utility percentage"));
    }
    Ok(())
}

enum Action {
    Keep,
    Replace(StyleValue),
    Discard,
}

fn normalize(
    body: &str,
    property: &str,
    value: CompiledStyleValue,
    active: bool,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Option<StyleValue>> {
    let action = value_action(body, property, &value, active, colors, budget);
    if matches!(action, Ok(Action::Keep)) {
        if let CompiledStyleValue::Static(value) = value {
            return Ok(Some(value));
        }
        return Err(AuthoringError::invalid("static utility ownership"));
    }
    let bytes = compiled_bytes(&value, RichStyleMeasure::Resident).ok_or_else(overflow)?;
    drop(value);
    budget.release_after_drop(bytes)?;
    match action? {
        Action::Replace(value) => Ok(Some(value)),
        Action::Discard => Ok(None),
        Action::Keep => Err(AuthoringError::invalid("static utility ownership")),
    }
}

fn value_action(
    body: &str,
    property: &str,
    value: &CompiledStyleValue,
    active: bool,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Action> {
    if crate::style_ir::StyleIR::retained_property_name(property).is_none() {
        return Err(AuthoringError::Unsupported("retained utility property"));
    }
    match value {
        CompiledStyleValue::Slot(_) => Err(AuthoringError::Unsupported("dynamic utility value")),
        CompiledStyleValue::Length(length) => {
            let length = match length {
                crate::StyleLength::Layout(value) => *value,
                crate::StyleLength::PixelLogical(1)
                    if matches!(body, "w-px" | "h-px" | "width-px" | "height-px" | "size-px") =>
                {
                    LayoutLength::Fixed(1)
                }
                crate::StyleLength::Viewport { basis_points: 10_000, .. }
                    if matches!(
                        body,
                        "w-screen" | "h-screen" | "width-screen" | "height-screen"
                    ) =>
                {
                    LayoutLength::Percent(10_000)
                }
                _ => {
                    return Err(AuthoringError::Unsupported("contextual authoring utility length"));
                }
            };
            Ok(if active { Action::Replace(StyleValue::Length(length)) } else { Action::Discard })
        }
        CompiledStyleValue::Static(value) => {
            if let Some(plan) = utility_color::plan(body, property, value)? {
                plan.validate(colors)?;
                return if active {
                    plan.resolve(colors, budget).map(Action::Replace)
                } else {
                    Ok(Action::Discard)
                };
            }
            Ok(if active { Action::Keep } else { Action::Discard })
        }
    }
}

fn overflow() -> crate::EngineError {
    crate::EngineError::invalid_input("utility execution storage overflowed")
}
