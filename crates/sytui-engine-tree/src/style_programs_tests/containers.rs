use sytui_protocol::{Mutation, PropertyValue};

use super::{attach, fixture, handle, register, run, text, with_id};
use crate::{Engine, LayoutViewport, StyleCacheNodeIdentity, StyleLocalVariantContext};

const GRID: u32 = 2;
const GRID_COLS_3: u32 = 3;
const CONTAINER_MD_FLEX: u32 = 25;
const VIEWPORT: LayoutViewport = LayoutViewport { columns: 100, rows: 24 };

fn set(id: u64, name: &str, value: &str) -> Mutation {
    Mutation::SetStyle {
        handle: handle(id),
        name: text(name),
        value: PropertyValue::Text(text(value)),
    }
}

/// Root 1, container 2 of `width` columns, row-direction view 3 holding two 10-column views.
/// View 3 is a grid until its `@md:flex` program activates (container `@md` is 56 columns).
fn scene(width: &str, programs: &[u32]) -> Engine {
    scene_with_items(width, programs, "cells:10")
}

fn scene_with_items(width: &str, programs: &[u32], item: &str) -> Engine {
    let mut engine = Engine::new();
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::CreateView { handle: handle(4), parent: handle(3) },
        Mutation::CreateView { handle: handle(5), parent: handle(3) },
        set(3, "direction", "row"),
        set(4, "width", item),
        set(4, "height", "cells:1"),
        set(5, "width", item),
        set(5, "height", "cells:1"),
        register(&[2, 3, 23]),
        attach(3, programs, 0),
    ];
    if width.is_empty() {
        // A retained root now fills the screen and stretches its child; keep the container
        // content-sized (`align-self: start`) so its width still depends on the query.
        operations.push(set(2, "align-self", "start"));
    } else {
        operations.push(set(2, "width", width));
    }
    run(&mut engine, operations).expect("scene");
    let mut container = StyleLocalVariantContext::new();
    container.set_container(Some(String::new())).expect("container");
    engine
        .set_style_state_evidence(&[(StyleCacheNodeIdentity::new(2, 1), container)])
        .expect("evidence");
    run(&mut engine, vec![]).expect("commit evidence");
    engine
}

fn display(engine: &Engine) -> Option<String> {
    match engine.node(handle(3)).expect("node").styles().get("display")? {
        PropertyValue::Text(text) => Some(text.as_str().to_owned()),
        _ => None,
    }
}

fn second_x(result: &crate::LayoutResult) -> i32 {
    result.placements.all().iter().find(|p| p.id == 5).expect("placement").rect.x
}

fn solves(engine: &Engine) -> usize {
    engine.layout_work_stats().solves
}

#[test]
fn container_md_flips_layout_in_one_frame_at_56_columns() {
    for (width, flips) in [(55, false), (56, true), (57, true)] {
        let mut engine = scene(&format!("cells:{width}"), &[GRID, CONTAINER_MD_FLEX]);
        let result = engine.layout(VIEWPORT).expect("layout");
        assert_eq!(display(&engine).as_deref() == Some("flex"), flips, "width {width}");
        assert_eq!(second_x(&result), if flips { 10 } else { 0 }, "width {width}");
        assert_eq!(solves(&engine), if flips { 2 } else { 1 }, "width {width}");
    }
}

#[test]
fn a_resized_container_flips_back_in_the_same_layout_call() {
    let mut engine = scene("cells:56", &[GRID, CONTAINER_MD_FLEX]);
    assert_eq!(second_x(&engine.layout(VIEWPORT).expect("layout")), 10);
    run(&mut engine, vec![set(2, "width", "cells:55")]).expect("resize");
    assert_eq!(second_x(&engine.layout(VIEWPORT).expect("layout")), 0);
    assert_eq!(display(&engine).as_deref(), Some("grid"));
}

#[test]
fn layout_without_container_dependents_runs_one_pass() {
    // Programs attached, but nothing queries a container.
    let mut engine = scene("cells:80", &[GRID]);
    engine.layout(VIEWPORT).expect("layout");
    assert_eq!(solves(&engine), 1);
    // A queried container whose measurement leaves every outcome unchanged re-solves nothing.
    let mut engine = scene("cells:10", &[GRID, CONTAINER_MD_FLEX]);
    engine.layout(VIEWPORT).expect("layout");
    assert_eq!(solves(&engine), 1);
}

#[test]
fn a_self_sizing_container_oscillation_terminates_with_a_diagnostic() {
    // Three 20-column grid tracks make the container 60 columns (flex on), the flex row only
    // 40 (flex off): the query result changes the width that decides it.
    let mut engine = scene_with_items("", &[GRID, GRID_COLS_3, CONTAINER_MD_FLEX], "cells:20");
    engine.layout(VIEWPORT).expect("layout terminates");
    let solved = solves(&engine);
    assert_eq!(solved, 5, "initial solve plus one per budgeted container update");
    let diagnostics = engine.take_style_diagnostics();
    assert!(
        diagnostics.iter().any(|d| d.code == "SYTUI_CONDITION_CONTAINER_LOOP"),
        "{diagnostics:?}"
    );
}

#[test]
fn a_resolved_container_type_makes_a_container_without_evidence_from_the_host() {
    const CONTAINER: u32 = 22;
    for (width, flips) in [(55, false), (56, true)] {
        let mut engine = scene_with_items(&format!("cells:{width}"), &[GRID], "cells:10");
        engine.set_style_state_evidence(&[]).expect("no host evidence");
        run(
            &mut engine,
            vec![
                Mutation::RegisterPrograms { packets: vec![with_id(fixture(22), CONTAINER)] },
                attach(2, &[CONTAINER], 0),
                attach(3, &[GRID, CONTAINER_MD_FLEX], 0),
            ],
        )
        .expect("attach");
        engine.layout(VIEWPORT).expect("layout");
        engine.layout(VIEWPORT).expect("layout");
        assert_eq!(display(&engine).as_deref() == Some("flex"), flips, "width {width}");
    }
}
