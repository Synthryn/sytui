use super::{Quota, decode_style_authoring, record, root_packet, text, theme_packet};
use crate::{
    LayoutLength, MotionSampledValue, RichStyleBudget, StyleAuthoringContext, StyleCascade,
    StyleCascadeDeclaration, StyleCascadeInput, StyleCascadeLayer, StyleCascadePriority,
    StyleValue, TransitionDeclaration, canonical_style_catalog, compile_style_authoring,
    compile_transition, sample_compiled_transition_value,
};
use sytui_protocol::PropertyValue;

fn sample(name: &str, from: &StyleValue, to: &StyleValue, progress: u16) -> MotionSampledValue {
    let declaration = TransitionDeclaration::new([name], 100).expect("transition declaration");
    let compiled = compile_transition(canonical_style_catalog().expect("catalog"), &declaration)
        .expect("native transition");
    sample_compiled_transition_value(
        compiled.properties().first().expect("compiled property"),
        from,
        to,
        progress,
    )
    .expect("native sample")
}

fn retained_text<'a>(output: &'a crate::StyleAuthoringCompilation, name: &str) -> Option<&'a str> {
    match output.styles().get(name) {
        Some(PropertyValue::Text(value)) => Some(value.as_str()),
        _ => None,
    }
}

fn width(progress: u16) -> MotionSampledValue {
    sample(
        "width",
        &StyleValue::Length(LayoutLength::Fixed(2)),
        &StyleValue::Length(LayoutLength::Fixed(6)),
        progress,
    )
}

