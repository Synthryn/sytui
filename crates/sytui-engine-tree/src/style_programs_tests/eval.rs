use sytui_protocol::{Mutation, PropertyValue};

use super::{attach, fixture, handle, register, run, scope, with_id};
use crate::{
    Engine, LayoutViewport, ProgramEnvironment, StyleCacheContext, StyleCacheNodeIdentity,
    StyleLocalVariantContext,
};

const FLEX: u32 = 1;
const P4: u32 = 6;
const BG_RED_50: u32 = 10;
const HOVER_BG_RED: u32 = 18;
const GROUP_HOVER_FLEX: u32 = 19;
const ARIA_SELECTED_FLEX: u32 = 21;
const MD_FLEX: u32 = 23;
const DARK_BG_RED: u32 = 26;

pub(super) fn style(engine: &Engine, id: u64, key: &str) -> Option<String> {
    match engine.node(handle(id)).expect("node").styles().get(key)? {
        PropertyValue::Text(text) => Some(text.as_str().to_owned()),
        PropertyValue::Integer(value) => Some(value.to_string()),
        other => Some(format!("{other:?}")),
    }
}

fn viewport(engine: &mut Engine, columns: u32) {
    engine.set_style_cache_context(
        StyleCacheContext::new().with_viewport(LayoutViewport { columns, rows: 24 }, 1),
    );
}

pub(super) fn evidence(engine: &mut Engine, nodes: &[(u64, StyleLocalVariantContext)]) {
    let list: Vec<_> = nodes
        .iter()
        .map(|(id, context)| (StyleCacheNodeIdentity::new(*id, 1), context.clone()))
        .collect();
    engine.set_style_state_evidence(&list).expect("evidence");
}

fn commit(engine: &mut Engine) {
    run(engine, vec![]).expect("commit");
}

pub(super) fn hover_environment(engine: &mut Engine, dark: Option<bool>) {
    engine.set_program_environment(ProgramEnvironment {
        dark,
        reduced_motion: None,
        hover_capable: Some(true),
        forced_colors: None,
        contrast: None,
    });
}

/// Root 1, group parent 2 with children 3 and 4, and a sibling 5.
pub(super) fn group_scene() -> Engine {
    let mut engine = Engine::new();
    run(
        &mut engine,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::CreateView { handle: handle(3), parent: handle(2) },
            Mutation::CreateView { handle: handle(4), parent: handle(2) },
            Mutation::CreateView { handle: handle(5), parent: handle(1) },
            register(&[1, 6, 10, 14, 16, 17, 19, 21, 24, 25]),
        ],
    )
    .expect("scene");
    engine
}

#[test]
fn unconditional_programs_project_styles_that_layout_executes() {
    let mut engine = group_scene();
    run(&mut engine, vec![attach(2, &[FLEX, P4, BG_RED_50], 0)]).expect("attach");

    assert_eq!(style(&engine, 2, "display").as_deref(), Some("flex"));
    // p-4 is calc(var(--spacing) * 4) = 16px: sum(px, %, vw, vh, em), resolved at layout time.
    for side in ["top", "right", "bottom", "left"] {
        assert_eq!(
            style(&engine, 2, &format!("padding-{side}")).as_deref(),
            Some("sum(16,0,0,0,0,0)"),
            "padding-{side}"
        );
    }
    let background = style(&engine, 2, "background").expect("background");
    assert!(
        background.starts_with("truecolor:") && background.ends_with("80"),
        "red-500 at 50% alpha keeps its alpha byte: {background}"
    );

    let layout = engine.layout(LayoutViewport { columns: 40, rows: 24 }).expect("layout");
    let placement = layout.placements.all().iter().find(|p| p.id == 2).expect("placement");
    // 16px at the 8x16 fallback cell is 2 columns and 1 row.
    assert_eq!(placement.content_rect.x - placement.rect.x, 2);
    assert_eq!(placement.content_rect.y - placement.rect.y, 1);
    assert_eq!(
        placement.rect.width - placement.content_rect.width,
        4,
        "padding on both sides of the row axis"
    );
}

#[test]
fn viewport_columns_gate_the_responsive_program_at_its_threshold() {
    let mut engine = group_scene();
    run(&mut engine, vec![attach(2, &[MD_FLEX], 0)]).expect("attach");
    viewport(&mut engine, 95);
    commit(&mut engine);
    assert_eq!(
        style(&engine, 2, "display").as_deref(),
        Some("block"),
        "md starts at 96 columns; a view is display:block otherwise"
    );
    viewport(&mut engine, 96);
    commit(&mut engine);
    assert_eq!(style(&engine, 2, "display").as_deref(), Some("flex"));
    viewport(&mut engine, 95);
    commit(&mut engine);
    assert_eq!(style(&engine, 2, "display").as_deref(), Some("block"));
}

