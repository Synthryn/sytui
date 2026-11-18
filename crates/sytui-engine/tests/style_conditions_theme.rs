#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::collections::BTreeMap;

use sytui_engine::{
    MAX_THEME_RESOLUTION_DEPTH, MAX_THEME_SCOPE_DEPTH, MAX_THEME_SCOPE_VARIABLES, ROOT_THEME_SCOPE,
    ThemeConsumer, ThemeScopeDiagnosticCode, ThemeScopeError, ThemeScopeId, ThemeScopeUpdate,
    ThemeScopes,
};

fn id(raw: u32) -> ThemeScopeId {
    ThemeScopeId::new(raw)
}

fn vars(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
    entries.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
}

fn update(scope: u32, parent: u32, entries: &[(&str, &str)]) -> ThemeScopeUpdate {
    ThemeScopeUpdate { scope: id(scope), parent: id(parent), variables: vars(entries) }
}

fn scopes(updates: &[ThemeScopeUpdate]) -> ThemeScopes {
    let mut scopes = ThemeScopes::new();
    for u in updates {
        scopes.apply(u.clone()).expect("scope");
    }
    scopes
}

fn value(scopes: &ThemeScopes, scope: u32, name: &str) -> Option<String> {
    scopes.resolve_variable(id(scope), name).expect("resolve").value
}

fn text(scopes: &ThemeScopes, scope: u32, source: &str) -> Option<String> {
    scopes.resolve_text(id(scope), source).expect("resolve").value
}

#[test]
fn nested_scopes_inherit_and_override() {
    let s = scopes(&[
        update(0, 0, &[("--color", "red"), ("--gap", "1")]),
        update(1, 0, &[("--color", "blue")]),
        update(2, 1, &[("--extra", "x")]),
        update(3, 2, &[("--gap", "3")]),
    ]);
    assert_eq!(value(&s, 0, "--color").as_deref(), Some("red"));
    assert_eq!(value(&s, 1, "--color").as_deref(), Some("blue"));
    assert_eq!(value(&s, 2, "--color").as_deref(), Some("blue"), "inherits the nearest override");
    assert_eq!(value(&s, 3, "--color").as_deref(), Some("blue"));
    assert_eq!(value(&s, 2, "--gap").as_deref(), Some("1"));
    assert_eq!(value(&s, 3, "--gap").as_deref(), Some("3"));
    assert_eq!(value(&s, 1, "--extra"), None, "a parent never sees child declarations");
    assert_eq!(value(&s, 3, "--extra").as_deref(), Some("x"));
    assert_eq!(s.parent(id(3)), Some(id(2)));
    assert_eq!(s.parent(ROOT_THEME_SCOPE), Some(ROOT_THEME_SCOPE));
}

#[test]
fn references_substitute_in_the_declaring_scope_like_css() {
    let s = scopes(&[
        update(0, 0, &[("--base", "red"), ("--accent", "var(--base)")]),
        update(1, 0, &[("--base", "blue")]),
        update(2, 0, &[("--base", "green"), ("--accent", "var(--base)")]),
    ]);
    assert_eq!(value(&s, 0, "--accent").as_deref(), Some("red"));
    assert_eq!(
        value(&s, 1, "--accent").as_deref(),
        Some("red"),
        "inherited --accent was substituted where it was declared"
    );
    assert_eq!(value(&s, 2, "--accent").as_deref(), Some("green"), "a redeclaration re-binds");
    assert_eq!(text(&s, 1, "1px solid var(--base)").as_deref(), Some("1px solid blue"));
    assert_eq!(
        text(&s, 1, "calc(var(--base) + var(--base))").as_deref(),
        Some("calc(blue + blue)")
    );
    assert_eq!(text(&s, 1, "no references (here)").as_deref(), Some("no references (here)"));
    assert_eq!(text(&s, 1, "devar(--base)").as_deref(), Some("devar(--base)"));
}

