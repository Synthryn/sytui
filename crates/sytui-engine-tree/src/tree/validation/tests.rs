use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::*;

fn retained_values(source: &str, capture: bool) -> BTreeMap<String, PropertyValue> {
    let catalog = crate::canonical_style_catalog().expect("canonical catalog");
    let compilation = crate::compile_style_source(catalog, source).expect("style source");
    let theme = crate::StyleTheme::new();
    let program = if capture {
        crate::compile_style_program_with_inspection(catalog, &theme, &compilation)
            .expect("captured style program")
    } else {
        crate::compile_style_program(catalog, &theme, &compilation).expect("ordinary style program")
    };
    style_program_values(catalog, &program, crate::StyleColorDepth::TrueColor, &mut None)
        .expect("retained style values")
}

#[test]
fn style_program_retained_contextual_order_matches_with_or_without_capture() {
    for source in [
        "w-[12vw]",
        "w-4 w-[12vw]",
        "w-[12vw] w-4",
        "w-[12vw] w-(--width)",
        "min-w-[12vw]",
        "min-w-4 min-w-[12vw]",
    ] {
        assert_eq!(
            retained_values(source, false),
            retained_values(source, true),
            "inspection capture changed retained output for {source}"
        );
    }

    assert_eq!(retained_values("w-4 w-[12vw]", false), retained_values("w-[12vw]", false));
    assert_eq!(retained_values("w-[12vw] w-4", false), retained_values("w-4", false));
    assert_eq!(
        retained_values("w-[12vw] w-(--width)", false),
        retained_values("w-(--width)", false)
    );
    assert_eq!(retained_values("min-w-4 min-w-[12vw]", false), retained_values("min-w-4", false));
}
