use super::{
    keys::variant_contract,
    model::{StyleCacheContext, StyleCacheError},
};
use crate::{StyleCatalog, StyleCatalogDependency};

pub(super) fn activate_token(
    catalog: &StyleCatalog,
    token: &crate::UtilityToken,
    context: StyleCacheContext,
) -> Result<bool, StyleCacheError> {
    let mut active = true;
    for prefix in token.prefixes() {
        let name = prefix.unescaped();
        let Some(contract) = variant_contract(catalog, &name) else {
            // The canonical typed compiler owns unknown-variant diagnostics.
            continue;
        };
        if !contract.is_supported() {
            // Preserve the compiler's stable unsupported-variant diagnostic.
            continue;
        }
        let predicate_active = match contract.dependency() {
            StyleCatalogDependency::Capability
            | StyleCatalogDependency::Route
            | StyleCatalogDependency::ReducedMotion => context
                .environment_evidence
                .is_some_and(|environment| environment.evaluate(&name).is_active()),
            StyleCatalogDependency::State => variant_active(&name, context),
            StyleCatalogDependency::Viewport => responsive_variant_active(&name, context),
            StyleCatalogDependency::Container => false,
            StyleCatalogDependency::None => true,
        };
        active &= predicate_active;
    }
    Ok(active)
}

fn variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    let Some(value) = context.variant_state(prefix) else { return false };
    value
        && (!matches!(prefix, "hover" | "group-hover" | "peer-hover")
            || context.local_mouse == Some(true))
}

fn responsive_variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    let Some(viewport) = context.viewport() else { return false };
    let Some(range) = responsive_range(prefix) else { return false };
    let variant = crate::ResponsiveVariant::viewport(1, prefix, range);
    let Ok(program) = crate::ResponsiveVariantProgram::compile(&[variant]) else { return false };
    program
        .evaluate(crate::ResponsiveVariantContext::new(viewport, context.viewport_generation))
        .is_active(1)
}

fn responsive_range(prefix: &str) -> Option<crate::ResponsiveRange> {
    let breakpoints = [("sm", 640), ("md", 768), ("lg", 1024), ("xl", 1280), ("2xl", 1536)];
    if let Some((_, width)) = breakpoints.iter().find(|(name, _)| *name == prefix) {
        return Some(crate::ResponsiveRange::width(Some(*width), None));
    }
    if let Some(name) = prefix.strip_prefix("max-") {
        let width = breakpoints
            .iter()
            .find(|(candidate, _)| *candidate == name)
            .map(|(_, width)| *width)
            .or_else(|| name.parse::<u32>().ok())?;
        let maximum = width.checked_sub(1)?;
        return Some(crate::ResponsiveRange::width(None, Some(maximum)));
    }
    if let Some(name) = prefix.strip_prefix("min-") {
        let width = breakpoints
            .iter()
            .find(|(candidate, _)| *candidate == name)
            .map(|(_, width)| *width)
            .or_else(|| name.parse::<u32>().ok())?;
        return Some(crate::ResponsiveRange::width(Some(width), None));
    }
    None
}
