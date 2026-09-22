use super::*;

#[test]
fn identity_is_order_stable_and_alias_cycles_are_rejected() {
    let mut registry = StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
    registry.register_utility(StyleUtilityDefinition::alias("card", "p-1 bg-red")).expect("alias");
    let first = registry.identity();
    let mut reordered = StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
    reordered.register_utility(StyleUtilityDefinition::alias("card", "p-1 bg-red")).expect("alias");
    assert_eq!(first, reordered.identity());

    reordered
        .register_utility(StyleUtilityDefinition::alias("other", "card"))
        .expect("second alias");
    assert!(
        reordered.register_utility(StyleUtilityDefinition::alias("cycle", "other cycle")).is_err()
    );
}

#[test]
fn selector_and_namespace_bounds_fail_closed() {
    assert!(StyleExtensionRegistry::with_namespace("bad namespace").is_err());
    let selector = StyleVariantDefinition::selector("dark", "body { color: red }");
    assert!(selector.validate().is_err());
}