#[test]
fn fallbacks_apply_to_missing_variables_and_nest() {
    let s = scopes(&[update(0, 0, &[("--have", "yes")])]);
    assert_eq!(text(&s, 0, "var(--missing, 1px)").as_deref(), Some("1px"));
    assert_eq!(text(&s, 0, "var(--have, 1px)").as_deref(), Some("yes"));
    assert_eq!(text(&s, 0, "var(--a, var(--b, deep))").as_deref(), Some("deep"));
    assert_eq!(text(&s, 0, "var(--a, var(--have))").as_deref(), Some("yes"));
    assert_eq!(text(&s, 0, "var(--a, rgb(1, 2, 3))").as_deref(), Some("rgb(1, 2, 3)"));
    assert_eq!(text(&s, 0, "var(--a,)").as_deref(), Some(""), "an empty fallback is valid");
    let missing = s.resolve_text(id(0), "var(--missing)").expect("resolve");
    assert_eq!(missing.value, None);
    assert_eq!(missing.diagnostics[0].code, ThemeScopeDiagnosticCode::Missing);
    assert_eq!(missing.diagnostics[0].name, "--missing");
    for malformed in ["var(--a", "var(a)", "var()", "var(--)"] {
        let resolved = s.resolve_text(id(0), malformed).expect("resolve");
        assert_eq!(resolved.value, None, "{malformed}");
        assert_eq!(resolved.diagnostics[0].code, ThemeScopeDiagnosticCode::InvalidReference);
    }
}

#[test]
fn cycles_are_invalid_with_fallback_semantics_and_diagnostics() {
    let s = scopes(&[update(
        0,
        0,
        &[
            ("--a", "var(--b)"),
            ("--b", "var(--a)"),
            ("--self", "var(--self)"),
            ("--x", "var(--y)"),
            ("--y", "var(--z)"),
            ("--z", "var(--x)"),
            ("--soft", "var(--soft2, rescue)"),
            ("--soft2", "var(--soft, rescue)"),
            ("--reader", "var(--a, ok)"),
            ("--plain", "fine"),
        ],
    )]);
    for name in ["--a", "--b", "--self", "--x", "--y", "--z"] {
        let resolved = s.resolve_variable(id(0), name).expect("resolve");
        assert_eq!(resolved.value, None, "{name} is invalid at computed-value time");
        assert!(
            resolved.diagnostics.iter().any(|d| d.code == ThemeScopeDiagnosticCode::Cycle),
            "{name} reports a cycle"
        );
    }
    // A cycle member stays invalid even though its own fallback could succeed.
    assert_eq!(value(&s, 0, "--soft"), None);
    assert_eq!(value(&s, 0, "--soft2"), None);
    // Readers use the fallback of the var() that touches the cycle.
    assert_eq!(text(&s, 0, "var(--a, fallback)").as_deref(), Some("fallback"));
    assert_eq!(value(&s, 0, "--reader").as_deref(), Some("ok"));
    assert_eq!(text(&s, 0, "var(--self, 1) var(--plain)").as_deref(), Some("1 fine"));
    assert_eq!(value(&s, 0, "--plain").as_deref(), Some("fine"));
    // A parent's value binds in the parent, so a child redeclaring what it reads is no cycle.
    let cross = scopes(&[
        update(0, 0, &[("--p", "var(--q)"), ("--q", "base")]),
        update(1, 0, &[("--q", "var(--p)")]),
    ]);
    assert_eq!(value(&cross, 0, "--p").as_deref(), Some("base"));
    assert_eq!(value(&cross, 1, "--q").as_deref(), Some("base"));
}

#[test]
fn resolution_depth_is_bounded() {
    let mut entries = vec![("--v0".to_owned(), "end".to_owned())];
    for index in 1..=MAX_THEME_RESOLUTION_DEPTH + 8 {
        entries.push((format!("--v{index}"), format!("var(--v{})", index - 1)));
    }
    let variables = entries.into_iter().collect();
    let mut s = ThemeScopes::new();
    s.apply(ThemeScopeUpdate { scope: ROOT_THEME_SCOPE, parent: ROOT_THEME_SCOPE, variables })
        .expect("root");
    assert_eq!(
        value(&s, 0, &format!("--v{}", MAX_THEME_RESOLUTION_DEPTH - 2)).as_deref(),
        Some("end")
    );
    let deep = s
        .resolve_variable(id(0), &format!("--v{}", MAX_THEME_RESOLUTION_DEPTH + 8))
        .expect("resolve");
    assert_eq!(deep.value, None);
    assert_eq!(deep.diagnostics[0].code, ThemeScopeDiagnosticCode::Depth);
}

