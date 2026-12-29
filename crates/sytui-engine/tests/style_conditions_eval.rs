#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    ConditionAttributeNamespace as Ns, ConditionDiagnosticCode, ConditionError,
    ConditionNodeEvidence, ConditionState, ConditionTarget, ContrastPreference,
    MAX_CONDITION_TREE_DEPTH, RelationshipNode, StyleConditionEngine, StyleLocalVariantContext,
    StyleRelationshipMutation as M, condition_evidence, style_css::contract::Condition,
};
use sytui_protocol::{NodeGeneration, NodeId};

fn node(id: u64) -> RelationshipNode {
    node_gen(id, 1)
}

fn node_gen(id: u64, generation: u64) -> RelationshipNode {
    RelationshipNode::new(
        NodeId::new(id).expect("node id"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn target(node: RelationshipNode) -> ConditionTarget {
    ConditionTarget { node, program_id: 1, filter: false }
}

fn state(name: &str) -> Condition<'_> {
    Condition::State(name)
}

fn not(inner: Condition<'_>) -> Condition<'_> {
    Condition::Not(Box::new(inner))
}

fn media(feature: &str, value: u32) -> Condition<'_> {
    Condition::Media { feature, value }
}

fn evidence(states: &[ConditionState]) -> ConditionNodeEvidence {
    let mut evidence = ConditionNodeEvidence::new();
    for state in states {
        evidence.set_state(*state, true).expect("state");
    }
    evidence
}

/// root(1) -> [a(2), b(3), c(4)], with committed (all-false) evidence everywhere.
fn family() -> StyleConditionEngine {
    let mut engine = StyleConditionEngine::new();
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    for id in 2..=4 {
        engine.apply_topology(M::CreateChild { node: node(id), parent: node(1) }).expect("child");
    }
    for id in 1..=4 {
        engine.set_evidence(node(id), ConditionNodeEvidence::new()).expect("evidence");
    }
    engine
}

fn active(engine: &mut StyleConditionEngine, on: u64, condition: &Condition<'_>) -> bool {
    engine.evaluate(target(node(on)), condition).expect("evaluate").active
}

#[test]
fn focus_visible_is_distinct_from_pointer_focus_and_focus_within() {
    let mut engine = family();
    engine.set_evidence(node(2), evidence(&[ConditionState::Focus])).expect("focus");
    assert!(active(&mut engine, 2, &state("focus")));
    assert!(!active(&mut engine, 2, &state("focus-visible")));
    assert!(!active(&mut engine, 2, &state("focus-within")));
    engine.set_evidence(node(2), evidence(&[ConditionState::FocusVisible])).expect("visible");
    assert!(!active(&mut engine, 2, &state("focus")));
    assert!(active(&mut engine, 2, &state("focus-visible")));
    engine.set_evidence(node(2), evidence(&[ConditionState::FocusWithin])).expect("within");
    assert!(active(&mut engine, 2, &state("focus-within")));
    assert!(!active(&mut engine, 2, &state("focus")));
}

#[test]
fn every_published_state_reads_its_own_bit() {
    let published = [
        ("hover", ConditionState::Hover),
        ("active", ConditionState::Active),
        ("disabled", ConditionState::Disabled),
        ("selected", ConditionState::Selected),
        ("checked", ConditionState::Checked),
        ("expanded", ConditionState::Expanded),
        ("visited", ConditionState::Visited),
        ("required", ConditionState::Required),
        ("invalid", ConditionState::Invalid),
        ("valid", ConditionState::Valid),
        ("optional", ConditionState::Optional),
        ("user-invalid", ConditionState::UserInvalid),
        ("user-valid", ConditionState::UserValid),
    ];
    for (name, set) in published {
        let mut engine = family();
        engine.set_evidence(node(2), evidence(&[set])).expect("set");
        for (other, _) in published {
            assert_eq!(active(&mut engine, 2, &state(other)), other == name, "{name}/{other}");
        }
    }
}

fn validity(aria: &[(&str, &str)]) -> StyleConditionEngine {
    let mut context = StyleLocalVariantContext::new();
    for (name, value) in aria {
        context.set_aria(*name, *value).expect("aria");
    }
    let mut engine = family();
    engine.set_evidence(node(2), condition_evidence(&context).expect("evidence")).expect("set");
    engine
}

#[test]
fn form_validity_is_published_from_aria_invalid_and_aria_required() {
    type Case = (&'static [(&'static str, &'static str)], &'static [&'static str]);
    let names = ["invalid", "valid", "required", "optional", "user-invalid", "user-valid"];
    let cases: [Case; 7] = [
        (&[], &[]),
        (&[("invalid", "true")], &["invalid", "user-invalid"]),
        (&[("invalid", "grammar")], &["invalid", "user-invalid"]),
        (&[("invalid", "false"), ("required", "true")], &["valid", "user-valid", "required"]),
        (&[("required", "false")], &["optional"]),
        (&[("html-required", "true")], &["required"]),
        (&[("html-required", "false")], &["optional"]),
    ];
    for (aria, expected) in cases {
        let mut engine = validity(aria);
        for name in names {
            assert_eq!(
                active(&mut engine, 2, &state(name)),
                expected.contains(&name),
                "{aria:?} {name}"
            );
        }
    }
}

#[test]
fn unknown_evidence_is_inactive_and_not_does_not_invert_it() {
    let mut engine = StyleConditionEngine::new();
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    let outcome = engine.evaluate(target(node(1)), &state("hover")).expect("evaluate");
    assert!(!outcome.active && outcome.unknown);
    let outcome = engine.evaluate(target(node(1)), &not(state("hover"))).expect("evaluate");
    assert!(!outcome.active && outcome.unknown, "not(unknown) must stay inactive");
    engine.set_evidence(node(1), ConditionNodeEvidence::new()).expect("known");
    assert!(active(&mut engine, 1, &not(state("hover"))));
}

#[test]
fn nested_and_or_not_follow_three_valued_boolean_semantics() {
    let mut engine = family();
    engine
        .set_evidence(node(2), evidence(&[ConditionState::Hover, ConditionState::Checked]))
        .expect("evidence");
    let hover = || state("hover");
    let focus = || state("focus");
    let checked = || state("checked");
    assert!(active(&mut engine, 2, &Condition::And(vec![])), "empty AND is true");
    assert!(!active(&mut engine, 2, &Condition::Or(vec![])), "empty OR is false");
    let nested = Condition::And(vec![
        Condition::Or(vec![focus(), Condition::And(vec![hover(), checked()])]),
        not(Condition::Or(vec![focus(), state("disabled")])),
    ]);
    assert!(active(&mut engine, 2, &nested));
    let inverted = not(nested);
    assert!(!active(&mut engine, 2, &inverted));
    let blocked = Condition::And(vec![hover(), not(Condition::Not(Box::new(focus())))]);
    assert!(!active(&mut engine, 2, &blocked));
}

#[test]
fn unknown_is_absorbed_only_by_a_decisive_sibling() {
    let mut engine = StyleConditionEngine::new();
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    // No viewport is set, so min-columns is unknown; `first` is derived from the tree.
    let unknown = || media("min-columns", 40);
    let known_true = || state("first");
    let known_false = || state("empty");
    engine.apply_topology(M::CreateChild { node: node(2), parent: node(1) }).expect("child");
    assert!(active(&mut engine, 1, &Condition::Or(vec![unknown(), known_true()])));
    assert!(!active(&mut engine, 1, &Condition::And(vec![unknown(), known_true()])));
    assert!(!active(&mut engine, 1, &Condition::And(vec![unknown(), known_false()])));
    let outcome = engine
        .evaluate(target(node(1)), &Condition::And(vec![unknown(), known_false()]))
        .expect("evaluate");
    assert!(!outcome.unknown, "a false conjunct decides the conjunction");
}

#[test]
fn loose_text_is_not_a_sibling_of_an_element() {
    let mut engine = family();
    engine.mark_text(node(2).id());
    engine.mark_text(node(4).id());
    for name in ["first", "last", "odd"] {
        assert!(active(&mut engine, 3, &state(name)), "{name}");
    }
}

#[test]
fn structural_states_derive_from_sibling_position() {
    let mut engine = family();
    let expectations = [
        (2, [("first", true), ("last", false), ("odd", true), ("even", false), ("empty", true)]),
        (3, [("first", false), ("last", false), ("odd", false), ("even", true), ("empty", true)]),
        (4, [("first", false), ("last", true), ("odd", true), ("even", false), ("empty", true)]),
        (1, [("first", true), ("last", true), ("odd", true), ("even", false), ("empty", false)]),
    ];
    for (id, states) in expectations {
        for (name, expected) in states {
            assert_eq!(active(&mut engine, id, &state(name)), expected, "node {id} {name}");
        }
    }
    assert_eq!(
        ConditionNodeEvidence::new().set_state(ConditionState::First, true),
        Err(ConditionError::DerivedState)
    );
}

#[test]
fn nth_counts_element_siblings_from_either_end() {
    let mut engine = family();
    // Children 2, 3 and 4 of node 1.
    let matching = |engine: &mut StyleConditionEngine, name: &str| {
        [2, 3, 4].into_iter().filter(|id| active(engine, *id, &state(name))).collect::<Vec<_>>()
    };
    for (name, expected) in [
        ("nth(0,2)", vec![3]),
        ("nth(2,1)", vec![2, 4]),
        ("nth(1,2)", vec![3, 4]),
        ("nth(-1,2)", vec![2, 3]),
        ("nth-last(0,1)", vec![4]),
        ("nth-last(1,2)", vec![2, 3]),
    ] {
        assert_eq!(matching(&mut engine, name), expected, "{name}");
    }
}

#[test]
fn attributes_match_present_equal_and_whitespace_token_inclusion() {
    let mut engine = family();
    let mut e = ConditionNodeEvidence::new();
    e.set_attribute(Ns::Aria, "checked", "true").expect("aria");
    e.set_attribute(Ns::Data, "variant", "primary  large").expect("data");
    e.set_attribute(Ns::Data, "empty", "").expect("data");
    engine.set_evidence(node(2), e).expect("evidence");
    let attr = |namespace, name, op, value| Condition::Attr { namespace, name, op, value };
    for (condition, expected) in [
        (attr("aria", "checked", "present", ""), true),
        (attr("aria", "checked", "present", "ignored"), true),
        (attr("aria", "checked", "equal", "true"), true),
        (attr("aria", "checked", "equal", "false"), false),
        (attr("aria", "checked", "includes", "true"), true),
        (attr("aria", "pressed", "present", ""), false),
        (attr("data", "variant", "prefix", "prim"), true),
        (attr("data", "variant", "suffix", "large"), true),
        (attr("data", "variant", "substring", "ry  la"), true),
        (attr("data", "variant", "prefix", "large"), false),
        (attr("data", "variant", "substring", ""), false),
        (attr("data", "variant", "equal", "primary"), false),
        (attr("data", "variant", "equal", "primary  large"), true),
        (attr("data", "variant", "includes", "large"), true),
        (attr("data", "variant", "includes", "larg"), false),
        (attr("data", "variant", "includes", ""), false),
        (attr("data", "empty", "present", ""), true),
        (attr("data", "empty", "equal", ""), true),
        (attr("data", "checked", "present", ""), false),
    ] {
        assert_eq!(active(&mut engine, 2, &condition), expected, "{condition:?}");
    }
    // A node with no committed record has unknown attributes, not absent ones.
    let mut bare = StyleConditionEngine::new();
    bare.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    let outcome = bare
        .evaluate(target(node(1)), &not(attr("aria", "checked", "present", "")))
        .expect("evaluate");
    assert!(!outcome.active && outcome.unknown);
}

#[test]
fn unsupported_contract_spellings_are_inactive_with_diagnostics() {
    let mut engine = family();
    for condition in [
        state("nonsense"),
        Condition::Attr { namespace: "role", name: "x", op: "present", value: "" },
        Condition::Attr { namespace: "aria", name: "x", op: "dashmatch", value: "" },
        media("orientation", 1),
        Condition::Relation { relation: "sibling", name: "", inner: Box::new(state("hover")) },
    ] {
        let outcome = engine.evaluate(target(node(2)), &condition).expect("evaluate");
        assert!(!outcome.active && outcome.unknown, "{condition:?}");
        assert_eq!(outcome.diagnostics[0].code, ConditionDiagnosticCode::UnsupportedCondition);
        let negated = engine.evaluate(target(node(2)), &not(condition)).expect("evaluate");
        assert!(!negated.active, "unsupported must never become unconditional");
    }
}

#[test]
fn group_matches_named_or_unnamed_ancestors_with_inner_condition_on_the_ancestor() {
    let mut engine = StyleConditionEngine::new();
    // outer(1) group "card" -> mid(2) unnamed group -> leaf(3)
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    engine.apply_topology(M::CreateChild { node: node(2), parent: node(1) }).expect("mid");
    engine.apply_topology(M::CreateChild { node: node(3), parent: node(2) }).expect("leaf");
    let mut outer = evidence(&[ConditionState::Hover]);
    outer.add_group("card").expect("group");
    let mut mid = evidence(&[]);
    mid.add_group("").expect("group");
    engine.set_evidence(node(1), outer).expect("outer");
    engine.set_evidence(node(2), mid).expect("mid");
    engine.set_evidence(node(3), evidence(&[ConditionState::Hover])).expect("leaf");
    let group =
        |name, inner| Condition::Relation { relation: "group", name, inner: Box::new(inner) };
    assert!(!active(&mut engine, 3, &group("", state("hover"))));
    assert!(active(&mut engine, 3, &group("card", state("hover"))));
    assert!(!active(&mut engine, 3, &group("other", state("hover"))));
    assert!(!active(&mut engine, 1, &group("card", state("hover"))));
    let mut mid = evidence(&[ConditionState::Hover]);
    mid.add_group("").expect("group");
    engine.set_evidence(node(2), mid).expect("mid");
    assert!(active(&mut engine, 3, &group("", state("hover"))));
    let nested =
        group("", group("card", Condition::And(vec![state("hover"), not(state("focus"))])));
    assert!(active(&mut engine, 3, &nested));
}

#[test]
fn peer_matches_only_preceding_siblings() {
    let mut engine = family();
    let mut first = evidence(&[ConditionState::Checked]);
    first.add_peer("").expect("peer");
    let mut last = evidence(&[ConditionState::Checked]);
    last.add_peer("").expect("peer");
    engine.set_evidence(node(2), first).expect("first");
    engine.set_evidence(node(4), last).expect("last");
    let peer =
        |name| Condition::Relation { relation: "peer", name, inner: Box::new(state("checked")) };
    assert!(!active(&mut engine, 2, &peer("")), "no preceding sibling");
    assert!(active(&mut engine, 3, &peer("")));
    assert!(active(&mut engine, 4, &peer("")), "a distant preceding peer matches");
    assert!(!active(&mut engine, 3, &peer("named")));
    assert!(!active(&mut engine, 1, &peer("")));
}

#[test]
fn viewport_columns_use_inclusive_min_and_exclusive_max_at_the_boundary() {
    let mut engine = family();
    for (columns, min, max) in [(39, false, true), (40, true, false), (41, true, false)] {
        engine.set_columns(Some(columns));
        assert_eq!(active(&mut engine, 1, &media("min-columns", 40)), min, "min at {columns}");
        assert_eq!(active(&mut engine, 1, &media("max-columns", 40)), max, "max at {columns}");
    }
    for (name, value) in [("sm", 40), ("md", 48), ("lg", 64), ("xl", 80), ("2xl", 96)] {
        engine.set_columns(Some(value - 1));
        assert!(!active(&mut engine, 1, &media("min-columns", value)), "{name}-1");
        engine.set_columns(Some(value));
        assert!(active(&mut engine, 1, &media("min-columns", value)), "{name}");
    }
    engine.set_columns(Some(0));
    assert!(active(&mut engine, 1, &media("max-columns", 1)));
    assert!(!active(&mut engine, 1, &media("max-columns", 0)), "max 0 is never satisfiable");
    engine.set_columns(None);
    let outcome = engine.evaluate(target(node(1)), &media("min-columns", 40)).expect("evaluate");
    assert!(!outcome.active && outcome.unknown);
}

#[test]
fn preference_media_compare_the_requested_boolean() {
    let mut engine = family();
    for feature in ["prefers-reduced-motion", "dark", "hover"] {
        let set = |engine: &mut StyleConditionEngine, value| match feature {
            "dark" => engine.set_dark(value),
            "hover" => engine.set_hover_capable(value),
            _ => engine.set_reduced_motion(value),
        };
        set(&mut engine, Some(true));
        assert!(active(&mut engine, 1, &media(feature, 1)), "{feature}=1 on true");
        assert!(!active(&mut engine, 1, &media(feature, 0)), "{feature}=0 on true");
        set(&mut engine, Some(false));
        assert!(!active(&mut engine, 1, &media(feature, 1)));
        assert!(active(&mut engine, 1, &media(feature, 0)));
        set(&mut engine, None);
        let unknown = engine.evaluate(target(node(1)), &not(media(feature, 1))).expect("unknown");
        if feature == "prefers-reduced-motion" {
            // No host signal is the CSS default: no preference.
            assert!(unknown.active && !unknown.unknown, "{feature} defaults to no preference");
        } else {
            assert!(!unknown.active && unknown.unknown, "{feature} unknown stays inactive");
        }
        let invalid = engine.evaluate(target(node(1)), &media(feature, 2)).expect("invalid");
        assert!(!invalid.active);
        assert_eq!(invalid.diagnostics[0].code, ConditionDiagnosticCode::InvalidMediaValue);
    }
}

#[test]
fn terminal_media_features_follow_their_host_evidence() {
    let mut engine = family();
    engine.set_hover_capable(Some(true));
    assert!(active(&mut engine, 1, &media("pointer-fine", 1)), "a mouse is a fine pointer");
    assert!(!active(&mut engine, 1, &media("pointer-coarse", 1)), "a terminal has no touch");
    assert!(!active(&mut engine, 1, &media("pointer-none", 1)));
    engine.set_hover_capable(Some(false));
    assert!(active(&mut engine, 1, &media("pointer-none", 1)));
    assert!(!active(&mut engine, 1, &media("pointer-coarse", 1)));
    engine.set_hover_capable(None);
    let unknown = engine.evaluate(target(node(1)), &media("pointer-none", 1)).expect("unknown");
    assert!(!unknown.active && unknown.unknown);

    engine.set_forced_colors(Some(true));
    engine.set_contrast(Some(ContrastPreference::NoPreference));
    assert!(active(&mut engine, 1, &media("forced-colors", 1)));
    assert!(!active(&mut engine, 1, &media("prefers-contrast-more", 1)));
    assert!(!active(&mut engine, 1, &media("prefers-contrast-less", 1)));
    engine.set_forced_colors(Some(false));
    engine.set_contrast(Some(ContrastPreference::More));
    assert!(!active(&mut engine, 1, &media("forced-colors", 1)));
    assert!(active(&mut engine, 1, &media("forced-colors", 0)));
    assert!(active(&mut engine, 1, &media("prefers-contrast-more", 1)));
    engine.set_contrast(Some(ContrastPreference::Less));
    assert!(!active(&mut engine, 1, &media("prefers-contrast-more", 1)));
    assert!(active(&mut engine, 1, &media("prefers-contrast-less", 1)));

    engine.set_portrait(Some(true));
    assert!(active(&mut engine, 1, &media("orientation-portrait", 1)));
    assert!(!active(&mut engine, 1, &media("orientation-portrait", 0)));
    engine.set_portrait(Some(false));
    assert!(active(&mut engine, 1, &media("orientation-portrait", 0)), "landscape");
}

#[test]
fn supports_is_decided_by_what_lowering_accepts() {
    use sytui_engine::style_css::supports_query;
    assert_eq!(supports_query("(display: grid)"), Some(true));
    assert_eq!(supports_query("(display: nonsense-keyword)"), Some(false));
    assert_eq!(supports_query("(no-such-property: 1)"), Some(false));
    assert_eq!(supports_query("not (display: grid)"), Some(false));
    assert_eq!(supports_query("(display: grid) and (display: flex)"), Some(true));
    assert_eq!(supports_query("(display: grid) and (no-such-property: 1)"), Some(false));
    assert_eq!(supports_query("(no-such-property: 1) or (display: flex)"), Some(true));
    assert_eq!(supports_query("selector(:has(a))"), None, "undecidable constructs stay undecided");
    assert_eq!(supports_query("(display: grid) and selector(a)"), None);
    // A doubled keyword is not a condition; it must be refused, not cut out of range.
    for query in ["x and and y", "x or or y", "(display: grid) and and (display: grid)"] {
        assert_eq!(supports_query(query), None, "{query}");
    }
}

#[test]
fn supports_uses_native_verdicts_and_never_defaults_to_true() {
    let mut engine = family();
    let query = "selector(:has(a))";
    let supports = Condition::Supports { query };
    let outcome = engine.evaluate(target(node(1)), &supports).expect("evaluate");
    assert!(!outcome.active && outcome.unknown);
    assert_eq!(outcome.diagnostics[0].code, ConditionDiagnosticCode::SupportsUndecided);
    assert!(!active(&mut engine, 1, &not(Condition::Supports { query })));
    engine.set_supports(&format!("  {query} "), Some(true));
    assert!(active(&mut engine, 1, &supports));
    engine.set_supports(query, Some(false));
    assert!(!active(&mut engine, 1, &supports));
    assert!(active(&mut engine, 1, &not(Condition::Supports { query })));
}

/// outer(1) container "main" 60 cols -> inner(2) unnamed container 20 cols -> leaf(3) -> bare(4)
fn containers() -> StyleConditionEngine {
    let mut engine = StyleConditionEngine::new();
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    engine.apply_topology(M::CreateChild { node: node(2), parent: node(1) }).expect("inner");
    engine.apply_topology(M::CreateChild { node: node(3), parent: node(2) }).expect("leaf");
    let mut outer = ConditionNodeEvidence::new();
    outer.add_container("main").expect("container");
    let mut inner = ConditionNodeEvidence::new();
    inner.add_container("").expect("container");
    engine.set_evidence(node(1), outer).expect("outer");
    engine.set_evidence(node(2), inner).expect("inner");
    engine.set_evidence(node(3), ConditionNodeEvidence::new()).expect("leaf");
    engine.set_container_columns(node(1), Some(60)).expect("columns");
    engine.set_container_columns(node(2), Some(20)).expect("columns");
    engine
}

fn container(name: &str, min_columns: u32, max_columns: u32) -> Condition<'_> {
    Condition::Container { name, min_columns, max_columns }
}

#[test]
fn container_queries_use_the_nearest_matching_container_content_columns() {
    let mut engine = containers();
    assert!(!active(&mut engine, 3, &container("", 28, u32::MAX)));
    assert!(active(&mut engine, 3, &container("", 0, 28)));
    assert!(active(&mut engine, 3, &container("main", 28, u32::MAX)));
    assert!(!active(&mut engine, 3, &container("main", 0, 60)), "max is exclusive");
    assert!(active(&mut engine, 3, &container("main", 60, 61)), "min is inclusive");
    assert!(!active(&mut engine, 3, &container("missing", 0, u32::MAX)));
    assert!(!active(&mut engine, 2, &container("", 0, 28)), "inner reads outer: 60 columns");
    assert!(active(&mut engine, 2, &container("", 28, u32::MAX)));
}

#[test]
fn container_boundary_columns_and_missing_measurements() {
    let mut engine = containers();
    for (columns, expected) in [(27, false), (28, true), (29, true)] {
        engine.set_container_columns(node(2), Some(columns)).expect("columns");
        assert_eq!(active(&mut engine, 3, &container("", 28, u32::MAX)), expected, "{columns}");
        assert_eq!(active(&mut engine, 3, &container("", 0, 28)), !expected, "max {columns}");
    }
    engine.begin_frame();
    engine.set_container_columns(node(2), None).expect("withdraw");
    let outcome = engine.evaluate(target(node(3)), &container("", 0, u32::MAX)).expect("evaluate");
    assert!(!outcome.active && outcome.unknown, "uncommitted columns are unknown");
    let outcome =
        engine.evaluate(target(node(1)), &not(container("", 0, u32::MAX))).expect("evaluate");
    assert!(!outcome.active && outcome.unknown, "no container ancestor is unknown");
}

#[test]
fn container_updates_are_frozen_after_the_per_frame_budget_to_break_loops() {
    let mut engine = containers();
    engine.begin_frame();
    let mut frozen = None;
    for step in 0..10_u32 {
        let invalidation = engine
            .set_container_columns(node(2), Some(if step % 2 == 0 { 27 } else { 29 }))
            .expect("set");
        if !invalidation.diagnostics.is_empty() {
            assert_eq!(
                invalidation.diagnostics[0].code,
                ConditionDiagnosticCode::ContainerLoopSuppressed
            );
            frozen = Some(step);
            break;
        }
    }
    assert_eq!(frozen, Some(4), "the fifth distinct update in one frame is refused");
    let held = active(&mut engine, 3, &container("", 28, u32::MAX));
    engine.set_container_columns(node(2), Some(if held { 10 } else { 70 })).expect("refused");
    assert_eq!(active(&mut engine, 3, &container("", 28, u32::MAX)), held, "value is frozen");
    engine.begin_frame();
    let thawed =
        engine.set_container_columns(node(2), Some(if held { 10 } else { 70 })).expect("set");
    assert_eq!(thawed.diagnostics.len(), 0);
    assert_eq!(active(&mut engine, 3, &container("", 28, u32::MAX)), !held);
}

#[test]
fn state_change_dirties_only_its_dependents() {
    let mut engine = family();
    let hover_two = ConditionTarget { node: node(2), program_id: 1, filter: false };
    let hover_three = ConditionTarget { node: node(3), program_id: 1, filter: false };
    let focus_two = ConditionTarget { node: node(2), program_id: 2, filter: false };
    let group_four = ConditionTarget { node: node(4), program_id: 3, filter: false };
    let mut root = ConditionNodeEvidence::new();
    root.add_group("").expect("group");
    engine.set_evidence(node(1), root).expect("root");
    engine.evaluate(hover_two, &state("hover")).expect("eval");
    engine.evaluate(hover_three, &state("hover")).expect("eval");
    engine.evaluate(focus_two, &state("focus")).expect("eval");
    engine
        .evaluate(
            group_four,
            &Condition::Relation { relation: "group", name: "", inner: Box::new(state("hover")) },
        )
        .expect("eval");
    let before = engine.dependent_visits();
    let invalidation =
        engine.set_evidence(node(2), evidence(&[ConditionState::Hover])).expect("set");
    assert_eq!(invalidation.dirty, vec![hover_two]);
    assert_eq!(engine.dependent_visits() - before, 1, "only one reverse edge was visited");
    let mut root = evidence(&[ConditionState::Hover]);
    root.add_group("").expect("group");
    let invalidation = engine.set_evidence(node(1), root).expect("set");
    assert_eq!(invalidation.dirty, vec![group_four]);
    let generation = engine.generation();
    let mut same = evidence(&[ConditionState::Hover]);
    same.add_group("").expect("group");
    let invalidation = engine.set_evidence(node(1), same).expect("set");
    assert_eq!(invalidation.dirty.len(), 0);
    assert_eq!(engine.generation(), generation);
}

#[test]
fn short_circuit_evaluation_depends_only_on_the_evidence_it_read() {
    let mut engine = family();
    let t = target(node(2));
    engine.evaluate(t, &Condition::And(vec![state("hover"), state("focus")])).expect("eval");
    // hover is false, so focus was never read and cannot dirty the target.
    assert_eq!(
        engine.set_evidence(node(2), evidence(&[ConditionState::Focus])).expect("set").dirty.len(),
        0
    );
    assert_eq!(
        engine.set_evidence(node(2), evidence(&[ConditionState::Hover])).expect("set").dirty,
        vec![t]
    );
}

#[test]
fn environment_attribute_and_container_changes_target_their_readers() {
    let mut engine = containers();
    let responsive = ConditionTarget { node: node(3), program_id: 1, filter: false };
    let dark = ConditionTarget { node: node(3), program_id: 2, filter: false };
    let sized = ConditionTarget { node: node(3), program_id: 3, filter: false };
    let attr = ConditionTarget { node: node(3), program_id: 4, filter: false };
    engine.set_columns(Some(80));
    engine.evaluate(responsive, &media("min-columns", 40)).expect("eval");
    engine.evaluate(dark, &media("dark", 1)).expect("eval");
    engine.evaluate(sized, &container("", 28, u32::MAX)).expect("eval");
    engine
        .evaluate(attr, &Condition::Attr { namespace: "data", name: "x", op: "present", value: "" })
        .expect("eval");
    assert_eq!(engine.set_columns(Some(81)).dirty, vec![responsive]);
    assert!(engine.set_columns(Some(81)).dirty.is_empty(), "unchanged value dirties nothing");
    assert_eq!(engine.set_dark(Some(true)).dirty, vec![dark]);
    assert_eq!(engine.set_reduced_motion(Some(true)).dirty.len(), 0);
    assert_eq!(
        engine.set_container_columns(node(2), Some(30)).expect("columns").dirty,
        vec![sized]
    );
    assert_eq!(engine.set_container_columns(node(1), Some(10)).expect("columns").dirty.len(), 0);
    let mut e = ConditionNodeEvidence::new();
    e.set_attribute(Ns::Data, "x", "1").expect("attr");
    assert_eq!(engine.set_evidence(node(3), e).expect("set").dirty, vec![attr]);
    let mut e = ConditionNodeEvidence::new();
    e.set_attribute(Ns::Data, "y", "1").expect("attr");
    e.set_attribute(Ns::Data, "x", "1").expect("attr");
    assert_eq!(engine.set_evidence(node(3), e).expect("unrelated attribute").dirty.len(), 0);
}

#[test]
fn topology_changes_reevaluate_structure_and_relation_readers() {
    let mut engine = family();
    let last = ConditionTarget { node: node(3), program_id: 1, filter: false };
    let group = ConditionTarget { node: node(3), program_id: 2, filter: false };
    let unrelated = ConditionTarget { node: node(2), program_id: 1, filter: false };
    let mut root = evidence(&[ConditionState::Hover]);
    root.add_group("").expect("group");
    engine.set_evidence(node(1), root).expect("root");
    let relation =
        Condition::Relation { relation: "group", name: "", inner: Box::new(state("hover")) };
    assert!(!active(&mut engine, 3, &state("last")));
    engine.evaluate(last, &state("last")).expect("eval");
    assert!(engine.evaluate(group, &relation).expect("eval").active);
    engine.evaluate(unrelated, &state("hover")).expect("eval");
    engine.apply_topology(M::CreateChild { node: node(5), parent: node(1) }).expect("child");
    let moved =
        engine.apply_topology(M::Remove { parent: node(1), child: node(4) }).expect("remove");
    assert!(moved.dirty.contains(&last));
    assert!(!moved.dirty.contains(&unrelated));
    engine.apply_topology(M::Remove { parent: node(1), child: node(3) }).expect("remove");
    assert!(!engine.evaluate(group, &relation).expect("eval").active);
    engine.apply_topology(M::Append { parent: node(1), child: node(3) }).expect("append");
    let outcome = engine.evaluate(group, &relation).expect("eval");
    assert!(outcome.active);
    assert!(engine.is_current(&outcome));
}

#[test]
fn deleting_a_node_dirties_readers_and_releases_its_own_targets() {
    let mut engine = family();
    let mut e = evidence(&[ConditionState::Checked]);
    e.add_peer("").expect("peer");
    engine.set_evidence(node(2), e).expect("peer");
    let reader = ConditionTarget { node: node(3), program_id: 1, filter: false };
    let doomed = ConditionTarget { node: node(2), program_id: 1, filter: false };
    engine
        .evaluate(
            reader,
            &Condition::Relation { relation: "peer", name: "", inner: Box::new(state("checked")) },
        )
        .expect("eval");
    engine.evaluate(doomed, &state("checked")).expect("eval");
    let deleted = engine.apply_topology(M::Delete { node: node(2) }).expect("delete");
    assert_eq!(deleted.dirty, vec![reader]);
    assert_eq!(engine.evaluate(doomed, &state("checked")), Err(ConditionError::Missing));
    assert!(!active(
        &mut engine,
        3,
        &Condition::Relation { relation: "peer", name: "", inner: Box::new(state("checked")) }
    ));
}

#[test]
fn stale_generations_are_rejected_and_outcomes_expire() {
    let mut engine = family();
    let outcome = engine.evaluate(target(node(2)), &state("hover")).expect("eval");
    assert!(engine.is_current(&outcome));
    engine.set_evidence(node(2), evidence(&[ConditionState::Hover])).expect("set");
    assert!(!engine.is_current(&outcome), "evidence changed after the decision");
    let stale = node_gen(2, 2);
    assert_eq!(engine.evaluate(target(stale), &state("hover")), Err(ConditionError::Stale));
    assert_eq!(
        engine.set_evidence(stale, ConditionNodeEvidence::new()).map(|_| ()),
        Err(ConditionError::Stale)
    );
    assert_eq!(
        engine.set_container_columns(stale, Some(1)).map(|_| ()),
        Err(ConditionError::Stale)
    );
    assert_eq!(
        engine.evaluate(target(node_gen(99, 1)), &state("hover")),
        Err(ConditionError::Missing)
    );
    assert_eq!(
        engine.apply_topology(M::Delete { node: stale }).map(|_| ()),
        Err(ConditionError::Stale)
    );
    assert!(active(&mut engine, 2, &state("hover")));
}

#[test]
fn oversized_conditions_and_evidence_are_refused() {
    let mut engine = family();
    let mut deep = state("hover");
    for _ in 0..MAX_CONDITION_TREE_DEPTH {
        deep = not(deep);
    }
    assert_eq!(engine.evaluate(target(node(2)), &deep), Err(ConditionError::ConditionTooLarge));
    // 1 + 25 * 5 = 126 nodes is within the 128-node limit; 1 + 26 * 5 = 131 is not.
    let tree =
        |ands| Condition::Or((0..ands).map(|_| Condition::And(vec![state("hover"); 4])).collect());
    engine.evaluate(target(node(2)), &tree(25)).unwrap();
    assert_eq!(engine.evaluate(target(node(2)), &tree(26)), Err(ConditionError::ConditionTooLarge));
    let mut e = ConditionNodeEvidence::new();
    for index in 0..32 {
        e.set_attribute(Ns::Data, &format!("k{index}"), "v").expect("within bound");
    }
    assert_eq!(e.set_attribute(Ns::Data, "extra", "v"), Err(ConditionError::Limit));
    e.set_attribute(Ns::Data, "k0", "replaced").expect("replacement is free");
    assert_eq!(e.set_attribute(Ns::Aria, "x", &"v".repeat(129)), Err(ConditionError::Limit));
    assert_eq!(e.set_attribute(Ns::Aria, "bad\0name", "v"), Err(ConditionError::Invalid));
    for index in 0..8 {
        e.add_group(&format!("g{index}")).expect("within bound");
    }
    assert_eq!(e.add_group("g8"), Err(ConditionError::Limit));
}

#[test]
fn pathological_nested_relations_exhaust_the_visit_budget_inactive() {
    // A 250-wide fan of peers; each nested relation re-walks the fan: bounded work.
    let mut engine = StyleConditionEngine::new();
    engine.apply_topology(M::CreateRoot { node: node(1) }).expect("root");
    let mut marked = ConditionNodeEvidence::new();
    marked.add_peer("").expect("peer");
    for id in 2..=251 {
        engine.apply_topology(M::CreateChild { node: node(id), parent: node(1) }).expect("child");
        engine.set_evidence(node(id), marked.clone()).expect("evidence");
    }
    let mut condition = state("hover");
    for _ in 0..4 {
        condition = Condition::Relation { relation: "peer", name: "", inner: Box::new(condition) };
    }
    let outcome = engine.evaluate(target(node(251)), &condition).expect("bounded evaluation");
    assert!(!outcome.active);
    assert!(outcome.diagnostics.iter().any(|d| d.code == ConditionDiagnosticCode::BudgetExceeded));
}

#[test]
fn the_grid_feature_follows_the_drawn_route_when_it_changes() {
    let mut engine = family();
    for (grid, cell, pixel) in [(true, true, false), (false, false, true), (true, true, false)] {
        engine.set_grid(Some(grid));
        assert_eq!(active(&mut engine, 1, &media("grid", 1)), cell, "cell: on grid {grid}");
        assert_eq!(active(&mut engine, 1, &not(media("grid", 1))), pixel, "pixel: on grid {grid}");
    }
}
