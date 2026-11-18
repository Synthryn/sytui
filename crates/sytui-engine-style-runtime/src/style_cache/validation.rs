use super::{keys::variant_contract, model::StyleCacheContext};
use crate::{StyleCatalog, StyleCatalogDependency};

pub(super) fn activate_token(
    catalog: &StyleCatalog,
    token: &crate::UtilityToken,
    context: StyleCacheContext,
) -> bool {
    let mut active = true;
    for prefix in token.prefixes() {
        let name = prefix.unescaped();
        // The typed compiler owns unknown and unsupported variant diagnostics.
        active &= activate_prefix(catalog, &name, context).unwrap_or(true);
    }
    active
}

/// Return whether a variant prefix is active in a context, or `None` when it is unsupported.
#[must_use]
pub fn activate_prefix(
    catalog: &StyleCatalog,
    name: &str,
    context: StyleCacheContext,
) -> Option<bool> {
    let contract = variant_contract(catalog, name)?;
    if !contract.is_supported() {
        return None;
    }
    Some(match contract.dependency() {
        StyleCatalogDependency::Capability
        | StyleCatalogDependency::Route
        | StyleCatalogDependency::ReducedMotion => context
            .environment_evidence
            .is_some_and(|environment| environment.evaluate(name).is_active()),
        StyleCatalogDependency::State => variant_active(name, context),
        StyleCatalogDependency::Viewport => responsive_variant_active(name, context),
        StyleCatalogDependency::Container => false,
        StyleCatalogDependency::None => true,
    })
}

fn variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    let Some(value) = context.variant_state(prefix) else { return false };
    value
        && (!matches!(prefix, "hover" | "group-hover" | "peer-hover")
            || context.local_mouse == Some(true))
}

fn responsive_variant_active(prefix: &str, context: StyleCacheContext) -> bool {
    if prefix.len() > crate::MAX_RESPONSIVE_VARIANT_NAME_BYTES {
        return false;
    }
    let Some(range) = crate::style_responsive_threshold::viewport_range(prefix) else {
        return false;
    };
    range.is_valid()
        && range.matches_current_viewport(context.viewport(), context.viewport_generation)
}

#[cfg(test)]
mod tests {
    use super::responsive_variant_active;
    use crate::{LayoutViewport, MAX_LAYOUT_DIMENSION, StyleCacheContext};

    #[test]
    fn viewport_activation_requires_current_bounded_evidence() {
        for (prefix, columns, generation, expected) in [
            ("sm", 639, 1, false),
            ("sm", 640, 1, true),
            ("max-sm", 639, 1, true),
            ("max-sm", 640, 1, false),
            ("min-640", 640, 1, true),
            ("sm", 640, 0, false),
            ("sm", MAX_LAYOUT_DIMENSION + 1, 1, false),
            ("max-0", 0, 1, false),
            ("min-4294967295", 640, 1, false),
        ] {
            let context = StyleCacheContext::new()
                .with_viewport(LayoutViewport { columns, rows: 24 }, generation);
            assert_eq!(responsive_variant_active(prefix, context), expected, "{prefix}");
        }
        assert!(!responsive_variant_active("sm", StyleCacheContext::new()));
        let context =
            StyleCacheContext::new().with_viewport(LayoutViewport { columns: 640, rows: 24 }, 1);
        let oversized = format!("min-{}640", "0".repeat(64));
        assert!(!responsive_variant_active(&oversized, context));
        let invalid_height = StyleCacheContext::new()
            .with_viewport(LayoutViewport { columns: 640, rows: MAX_LAYOUT_DIMENSION + 1 }, 1);
        assert!(!responsive_variant_active("sm", invalid_height));
    }
}