#[test]
fn value_updates_bump_generation_and_dirty_only_readers_through_the_scope() {
    let mut s = scopes(&[
        update(0, 0, &[("--color", "red"), ("--gap", "1"), ("--alias", "var(--color)")]),
        update(1, 0, &[]),
        update(2, 1, &[("--color", "shadow")]),
        update(3, 0, &[]),
    ]);
    let (root_c, inherit_c, shadow_c, gap_c, alias_c, sibling_c) = (
        ThemeConsumer(1),
        ThemeConsumer(2),
        ThemeConsumer(3),
        ThemeConsumer(4),
        ThemeConsumer(5),
        ThemeConsumer(6),
    );
    s.resolve_variable_watched(root_c, id(0), "--color").expect("watch");
    s.resolve_variable_watched(inherit_c, id(1), "--color").expect("watch");
    s.resolve_variable_watched(shadow_c, id(2), "--color").expect("watch");
    s.resolve_variable_watched(gap_c, id(1), "--gap").expect("watch");
    s.resolve_text_watched(alias_c, id(1), "var(--alias)").expect("watch");
    s.resolve_variable_watched(sibling_c, id(3), "--color").expect("watch");
    let before = s.generation(id(2)).expect("generation");

    let changed = s
        .apply(update(0, 0, &[("--color", "green"), ("--gap", "1"), ("--alias", "var(--color)")]))
        .expect("update");
    assert!(changed.changed && changed.value_only);
    assert_eq!(changed.names, vec!["--color".to_owned()]);
    assert_eq!(
        changed.dirty,
        vec![root_c, inherit_c, alias_c, sibling_c],
        "the shadowing scope and the unrelated name are untouched"
    );
    assert!(changed.generation > before);
    assert_eq!(
        s.generation(id(1)),
        Some(changed.generation),
        "descendants see the newer effective generation"
    );
    assert_eq!(
        value(&s, 1, "--alias").as_deref(),
        Some("green"),
        "late binding: no recompile needed"
    );
    assert_eq!(value(&s, 2, "--color").as_deref(), Some("shadow"));

    // Updating a scope below only dirties readers at or below it.
    let shadow = s.apply(update(2, 1, &[("--color", "darker")])).expect("update");
    assert_eq!(shadow.dirty, vec![shadow_c]);
    let child = s.apply(update(1, 0, &[("--gap", "9")])).expect("update");
    assert_eq!(child.dirty, vec![gap_c], "other names and the shadowed reader are not dirtied");
    let removal = s.apply(update(1, 0, &[])).expect("update");
    assert_eq!(removal.dirty, vec![gap_c], "removing the override dirties its readers too");
}

#[test]
fn identical_updates_are_noops_and_do_not_bump_generations() {
    let mut s = scopes(&[update(0, 0, &[("--a", "1")]), update(1, 0, &[("--b", "2")])]);
    let generation = s.generation(id(1));
    let noop = s.apply(update(1, 0, &[("--b", "2")])).expect("update");
    assert!(!noop.changed && noop.dirty.is_empty());
    assert_eq!(s.generation(id(1)), generation);
    assert_eq!(noop.generation, generation.expect("generation"));
}

#[test]
fn reparenting_changes_inherited_values_and_dirties_subtree_readers() {
    let mut s = scopes(&[
        update(0, 0, &[("--c", "root")]),
        update(1, 0, &[("--c", "one"), ("--only", "1")]),
        update(2, 0, &[("--c", "two")]),
        update(3, 1, &[("--own", "x")]),
    ]);
    let (inherited, own, root_reader) = (ThemeConsumer(1), ThemeConsumer(2), ThemeConsumer(3));
    s.resolve_variable_watched(inherited, id(3), "--c").expect("watch");
    s.resolve_variable_watched(own, id(3), "--own").expect("watch");
    s.resolve_variable_watched(root_reader, id(0), "--c").expect("watch");
    let moved = s.apply(update(3, 2, &[("--own", "x")])).expect("reparent");
    assert!(moved.changed && !moved.value_only);
    assert_eq!(moved.dirty, vec![inherited], "only inherited names can change");
    assert_eq!(value(&s, 3, "--c").as_deref(), Some("two"));
    assert_eq!(s.parent(id(3)), Some(id(2)));
}

