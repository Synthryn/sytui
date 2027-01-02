//! A box that reaches out of its parent is hit wherever it is drawn: only what cuts the picture
//! cuts the place for the pointer.

use sytui_protocol::{Mutation, PropertyValue};

use super::moved_hits_tests::{
    BUTTON, MENU, PANEL, ROOT, Session, WINDOW, int, rows, translate, view, word,
};
use super::scale_tests::{handle, property, style};

/// The cells where pictures are drawn, in layouts of cells and of pixels, and a terminal of cells.
fn sessions(scene: &[Mutation]) -> Vec<(&'static str, Session)> {
    vec![
        ("pixel layout", Session::open(true, Vec::new(), scene.to_vec())),
        ("cell layout", Session::open(false, Vec::new(), scene.to_vec())),
        ("cells", Session::in_cells(scene.to_vec())),
    ]
}

/// A panel of eight columns and three rows at column 4 and row 3 in a window of twenty by eight.
fn panel(window: &[(&str, &str)], own: &[(&str, &str)]) -> Vec<Mutation> {
    let mut made = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        style(ROOT, "direction", word("column")),
    ];
    made.extend(view(WINDOW, ROOT, 20, 8));
    made.push(style(WINDOW, "position", word("relative")));
    made.extend(view(PANEL, WINDOW, 8, 3));
    made.extend(at(PANEL, 4, 3));
    made.extend(window.iter().map(|(name, value)| style(WINDOW, name, word(value))));
    made.extend(own.iter().map(|(name, value)| style(PANEL, name, word(value))));
    made
}

fn at(node: u64, left: i64, top: i64) -> [Mutation; 3] {
    [
        style(node, "position", word("absolute")),
        style(node, "left", int(left)),
        style(node, "top", int(top)),
    ]
}

/// A button of four columns and two rows at this place in the panel.
fn button(left: i64, top: i64) -> Vec<Mutation> {
    let mut made = view(BUTTON, PANEL, 4, 2);
    made.extend(at(BUTTON, left, top));
    made
}

#[test]
fn a_child_is_hit_where_it_reaches_out_of_its_parent() {
    // Columns 10 to 14 and rows 2 to 4, over the top right corner of the panel.
    let scene = [panel(&[], &[]), button(6, -1)].concat();
    for (route, session) in sessions(&scene) {
        let places = [(10, 2), (13, 2), (11, 3), (13, 3), (9, 2), (14, 3), (9, 3), (11, 4)];
        let hit = [
            Some(BUTTON),
            Some(BUTTON),
            Some(BUTTON),
            Some(BUTTON),
            None,
            None,
            Some(PANEL),
            Some(PANEL),
        ];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}

#[test]
fn the_pointer_has_the_shape_of_the_part_that_reaches_out() {
    let mut scene = [panel(&[], &[]), button(6, -1)].concat();
    scene.push(style(BUTTON, "cursor", word("pointer")));
    for (route, session) in sessions(&scene) {
        assert_eq!(session.shape((13, 2)), Some("pointer"), "{route}");
        assert_eq!(session.shape((14, 2)), Some("auto"), "{route}");
    }
}

#[test]
fn a_child_wholly_outside_its_parent_is_hit() {
    let scene = [panel(&[], &[]), button(10, -3)].concat();
    for (route, session) in sessions(&scene) {
        let places = [(14, 0), (17, 1), (13, 0), (18, 1), (14, 2)];
        let hit = [Some(BUTTON), Some(BUTTON), None, None, None];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}

#[test]
fn a_child_in_the_flow_that_is_wider_than_its_parent_is_hit_in_full() {
    let scene = [panel(&[], &[]), view(BUTTON, PANEL, 12, 1)].concat();
    for (route, session) in sessions(&scene) {
        let places = [(4, 3), (11, 3), (12, 3), (15, 3), (16, 3), (12, 4)];
        let hit = [Some(BUTTON), Some(BUTTON), Some(BUTTON), Some(BUTTON), None, None];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}

#[test]
fn a_parent_that_hides_its_overflow_cuts_what_is_hit() {
    let scene = [panel(&[], &[("overflow", "hidden")]), button(6, -1)].concat();
    for (route, session) in sessions(&scene) {
        let places = [(10, 2), (10, 3), (11, 3), (12, 3)];
        let hit = [None, Some(BUTTON), Some(BUTTON), None];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}

#[test]
fn a_grandparent_that_hides_or_scrolls_its_overflow_cuts_what_is_hit() {
    for overflow in ["hidden", "scroll"] {
        // Columns 18 to 22 of a window that ends after column 20.
        let scene = [panel(&[("overflow", overflow)], &[]), button(14, 0)].concat();
        for (route, session) in sessions(&scene) {
            let places = [(17, 3), (18, 3), (19, 4), (20, 3), (21, 4)];
            let hit = [None, Some(BUTTON), Some(BUTTON), None, None];
            assert_eq!(session.hits(places), hit, "{overflow}, {route}");
        }
    }
}

#[test]
fn a_child_that_translate_moves_out_of_its_parent_is_hit_where_it_is_drawn() {
    let scene = [panel(&[], &[]), button(2, 0)].concat();
    for (route, mut session) in sessions(&scene) {
        // Columns 6 to 10, from rows 3 to 5 to rows 1 to 3.
        session.commit(vec![translate(BUTTON, &rows(-2))]);
        let places = [(6, 0), (6, 1), (9, 2), (6, 3), (10, 2)];
        let hit = [None, Some(BUTTON), Some(BUTTON), Some(PANEL), None];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}

#[test]
fn of_a_child_and_the_neighbour_it_reaches_over_the_upper_one_is_hit() {
    for (child_is_above, upper) in [(true, BUTTON), (false, MENU)] {
        let mut scene = [panel(&[], &[]), button(6, 0)].concat();
        scene.extend(view(MENU, WINDOW, 4, 3));
        scene.extend(at(MENU, 12, 3));
        scene.push(style(PANEL, "z-index", int(i64::from(child_is_above))));
        for (route, session) in sessions(&scene) {
            let places = [(11, 3), (12, 3), (13, 4), (14, 3), (12, 5)];
            let hit = [Some(BUTTON), Some(upper), Some(upper), Some(MENU), Some(MENU)];
            assert_eq!(session.hits(places), hit, "above: {child_is_above}, {route}");
        }
    }
}

#[test]
fn the_area_around_a_control_stays_in_its_parent_and_is_there_for_one_that_reaches_out() {
    // Two columns in the middle row, the second of them outside the panel.
    let mut scene = panel(&[], &[]);
    scene.extend(view(BUTTON, PANEL, 2, 1));
    scene.extend(at(BUTTON, 7, 1));
    scene.extend([
        property(BUTTON, "actionable", PropertyValue::Bool(true)),
        property(BUTTON, "hitSlop", int(48)),
    ]);
    for (route, session) in sessions(&scene) {
        let places = [(10, 4), (11, 3), (11, 4), (12, 4), (12, 3), (13, 4)];
        let hit = [Some(BUTTON), Some(BUTTON), Some(BUTTON), Some(BUTTON), None, None];
        assert_eq!(session.hits(places), hit, "{route}");
    }
}
