use super::style_capture_tests::{batch, classes, handle, scene};
use crate::{
    StyleAssignmentCause, StyleAssignmentEntry, StyleAssignmentInspection, StylePropertyId,
};

fn property(name: &str) -> StylePropertyId {
    crate::canonical_style_catalog()
        .expect("catalog")
        .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
        .expect("property")
        .id()
}

fn assignments(source: &str) -> StyleAssignmentInspection {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, source)])).expect("classes");
    engine.style_class_capture().expect("capture").assignments().clone()
}

fn entry<'a>(set: &'a StyleAssignmentInspection, target: &str) -> &'a StyleAssignmentEntry {
    set.entry(target).unwrap_or_else(|| panic!("missing assignment {target}: {set:?}"))
}

fn contributors(entry: &StyleAssignmentEntry) -> Vec<StylePropertyId> {
    entry.contributors().collect()
}

#[test]
fn computed_reads_name_exactly_their_property_and_unattributed_payloads_stay_unknown() {
    let set = assignments("grow shadow-md [pointer-events:none]");
    let grow = entry(&set, "flex-grow");
    assert_eq!(
        (grow.cause(), grow.is_known(), contributors(grow)),
        (StyleAssignmentCause::Computed, true, vec![property("flex-grow")])
    );
    let pointer = entry(&set, "pointerEvents");
    assert_eq!(contributors(pointer), vec![property("pointer-events")]);
    let shadow = entry(&set, "shadow");
    assert!(!shadow.is_known(), "rich payloads are not scalar fields");
    assert_eq!((shadow.cause(), shadow.contributor_count()), (StyleAssignmentCause::Unknown, 0));
    assert!(contributors(shadow).is_empty());
}

#[test]
fn emphasis_contributors_follow_emitted_order_and_count_all_of_them() {
    let set = assignments("underline italic font-bold [text-intensity:dim] [text-inverse:inverse]");
    let emphasis = entry(&set, "emphasis");
    assert_eq!(emphasis.cause(), StyleAssignmentCause::Emphasis);
    assert!(emphasis.is_known());
    assert_eq!(emphasis.contributor_count(), 5, "all five properties contributed");
    assert_eq!(
        contributors(emphasis),
        vec![property("font-weight"), property("text-intensity"), property("text-inverse")],
        "bold, dim, inverse sort first; only three summaries are retained"
    );
}

#[test]
fn emphasis_without_any_emitted_value_is_known_and_empty() {
    let set = assignments("font-light");
    let emphasis = entry(&set, "emphasis");
    assert!(emphasis.is_known());
    assert_eq!(emphasis.contributor_count(), 0);
    assert_eq!(entry(&set, "fontWeight").contributors().next(), Some(property("font-weight")));
}

#[test]
fn contextual_length_overwrites_the_lowered_width_but_a_later_static_width_does_not() {
    let context = assignments("w-4 w-[12vw]");
    let width = entry(&context, "width");
    assert_eq!(width.cause(), StyleAssignmentCause::Context);
    assert_eq!(contributors(width), vec![property("width")]);

    let overwritten = assignments("w-[12vw] w-4");
    let width = entry(&overwritten, "width");
    assert_eq!(width.cause(), StyleAssignmentCause::Computed, "static width wins, no context");
    assert_eq!(contributors(width), vec![property("width")]);
}

#[test]
fn composed_gradient_names_its_stops_in_position_order() {
    let set = assignments("bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff]");
    let gradient = entry(&set, "gradient");
    assert_eq!(gradient.cause(), StyleAssignmentCause::Computed);
    assert_eq!(
        contributors(gradient),
        vec![
            property("gradient-from-color"),
            property("gradient-via-color"),
            property("gradient-to-color")
        ]
    );
    assert!(set.entry("gradientDirection").is_some(), "direction stays recorded");

    // A direction without stops draws nothing: the removed keys leave no evidence.
    let inert = assignments("bg-gradient-to-r from-[#ff0000]");
    assert!(entry(&inert, "gradient").is_known());
    let stopless = assignments("bg-gradient-to-r");
    assert!(stopless.entry("gradient").is_none());
}

#[test]
fn the_synthetic_explicit_flag_has_no_single_contributor() {
    let set = assignments("border-2");
    assert!(!entry(&set, "borderWidthsExplicit").is_known());
}

#[test]
fn evidence_is_redacted_to_closed_keys_and_scalar_summaries() {
    let set = assignments("bg-[#123456] [font-family:secret-family]");
    let rendered = format!("{set:?}");
    assert!(!rendered.contains("123456"), "{rendered}");
    assert!(!rendered.contains("secret-family"), "{rendered}");
    assert!(entry(&set, "background").value().is_redacted());
}

#[test]
fn a_replacing_lowering_replaces_the_evidence() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "grow")])).expect("first");
    assert!(
        engine.style_class_capture().expect("first").assignments().entry("flex-grow").is_some()
    );
    engine.apply_batch(&batch(3, vec![classes(2, "gap-2")])).expect("second");
    let current = engine.style_class_capture().expect("second");
    assert!(current.assignments().entry("flex-grow").is_none(), "no stale evidence survives");
    assert!(current.assignments().entry("gap").is_some());
}

