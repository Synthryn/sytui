use super::{
    AuthoringError, AuthoringResult,
    colors::Colors,
    conditions::Conditions,
    emit,
    fields::{self, Fields},
    layer::Layer,
    patch::Patch,
    predicate,
    theme::Theme,
};
use crate::StyleCacheContext;
use crate::rich_style_budget::RichStyleScope;
use sytui_protocol::StyleAuthoringValue;

pub(super) fn apply(
    name: Option<&str>,
    theme: &Theme<'_>,
    context: StyleCacheContext,
    conditions: &Conditions<'_>,
    layer: &mut Layer<'_>,
    colors: &mut Colors<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<()> {
    let Some(name) = name else {
        return Ok(());
    };
    let recipes = theme.recipes.as_ref().ok_or(AuthoringError::invalid("recipe reference"))?;
    let mut selected = None;
    for entry in recipes.clone() {
        let entry = entry?;
        if entry.key == name {
            selected = Some(entry.value);
            break;
        }
    }
    let selected = selected.ok_or(AuthoringError::invalid("recipe reference"))?;
    let mut recipe = Fields::read(
        fields::record(selected, "recipe")?,
        ["base", "variants", "compoundVariants"],
        "recipe",
    )?;
    if let Some(base) = recipe.take(0) {
        emit::apply(Patch::read(fields::record(base, "recipe base")?)?, layer, colors, budget)?;
    }
    for index in 1..=2 {
        let Some(values) = recipe.take(index) else {
            continue;
        };
        let StyleAuthoringValue::List(variants) = values else {
            return Err(AuthoringError::invalid("recipe variants"));
        };
        for variant in variants {
            let mut variant = Fields::read(
                fields::record(variant?, "variant")?,
                ["name", "when", "style"],
                "variant",
            )?;
            let when = fields::record(variant.require(1)?, "variant predicate")?;
            if predicate::matches(when, context, conditions)? {
                let patch = Patch::read(fields::record(variant.require(2)?, "variant style")?)?;
                emit::apply(patch, layer, colors, budget)?;
            }
        }
    }
    Ok(())
}
