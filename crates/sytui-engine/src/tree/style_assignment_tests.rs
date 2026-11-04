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
fn computed_reads_name_exactly_their_property_and_lowered_fields_stay_unknown() {
    let set = assignments("grow gap-2 justify-center [pointer-events:none]");
    let grow = entry(&set, "flex-grow");
    assert_eq!(
        (grow.cause(), grow.is_known(), contributors(grow)),
        (StyleAssignmentCause::Computed, true, vec![property("flex-grow")])
    );
    let pointer = entry(&set, "pointerEvents");
    assert_eq!(contributors(pointer), vec![property("pointer-events")]);
    for lowered in ["gap", "justify"] {
        let item = entry(&set, lowered);
        assert!(!item.is_known(), "{lowered} reads a final StyleIR field");
        assert_eq!((item.cause(), item.contributor_count()), (StyleAssignmentCause::Unknown, 0));
        assert!(contributors(item).is_empty());
    }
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
    assert_eq!(width.cause(), StyleAssignmentCause::Unknown, "static width wins, no context");
    assert!(!width.is_known());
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
fn synthetic_border_widths_are_explicitly_unknown() {
    let set = assignments("border-2");
    for key in ["borderWidthsExplicit", "borderTopWidth", "borderLeftWidth"] {
        assert!(!entry(&set, key).is_known(), "{key}");
    }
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