fn width_property(key: &str) -> &'static str {
    match key {
        "borderTopWidth" => "border-top-width",
        "borderRightWidth" => "border-right-width",
        "borderBottomWidth" => "border-bottom-width",
        _ => "border-left-width",
    }
}

/// Every border edge names the property whose computed width the lowering
/// actually assigned last: its computed value equals the retained edge width.
fn assert_edges_name_their_assigner(source: &str) {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, source)])).expect("classes");
    let capture = engine.style_class_capture().expect("capture");
    let catalog = crate::canonical_style_catalog().expect("catalog");
    let node = engine.node(handle(2)).expect("node");
    for key in ["borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"] {
        let item = entry(capture.assignments(), key);
        assert!(item.is_known(), "{source}: {key}");
        let [assigner] = contributors(item)[..] else { panic!("{source}: {key} one assigner") };
        let name = catalog.get(assigner).expect("assigner").name();
        assert!(
            name == "border-width" || name == width_property(key),
            "{source}: {key} was assigned by unrelated {name}"
        );
        let computed = capture.captured_program().computed().value(assigner).expect("computed");
        let retained = node.styles().get(key).expect("retained edge");
        assert_eq!(
            retained,
            &sytui_protocol::PropertyValue::Integer(match computed {
                crate::StyleValue::Length(crate::LayoutLength::Fixed(width)) => i64::from(*width),
                other => panic!("{other:?}"),
            }),
            "{source}: {key}"
        );
    }
}

#[test]
fn border_edges_name_the_property_that_actually_assigned_them() {
    for source in [
        "border-2 border-t-8",
        "border-t-8 border-2",
        "border-0 border-t-8",
        "border-x-4 border-2",
        "border-2 border-x-4",
        "border-2 border-t-2",
        "border-t-4 border-red-500",
    ] {
        assert_edges_name_their_assigner(source);
    }
}

#[test]
fn side_width_leaves_the_untouched_edges_and_the_color_with_their_own_assigners() {
    let set = assignments("border-2 border-t-8 border-red-500");
    let top = contributors(entry(&set, "borderTopWidth"));
    let right = contributors(entry(&set, "borderRightWidth"));
    assert_eq!(
        right,
        vec![property("border-right-width")],
        "the shorthand expands per edge, so an untouched edge keeps its own expansion"
    );
    assert_eq!(top, vec![property("border-top-width")]);
    assert_eq!(contributors(entry(&set, "border")), vec![property("border-color")]);
}

#[test]
fn equal_value_assignment_still_replaces_the_earlier_assigner() {
    let set = assignments("border-2 border-t-2");
    let expected = [property("border-width"), property("border-top-width")]
        .into_iter()
        .max()
        .expect("two candidates");
    assert_eq!(
        contributors(entry(&set, "borderTopWidth")),
        vec![expected],
        "lowering assigns in ascending property-id order, so the larger id writes last even when equal"
    );
}

#[test]
fn skipped_semantic_and_default_colors_never_invent_a_contributor() {
    let literal = assignments("bg-red-500");
    assert_eq!(contributors(entry(&literal, "background")), vec![property("background-color")]);

    let semantic = assignments("bg-surface");
    let background = entry(&semantic, "background");
    assert!(!background.is_known(), "an unresolved semantic token assigns no color field");
    assert_eq!(background.contributor_count(), 0);
}

#[test]
fn lowered_scalar_fields_name_their_assigning_property() {
    let set = assignments("row gap-2 justify-center items-center text-center opacity-50");
    for (key, name) in [
        ("direction", "direction"),
        ("gap", "gap"),
        ("justify", "justify-content"),
        ("align", "align-items"),
        ("textAlign", "text-align"),
        ("opacity", "opacity"),
    ] {
        let item = entry(&set, key);
        assert!(item.is_known(), "{key}");
        assert_eq!(contributors(item), vec![property(name)], "{key}");
    }
}

#[test]
fn observation_never_changes_the_lowered_styles() {
    for source in [
        "grow gap-2 justify-center [pointer-events:none]",
        "underline italic font-bold [text-intensity:dim] [text-inverse:inverse]",
        "w-4 w-[12vw] border-2 border-t-8 bg-red-500",
        "bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff] shadow-md",
        "font-light [disabled:true] opacity-50 rounded-lg",
    ] {
        let mut plain = scene();
        plain.apply_batch(&batch(2, vec![classes(2, source)])).expect("plain");
        let mut observed = scene();
        observed.select_style_class_capture(Some(handle(2))).expect("select");
        observed.apply_batch(&batch(2, vec![classes(2, source)])).expect("observed");
        assert!(observed.style_class_capture().is_some(), "{source}");
        assert_eq!(
            observed.node(handle(2)).expect("node").styles(),
            plain.node(handle(2)).expect("node").styles(),
            "{source}"
        );
    }
}