#[test]
fn scope_updates_reject_cycles_unknown_parents_and_root_misuse() {
    let mut s = scopes(&[update(1, 0, &[]), update(2, 1, &[]), update(3, 2, &[])]);
    assert_eq!(s.apply(update(1, 3, &[])), Err(ThemeScopeError::ParentCycle));
    assert_eq!(s.apply(update(1, 1, &[])), Err(ThemeScopeError::ParentCycle));
    assert_eq!(s.apply(update(9, 7, &[])), Err(ThemeScopeError::UnknownParent));
    assert_eq!(s.apply(update(0, 1, &[])), Err(ThemeScopeError::Root));
    assert_eq!(s.remove(ROOT_THEME_SCOPE), Err(ThemeScopeError::Root));
    assert_eq!(s.remove(id(1)), Err(ThemeScopeError::HasChildren));
    assert_eq!(s.remove(id(42)), Err(ThemeScopeError::UnknownScope));
    assert_eq!(s.parent(id(1)), Some(ROOT_THEME_SCOPE), "rejected updates changed nothing");
    assert_eq!(s.resolve_variable(id(42), "--a"), Err(ThemeScopeError::UnknownScope));
}

#[test]
fn depth_variable_and_value_bounds_hold() {
    let mut s = ThemeScopes::new();
    let mut parent = 0;
    for scope in 1..u32::try_from(MAX_THEME_SCOPE_DEPTH).expect("depth") {
        s.apply(update(scope, parent, &[])).expect("within depth");
        parent = scope;
    }
    assert_eq!(s.apply(update(900, parent, &[])), Err(ThemeScopeError::Limit));
    // Reparenting a subtree beneath the deepest scope would exceed the bound too.
    s.apply(update(901, 0, &[])).expect("sibling");
    s.apply(update(902, 901, &[])).expect("child");
    assert_eq!(s.apply(update(901, parent, &[])), Err(ThemeScopeError::Limit));
    let many: BTreeMap<_, _> =
        (0..=MAX_THEME_SCOPE_VARIABLES).map(|i| (format!("--v{i}"), "x".to_owned())).collect();
    assert_eq!(
        s.apply(ThemeScopeUpdate { scope: id(1), parent: id(0), variables: many }),
        Err(ThemeScopeError::Limit)
    );
    for bad in [("color", "red"), ("--", "x"), ("--a b", "x"), ("--a(", "x"), ("--a", "x\0y")] {
        assert_eq!(s.apply(update(1, 0, &[bad])), Err(ThemeScopeError::Invalid), "{bad:?}");
    }
    let huge = "x".repeat(8193);
    assert_eq!(s.apply(update(1, 0, &[("--big", &huge)])), Err(ThemeScopeError::Limit));
    // A substitution that grows past the value bound is invalid, not truncated.
    let big = "y".repeat(5000);
    s.apply(update(1, 0, &[("--big", &big)])).expect("big value");
    let grown = s.resolve_text(id(1), "var(--big)var(--big)").expect("resolve");
    assert_eq!(grown.value, None);
    assert_eq!(grown.diagnostics[0].code, ThemeScopeDiagnosticCode::ValueTooLarge);
}

#[test]
fn removing_a_scope_dirties_readers_started_in_it_and_forgets_them() {
    let mut s = scopes(&[update(0, 0, &[("--a", "1")]), update(1, 0, &[])]);
    let (inside, outside) = (ThemeConsumer(1), ThemeConsumer(2));
    s.resolve_variable_watched(inside, id(1), "--a").expect("watch");
    s.resolve_variable_watched(outside, id(0), "--a").expect("watch");
    let removed = s.remove(id(1)).expect("remove");
    assert_eq!(removed.dirty, vec![inside]);
    assert!(!s.contains(id(1)));
    let after = s.apply(update(0, 0, &[("--a", "2")])).expect("update");
    assert_eq!(after.dirty, vec![outside], "the removed scope's reader was forgotten");
}

#[test]
fn unwatch_stops_notifications_and_watch_accumulates() {
    let mut s = scopes(&[update(0, 0, &[("--a", "1"), ("--b", "2")])]);
    let consumer = ThemeConsumer(7);
    s.resolve_variable_watched(consumer, id(0), "--a").expect("watch");
    s.resolve_variable_watched(consumer, id(0), "--b").expect("watch");
    let both = s.apply(update(0, 0, &[("--a", "x"), ("--b", "y")])).expect("update");
    assert_eq!(both.dirty, vec![consumer]);
    s.unwatch(consumer);
    let none = s.apply(update(0, 0, &[("--a", "p"), ("--b", "q")])).expect("update");
    assert_eq!(none.dirty.len(), 0);
}
