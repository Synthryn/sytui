use sytui_engine::{
    PaintColor, PaintPoint, STYLE_CORE_NAMESPACE, StyleFallbackCategory, StyleGradient,
    StyleGradientStop, StyleInheritance, StylePaintColor, StylePropertyId, StyleRegistry,
    StyleRegistryEntry, StyleSemanticColor, StyleShadow, StyleValue, StyleValueType,
};
use sytui_protocol::Revision;

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn registry(
    kind: StyleValueType,
    value: StyleValue,
) -> Result<StyleRegistry, sytui_engine::StyleRegistryError> {
    StyleRegistry::new(
        Revision::new(0, 5),
        [StyleRegistryEntry::new(
            StylePropertyId::new(139)?,
            STYLE_CORE_NAMESPACE,
            "gradient",
            kind,
            value,
            StyleInheritance::NotInherited,
            StyleFallbackCategory::CompositedMedia,
        )?],
        [],
    )
}

fn gradient_wire() -> Vec<u8> {
    // SYRG0.5, no ranges, one core gradient; schema10 and five ordered stops.
    let mut bytes = vec![83, 89, 82, 71, 0, 0, 5, 0, 0, 0, 1, 0, 0, 0, 139, 0, 0, 0, 10, 0, 0, 0];
    bytes.extend_from_slice(b"sytui.core");
    bytes.extend_from_slice(&[8, 0, 0, 0]);
    bytes.extend_from_slice(b"gradient");
    bytes.extend_from_slice(&[10, 1, 5, 0, 0, 0, 0, 0, 0, 1, 6, 0, 0, 0]);
    bytes.extend_from_slice(b"accent");
    bytes.extend_from_slice(&[16, 39, 2, 1, 2, 3, 4, 16, 39, 3, 12, 16, 39, 4, 200]);
    bytes.extend_from_slice(&[1, 0, 0, 0, 1, 0]);
    bytes
}

#[test]
fn rich_registry_matches_independent_wire_and_preserves_nested_identities() -> TestResult {
    let gradient = StyleGradient::try_new(vec![
        StyleGradientStop::try_new(0, StyleSemanticColor::TerminalDefault.into())?,
        StyleGradientStop::try_new(0, StyleSemanticColor::token("accent")?.into())?,
        StyleGradientStop::try_new(10_000, PaintColor::rgba(1, 2, 3, 4).into())?,
        StyleGradientStop::try_new(10_000, StyleSemanticColor::Ansi16(12).into())?,
        StyleGradientStop::try_new(10_000, StyleSemanticColor::Ansi256(200).into())?,
    ])?;
    let source = registry(StyleValueType::Gradient, StyleValue::Gradient(Some(gradient)))?;
    let wire = gradient_wire();
    assert_eq!(source.canonical_bytes()?, wire);
    assert_eq!(StyleRegistry::from_bytes(&wire)?, source);
    for length in 0..wire.len() {
        assert!(StyleRegistry::from_bytes(&wire[..length]).is_err(), "truncated at {length}");
    }
    for (offset, value) in [(46, 0), (47, 1), (48, 17), (50, 255)] {
        let mut invalid = wire.clone();
        invalid[offset] = value;
        if offset == 48 {
            invalid[49] = 39;
        }
        assert!(StyleRegistry::from_bytes(&invalid).is_err(), "invalid field at {offset}");
    }
    let mut descending = wire;
    descending[48] = 1;
    assert!(StyleRegistry::from_bytes(&descending).is_err());
    Ok(())
}

#[test]
fn absent_rich_values_still_require_the_new_registry_revision() -> TestResult {
    for (schema, value) in [
        (StyleValueType::Gradient, StyleValue::Gradient(None)),
        (StyleValueType::Shadow, StyleValue::Shadow(None)),
    ] {
        let source = registry(schema, value)?;
        let mut bytes = source.canonical_bytes()?;
        assert_eq!(StyleRegistry::from_bytes(&bytes)?, source);
        assert!(StyleRegistry::new(Revision::new(0, 4), source.entries().to_vec(), []).is_err());
        bytes[6] = 4;
        assert!(StyleRegistry::from_bytes(&bytes).is_err());
    }
    Ok(())
}

#[test]
fn rich_value_bounds_include_token_names_and_owned_stop_capacity() -> TestResult {
    let color = StylePaintColor::Semantic(StyleSemanticColor::Token("bad token".into()));
    assert!(StyleGradientStop::try_new(0, color).is_err());
    assert!(StyleGradientStop::try_new(0, StyleSemanticColor::Ansi16(16).into()).is_err());
    assert!(StyleGradient::try_new(Vec::new()).is_err());
    let stop = StyleGradientStop::try_new(10_000, StyleSemanticColor::TerminalDefault.into())?;
    let accepted = StyleGradient::try_new(vec![stop.clone(); 256])?;
    assert!(registry(StyleValueType::Gradient, StyleValue::Gradient(Some(accepted))).is_ok());
    assert!(StyleGradient::try_new(vec![stop.clone(); 257]).is_err());
    let mut oversized = Vec::with_capacity(257);
    oversized.push(stop);
    assert!(StyleGradient::try_new(oversized).is_err());
    for (offset, blur, spread) in
        [(PaintPoint::new(-32_768, 32_768), 32_768, 32_768), (PaintPoint::new(0, 0), 0, 0)]
    {
        let shadow =
            StyleShadow::try_new(offset, blur, spread, PaintColor::rgba(1, 2, 3, 4).into())?;
        let source = registry(StyleValueType::Shadow, StyleValue::Shadow(Some(shadow)))?;
        assert_eq!(StyleRegistry::from_bytes(&source.canonical_bytes()?)?, source);
    }
    for (offset, blur, spread) in [
        (PaintPoint::new(-32_769, 0), 0, 0),
        (PaintPoint::new(0, 32_769), 0, 0),
        (PaintPoint::new(0, 0), 32_769, 0),
        (PaintPoint::new(0, 0), 0, 32_769),
    ] {
        assert!(StyleShadow::try_new(offset, blur, spread, PaintColor::default().into()).is_err());
    }
    Ok(())
}