#[test]
fn transition_samples_compose_and_withdraw_without_rewriting_source() {
    let node_bytes = root_packet(1, record(vec![("classUtilities", text("w-9 bg-red-500"))]));
    let theme_bytes = theme_packet(vec![]);
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    for (progress, expected) in
        [(Some(0), "cells:2"), (Some(5000), "cells:4"), (Some(10000), "cells:6"), (None, "cells:9")]
    {
        let values = progress.map(width).into_iter().collect::<Vec<_>>();
        let output = compile_style_authoring(
            &node,
            &theme,
            StyleAuthoringContext::default().with_transition(&values),
            &mut quota,
        )
        .expect("composed source");
        assert_eq!(retained_text(&output, "width"), Some(expected));
        assert_eq!(retained_text(&output, "background"), Some("truecolor:fb2c36"));
        assert_eq!(quota.held, output.reservation_bytes());
        let (styles, bytes) = output.into_parts();
        drop(styles);
        quota.release_after_drop(bytes).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn transition_materializes_defaults_and_expands_shorthands_in_sample_order() {
    let node_bytes = root_packet(1, record(vec![]));
    let theme_bytes = theme_packet(vec![]);
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let values = [
        width(5000),
        sample(
            "border-width",
            &StyleValue::Length(LayoutLength::Fixed(2)),
            &StyleValue::Length(LayoutLength::Fixed(2)),
            0,
        ),
        sample(
            "border-top-width",
            &StyleValue::Length(LayoutLength::Fixed(3)),
            &StyleValue::Length(LayoutLength::Fixed(3)),
            0,
        ),
    ];
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let output = compile_style_authoring(
        &node,
        &theme,
        StyleAuthoringContext::default().with_transition(&values),
        &mut quota,
    )
    .expect("implicit properties under transition");
    assert_eq!(retained_text(&output, "width"), Some("cells:4"));
    for (name, expected) in [
        ("borderTopWidth", 3),
        ("borderRightWidth", 2),
        ("borderBottomWidth", 2),
        ("borderLeftWidth", 2),
    ] {
        assert_eq!(output.styles().get(name), Some(&PropertyValue::Integer(expected)), "{name}");
    }
    let (styles, bytes) = output.into_parts();
    drop(styles);
    quota.release_after_drop(bytes).expect("retirement");
    let output =
        compile_style_authoring(&node, &theme, StyleAuthoringContext::default(), &mut quota)
            .expect("withdrawn transition");
    assert!(output.styles().is_empty());
    assert_eq!(quota.held, 0);
}

#[test]
fn transition_precedes_importance_and_retains_underlying_provenance() {
    let catalog = canonical_style_catalog().expect("catalog");
    let values = [width(5000)];
    let property = values[0].property().id();
    let mut input = StyleCascadeInput::new();
    input
        .push_declaration(
            StyleCascadeDeclaration::new(
                StyleCascadeLayer::User,
                property,
                StyleValue::Length(LayoutLength::Fixed(21)),
            )
            .with_priority(StyleCascadePriority::new(true, None, [1, 0, 0])),
        )
        .expect("important source");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    for (samples, expected, active) in [(values.as_slice(), 4, true), (&[][..], 21, false)] {
        let computed = StyleCascade::new(catalog)
            .resolve_with_budget(&input, samples, &mut quota)
            .expect("canonical effect ordering");
        let winner = computed.get(property).expect("width winner");
        assert_eq!(winner.value(), &StyleValue::Length(LayoutLength::Fixed(expected)));
        assert_eq!(winner.provenance().layer(), StyleCascadeLayer::User);
        assert_eq!(winner.provenance().order(), 1);
        assert_eq!(winner.provenance().is_transition(), active);
        assert!(winner.priority().is_important());
        let bytes = computed.owned_storage_bytes().expect("resident size");
        assert_eq!(quota.held, bytes);
        drop(computed);
        quota.release_after_drop(bytes).expect("retirement");
    }
    assert_eq!(quota.held, 0);
}

#[test]
fn rejected_transition_and_source_validation_retire_temporary_ownership() {
    let node_bytes = root_packet(1, record(vec![("classUtilities", text("w-9"))]));
    let theme_bytes = theme_packet(vec![]);
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    for count in [2, crate::MAX_MOTION_PROPERTIES + 1] {
        let values = vec![width(5000); count];
        let error = compile_style_authoring(
            &node,
            &theme,
            StyleAuthoringContext::default().with_transition(&values),
            &mut quota,
        )
        .expect_err("invalid sample set");
        assert_eq!(error.kind(), crate::EngineErrorKind::InvalidInput);
        assert_eq!(quota.held, 0);
    }
    let values = [width(5000)];
    let invalid_bytes = root_packet(1, record(vec![("classUtilities", text("hover:w-bogus"))]));
    let invalid = decode_style_authoring(&invalid_bytes).expect("invalid authored utility packet");
    assert!(
        compile_style_authoring(
            &invalid,
            &theme,
            StyleAuthoringContext::default().with_transition(&values),
            &mut quota,
        )
        .is_err()
    );
    assert_eq!(quota.held, 0);
}

struct PeakQuota {
    held: usize,
    peak: usize,
    limit: usize,
}

impl RichStyleBudget for PeakQuota {
    fn reserve(&mut self, bytes: usize) -> crate::EngineResult<()> {
        let next = self
            .held
            .checked_add(bytes)
            .filter(|next| *next <= self.limit)
            .ok_or_else(|| crate::EngineError::invalid_state("test resident quota"))?;
        self.held = next;
        self.peak = self.peak.max(next);
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> crate::EngineResult<()> {
        self.held = self
            .held
            .checked_sub(bytes)
            .ok_or_else(|| crate::EngineError::internal("test resident underflow"))?;
        Ok(())
    }
}

#[test]
fn unsupported_transition_projection_refuses_before_cascade_allocation() {
    let catalog = canonical_style_catalog().expect("catalog");
    let values = [sample("z-index", &StyleValue::Integer(1), &StyleValue::Integer(2), 5000)];
    let mut quota = PeakQuota { held: 0, peak: 0, limit: 0 };
    let error = StyleCascade::new(catalog)
        .resolve_with_budget(&StyleCascadeInput::new(), &values, &mut quota)
        .expect_err("no retained projection for this canonical property");
    assert_eq!(error.kind(), crate::EngineErrorKind::InvalidInput);
    assert_eq!(quota.held, 0);
}

#[test]
fn post_assembly_transition_output_refusal_retires_borrowed_and_owned_candidates() {
    let node_bytes = root_packet(1, record(vec![("classUtilities", text("w-9"))]));
    let theme_bytes = theme_packet(vec![]);
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let catalog = canonical_style_catalog().expect("catalog");
    let values = [width(5000)];
    let context = StyleAuthoringContext::default().with_transition(&values);
    let mut probe = PeakQuota { held: 0, peak: 0, limit: 4 * 1024 * 1024 };
    {
        let mut parent = Some(&mut probe as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let (input, _) =
            super::super::assembly::assemble(&node, &theme, catalog, context, &mut scope)
                .expect("complete source assembly");
        drop(input);
        scope.finish(0).expect("assembled source retirement");
    }
    assert_eq!(probe.held, 0);
    let assembly_peak = probe.peak;
    probe.peak = 0;
    let output = compile_style_authoring(&node, &theme, context, &mut probe)
        .expect("active transition positive control");
    assert_eq!(retained_text(&output, "width"), Some("cells:4"));
    assert!(probe.peak > assembly_peak, "fixture must reach a larger post-assembly admission");
    let limit = probe.peak - 1;
    let (styles, bytes) = output.into_parts();
    drop(styles);
    probe.release_after_drop(bytes).expect("positive control retirement");
    assert_eq!(probe.held, 0);
    let mut constrained = PeakQuota { held: 0, peak: 0, limit };
    let error = compile_style_authoring(&node, &theme, context, &mut constrained)
        .expect_err("post-assembly output admission refusal");
    assert_eq!(error.kind(), crate::EngineErrorKind::InvalidState);
    assert!(constrained.peak >= assembly_peak);
    assert_eq!(constrained.held, 0);
}

#[test]
fn inactive_unprojectable_utility_is_not_silently_discarded() {
    let node_bytes = root_packet(1, record(vec![("classUtilities", text("hover:z-1"))]));
    let theme_bytes = theme_packet(vec![]);
    let node = decode_style_authoring(&node_bytes).expect("node");
    let theme = decode_style_authoring(&theme_bytes).expect("theme");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let error =
        compile_style_authoring(&node, &theme, StyleAuthoringContext::default(), &mut quota)
            .expect_err("inactive unsupported retained property");
    assert_eq!(error.kind(), crate::EngineErrorKind::InvalidInput);
    assert_eq!(quota.held, 0);
}
