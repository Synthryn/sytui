use super::*;

#[test]
fn identity_ignores_registration_order_and_alias_cycles_are_rejected() {
    let card = || StyleUtilityDefinition::alias("card", "p-1 bg-red");
    let pill = || StyleUtilityDefinition::alias("pill", "p-2");
    let mut registry = StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
    registry.register_utility(card()).expect("card");
    registry.register_utility(pill()).expect("pill");
    let mut reordered = StyleExtensionRegistry::with_namespace("plugin.test").expect("registry");
    reordered.register_utility(pill()).expect("pill");
    reordered.register_utility(card()).expect("card");
    assert_eq!(registry.identity(), reordered.identity());

    reordered
        .register_utility(StyleUtilityDefinition::alias("other", "card"))
        .expect("second alias");
    assert!(
        reordered.register_utility(StyleUtilityDefinition::alias("cycle", "other cycle")).is_err()
    );
}

#[test]
fn malformed_namespaces_and_selectors_are_rejected() {
    StyleExtensionRegistry::with_namespace("bad namespace").unwrap_err();
    let selector = StyleVariantDefinition::selector("dark", "body { color: red }");
    assert!(selector.validate().is_err());
}