#[test]
fn hover_aria_group_and_dark_evidence_restyle_only_their_dependents() {
    let mut engine = group_scene();
    hover_environment(&mut engine, Some(false));
    let mut group = StyleLocalVariantContext::new();
    group.add_group("").expect("group");
    run(
        &mut engine,
        vec![
            attach(2, &[HOVER_BG_RED], 0),
            attach(3, &[GROUP_HOVER_FLEX, ARIA_SELECTED_FLEX, DARK_BG_RED], 0),
            attach(5, &[HOVER_BG_RED], 0),
        ],
    )
    .expect("attach");
    evidence(
        &mut engine,
        &[
            (2, group.clone().with_hover(false)),
            (3, StyleLocalVariantContext::new()),
            (5, StyleLocalVariantContext::new().with_hover(false)),
        ],
    );
    commit(&mut engine);
    for id in [2, 3, 5] {
        assert_eq!(style(&engine, id, "display").as_deref(), Some("block"));
        assert_eq!(style(&engine, id, "background"), None);
    }

    // Hovering the group parent: the node's own hover program and the descendant's
    // group-hover program apply; the sibling and the descendant's aria/dark programs do not.
    let before = engine.program_style_stats();
    evidence(
        &mut engine,
        &[
            (2, group.clone().with_hover(true)),
            (3, StyleLocalVariantContext::new()),
            (5, StyleLocalVariantContext::new().with_hover(false)),
        ],
    );
    commit(&mut engine);
    let after = engine.program_style_stats();
    assert!(style(&engine, 2, "background").is_some_and(|c| c.starts_with("truecolor:")));
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"));
    assert_eq!(style(&engine, 5, "background"), None);
    assert_eq!(after.node_restyles - before.node_restyles, 2, "node 2 and its group child only");
    assert_eq!(after.condition_evaluations - before.condition_evaluations, 2);

    // aria-selected="true" on node 3 turns on its aria program only.
    let mut selected = StyleLocalVariantContext::new();
    selected.set_aria("selected", "true").expect("aria");
    evidence(
        &mut engine,
        &[
            (2, group.clone().with_hover(true)),
            (3, selected.clone()),
            (5, StyleLocalVariantContext::new().with_hover(false)),
        ],
    );
    commit(&mut engine);
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"));
    // Un-hover: the group-hover display goes away but the aria program keeps it.
    evidence(
        &mut engine,
        &[
            (2, group.clone().with_hover(false)),
            (3, selected.clone()),
            (5, StyleLocalVariantContext::new().with_hover(false)),
        ],
    );
    commit(&mut engine);
    assert_eq!(style(&engine, 3, "display").as_deref(), Some("flex"), "aria still holds it");
    assert_eq!(style(&engine, 2, "background"), None);

    // dark flips only the node that carries the dark program.
    let before = engine.program_style_stats();
    hover_environment(&mut engine, Some(true));
    commit(&mut engine);
    let after = engine.program_style_stats();
    assert!(style(&engine, 3, "background").is_some());
    assert_eq!(after.node_restyles - before.node_restyles, 1);
}

#[test]
fn theme_value_changes_restyle_only_nodes_that_read_the_variable() {
    let mut engine = group_scene();
    hover_environment(&mut engine, None);
    run(&mut engine, vec![scope(5, 0, &[("--color-red-500", "#00ff00")])]).expect("scope");
    run(&mut engine, vec![attach(2, &[HOVER_BG_RED], 5), attach(3, &[HOVER_BG_RED], 5)])
        .expect("attach");
    evidence(
        &mut engine,
        &[
            (2, StyleLocalVariantContext::new().with_hover(true)),
            (3, StyleLocalVariantContext::new().with_hover(false)),
        ],
    );
    commit(&mut engine);
    assert_eq!(style(&engine, 2, "background").as_deref(), Some("truecolor:00ff00"));
    assert_eq!(style(&engine, 3, "background"), None);

    let before = engine.program_style_stats();
    run(&mut engine, vec![scope(5, 0, &[("--color-red-500", "#0000ff")])]).expect("update");
    let after = engine.program_style_stats();
    assert_eq!(style(&engine, 2, "background").as_deref(), Some("truecolor:0000ff"));
    assert_eq!(after.node_restyles - before.node_restyles, 1, "only the node that read it");
    assert_eq!(style(&engine, 3, "background"), None);

    // An unrelated variable change restyles nothing.
    let before = engine.program_style_stats();
    run(&mut engine, vec![scope(5, 0, &[("--color-red-500", "#0000ff"), ("--other", "1")])])
        .expect("unrelated");
    assert_eq!(engine.program_style_stats().node_restyles, before.node_restyles);
}

