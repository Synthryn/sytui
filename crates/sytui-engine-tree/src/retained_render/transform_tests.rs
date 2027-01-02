//! A box that a transform brings into view is seen: what plays in it goes on.

use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::stacking_tests::{engine, fill, pixels, root, style, view, word};
use crate::style_css::LoweredValue;
use crate::style_programs_tests::run;

#[test]
fn an_animation_plays_in_a_panel_for_as_long_as_it_is_moved_into_view() {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.extend(view(3, 2));
    mutations.extend([
        word(2, "position", "absolute"),
        word(2, "translate", "0 0 0 0 0 0"),
        style(2, "top", PropertyValue::Integer(2)),
        fill(3, (47, 47, 53)),
    ]);
    let mut engine = engine(mutations);
    engine.program_eval().motion.restyle(
        NodeId::new(3).expect("node"),
        &[("animation", LoweredValue::Text("pulse|2000|linear|0".to_owned()))],
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    // What layout has in view is none of it.
    let plays = |engine: &crate::Engine| engine.motion_wake_delay_micros(|_| false).is_some();
    pixels(&mut engine);
    assert!(!plays(&engine), "off screen it waits");
    run(&mut engine, vec![word(2, "translate", "0 -100 0 -32 0 0")]).expect("moved");
    pixels(&mut engine);
    assert!(!plays(&engine), "beside the screen it waits");
    run(&mut engine, vec![word(2, "translate", "0 0 0 -32 0 0")]).expect("moved");
    pixels(&mut engine);
    assert!(plays(&engine));
    run(&mut engine, vec![word(2, "translate", "0 0 0 0 0 0")]).expect("moved");
    pixels(&mut engine);
    assert!(!plays(&engine));
}