#[test]
fn nodes_with_the_same_programs_share_one_resolution() {
    let mut engine = group_scene();
    let before = engine.program_style_stats();
    run(
        &mut engine,
        vec![attach(2, &[P4], 0), attach(3, &[P4], 0), attach(4, &[P4], 0), attach(5, &[FLEX], 0)],
    )
    .expect("attach");
    let after = engine.program_style_stats();
    assert_eq!(after.node_restyles - before.node_restyles, 4);
    assert_eq!(after.resolutions - before.resolutions, 2, "one for each program set");
    assert_eq!(style(&engine, 4, "padding-top"), style(&engine, 2, "padding-top"));
    assert!(style(&engine, 4, "padding-top").is_some());
}

#[test]
fn a_shared_resolution_holds_only_where_its_variables_are_the_same() {
    let mut engine = group_scene();
    run(
        &mut engine,
        vec![
            scope(5, 0, &[("--spacing", "8px")]),
            scope(6, 0, &[("--spacing", "2px"), ("--other", "1")]),
            scope(7, 0, &[("--spacing", "8px"), ("--other", "1")]),
        ],
    )
    .expect("scopes");
    let before = engine.program_style_stats().resolutions;
    run(
        &mut engine,
        vec![attach(2, &[P4], 5), attach(5, &[P4], 6), attach(3, &[P4], 7), attach(4, &[P4], 0)],
    )
    .expect("attach");
    let top = |engine: &Engine, id| style(engine, id, "padding-top").expect("padding");
    assert_eq!(top(&engine, 2), "sum(32,0,0,0,0,0)");
    assert_eq!(top(&engine, 5), "sum(8,0,0,0,0,0)");
    assert_eq!(top(&engine, 3), top(&engine, 2), "another scope with the same value");
    assert_eq!(engine.program_style_stats().resolutions - before, 2);

    // A node that took a shared result still follows the variables that decided it.
    run(&mut engine, vec![scope(7, 0, &[("--spacing", "1px")])]).expect("update");
    assert_eq!(top(&engine, 3), "sum(4,0,0,0,0,0)");
    assert_eq!(top(&engine, 2), "sum(32,0,0,0,0,0)");
}

#[test]
fn a_program_registered_again_under_its_id_is_resolved_again() {
    let mut engine = group_scene();
    run(&mut engine, vec![attach(2, &[FLEX], 0)]).expect("attach");
    assert_eq!(style(&engine, 2, "display").as_deref(), Some("flex"));
    let grid = Mutation::RegisterPrograms { packets: vec![with_id(fixture(2), FLEX)] };
    run(&mut engine, vec![grid]).expect("register");
    assert_eq!(style(&engine, 2, "display").as_deref(), Some("grid"));
}

#[test]
fn descendants_inherit_the_nearest_assigned_theme_scope() {
    let mut engine = group_scene();
    hover_environment(&mut engine, None);
    run(&mut engine, vec![scope(5, 0, &[("--color-red-500", "#123456")])]).expect("scope");
    run(&mut engine, vec![attach(3, &[HOVER_BG_RED], 0)]).expect("attach child first");
    evidence(&mut engine, &[(3, StyleLocalVariantContext::new().with_hover(true))]);
    commit(&mut engine);
    assert_ne!(style(&engine, 3, "background").as_deref(), Some("truecolor:123456"));

    // The ancestor takes the scope afterwards: the child re-resolves through it.
    run(&mut engine, vec![attach(2, &[FLEX], 5)]).expect("scope the ancestor");
    assert_eq!(style(&engine, 3, "background").as_deref(), Some("truecolor:123456"));
}

#[test]
fn transition_declarations_belong_to_the_motion_evaluator_not_the_unretained_report() {
    let mut engine = group_scene();
    engine.set_program_environment(ProgramEnvironment {
        dark: None,
        reduced_motion: Some(true),
        hover_capable: Some(true),
        forced_colors: None,
        contrast: None,
    });
    // `rounded-full` is retained; `motion-reduce:transition-none` lowers to a transition
    // declaration that the motion evaluator consumes, so nothing is reported for it.
    run(&mut engine, vec![attach(3, &[16, 27], 0), attach(4, &[16, 27], 0)]).expect("attach");
    assert_eq!(engine.take_style_diagnostics().len(), 0);
    assert_eq!(style(&engine, 3, "radius").as_deref(), Some("32768"));
    assert_eq!(engine.motion_wake_delay_micros(|_| true), None, "no transition plays");
}

#[test]
fn two_thousand_nodes_one_evidence_change_touches_only_dependents() {
    const NODES: u64 = 2_000;
    let mut engine = Engine::new();
    hover_environment(&mut engine, None);
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }, register(&[16])];
    for id in 2..2 + NODES {
        operations.push(Mutation::CreateView { handle: handle(id), parent: handle(1) });
        operations.push(attach(id, &[HOVER_BG_RED], 0));
    }
    run(&mut engine, operations).expect("scene");
    let all: Vec<_> =
        (2..2 + NODES).map(|id| (id, StyleLocalVariantContext::new().with_hover(false))).collect();
    evidence(&mut engine, &all);
    commit(&mut engine);

    let before = engine.program_style_stats();
    let mut changed = all.clone();
    changed[1_000].1 = StyleLocalVariantContext::new().with_hover(true);
    evidence(&mut engine, &changed);
    commit(&mut engine);
    let after = engine.program_style_stats();
    assert_eq!(after.node_restyles - before.node_restyles, 1);
    assert_eq!(after.condition_evaluations - before.condition_evaluations, 1);
    assert!(style(&engine, 1_002, "background").is_some());
    assert_eq!(style(&engine, 1_003, "background"), None);
}

#[test]
fn set_style_classes_is_refused_on_program_nodes_and_a_noop_when_empty() {
    let mut engine = group_scene();
    run(&mut engine, vec![attach(2, &[FLEX], 0)]).expect("attach");
    let classes = |source: &str| Mutation::SetStyleClasses {
        handle: handle(2),
        source: sytui_protocol::BoundedText::try_from_str(source, 4096).expect("text"),
    };
    assert!(run(&mut engine, vec![classes("p-2")]).is_err());
    run(&mut engine, vec![classes("")]).expect("empty classes are a no-op");
    assert_eq!(style(&engine, 2, "display").as_deref(), Some("flex"));
    // The reverse order is refused too: class-authored nodes cannot take programs.
    run(
        &mut engine,
        vec![Mutation::SetStyleClasses {
            handle: handle(3),
            source: sytui_protocol::BoundedText::try_from_str("p-2", 4096).expect("text"),
        }],
    )
    .expect("plain classes on an unattached node");
    assert!(run(&mut engine, vec![attach(3, &[FLEX], 0)]).is_err());
}

#[test]
fn detaching_programs_clears_their_projected_styles() {
    let mut engine = group_scene();
    run(&mut engine, vec![attach(2, &[FLEX, P4], 0)]).expect("attach");
    assert!(style(&engine, 2, "display").is_some());
    run(&mut engine, vec![attach(2, &[], 0)]).expect("detach");
    assert_eq!(style(&engine, 2, "display"), None);
    assert_eq!(style(&engine, 2, "padding-top"), None);
}

#[test]
fn nearest_scope_color_scheme_overrides_global_and_updates_in_place() {
    let mut engine = group_scene();
    hover_environment(&mut engine, Some(false));
    run(
        &mut engine,
        vec![
            scope(1, 0, &[("--sytui-color-scheme", "dark")]),
            scope(2, 1, &[("--sytui-color-scheme", "light")]),
            scope(3, 1, &[]),
            attach(2, &[DARK_BG_RED], 1),
            attach(3, &[DARK_BG_RED], 2),
            attach(4, &[DARK_BG_RED], 3),
            attach(5, &[DARK_BG_RED], 0),
        ],
    )
    .expect("scoped scene");
    assert!(style(&engine, 2, "background").is_some());
    assert_eq!(style(&engine, 3, "background"), None);
    assert!(style(&engine, 4, "background").is_some(), "inherits parent mode");
    assert_eq!(style(&engine, 5, "background"), None);
    hover_environment(&mut engine, Some(true));
    commit(&mut engine);
    assert_eq!(style(&engine, 3, "background"), None, "light scope defeats global dark");
    assert!(style(&engine, 5, "background").is_some());
    run(&mut engine, vec![scope(1, 0, &[("--sytui-color-scheme", "light")])])
        .expect("switch parent");
    assert_eq!(style(&engine, 2, "background"), None);
    assert_eq!(style(&engine, 4, "background"), None, "inherited mode invalidated");
    run(&mut engine, vec![scope(1, 0, &[])]).expect("restore inherited global mode");
    assert!(style(&engine, 2, "background").is_some());
    assert!(style(&engine, 4, "background").is_some());
    assert_eq!(style(&engine, 3, "background"), None);
}
