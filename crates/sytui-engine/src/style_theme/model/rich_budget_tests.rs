use super::*;
use crate::{
    EngineError, EngineResult, PaintColor, RichStyleBudget, StyleGradient, StyleGradientStop,
    StyleInheritance, StylePaintColor, StyleRegistry, StyleRegistryEntry, StyleSemanticColor,
    StyleValueType,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;
struct Quota {
    limit: usize,
    held: usize,
    peak: usize,
}
impl Quota {
    const fn new(limit: usize) -> Self {
        Self { limit, held: 0, peak: 0 }
    }
}
impl RichStyleBudget for Quota {
    fn reserve(&mut self, bytes: usize) -> EngineResult<()> {
        let next = self
            .held
            .checked_add(bytes)
            .ok_or_else(|| EngineError::invalid_input("quota overflow"))?;
        if next > self.limit {
            return Err(EngineError::invalid_input("rich quota"));
        }
        self.held = next;
        self.peak = self.peak.max(next);
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_sub(bytes).ok_or_else(|| EngineError::internal("quota underflow"))?;
        Ok(())
    }
}
fn tree<Key, Value>() -> usize {
    1024 + 12 * core::mem::size_of::<(Key, Value)>()
}
fn metadata() -> usize {
    tree::<StylePropertyId, StyleValue>()
        + tree::<StylePropertyId, StyleValueProvenance>()
        + tree::<StylePropertyId, StyleDependencySet>()
}
fn registry() -> Result<StyleRegistry, crate::StyleRegistryError> {
    StyleRegistry::new(
        sytui_protocol::Revision::new(0, 5),
        [StyleRegistryEntry::new(
            StylePropertyId::new(139)?,
            "sytui.core",
            "gradient",
            StyleValueType::Gradient,
            StyleValue::Gradient(None),
            StyleInheritance::NotInherited,
            crate::StyleFallbackCategory::CompositedMedia,
        )?],
        [],
    )
}

#[test]
fn rich_theme_exact_boundary_reserves_clone_length_and_refunds_failure() -> TestResult {
    let registry = registry()?;
    let theme = StyleTheme::new();
    let property = StylePropertyId::new(139)?;
    let mut stops = Vec::with_capacity(256);
    stops.push(StyleGradientStop::try_new(0, PaintColor::rgb(1, 2, 3).into())?);
    stops.push(StyleGradientStop::try_new(10_000, StyleSemanticColor::Ansi16(12).into())?);
    let mut local = StyleDeclarations::new();
    local.set(property, StyleValue::Gradient(Some(StyleGradient::try_new(stops)?)));
    let expected = metadata() + 2 * core::mem::size_of::<StyleGradientStop>();
    let resolver = StyleThemeResolver::new(&registry, &theme);
    let mut exact = Quota::new(expected);
    let computed = resolver.resolve_style_with_rich_budget(&local, &mut exact)?;
    assert_eq!(exact.held, expected);
    assert_eq!(exact.peak, expected);
    assert!(
        matches!(computed.value(property), Some(StyleValue::Gradient(Some(value))) if value.stops().len() == 2)
    );
    let mut tight = Quota::new(expected - 1);
    assert!(resolver.resolve_style_with_rich_budget(&local, &mut tight).is_err());
    assert_eq!(tight.held, 0);
    Ok(())
}

#[test]
fn repeated_long_color_aliases_retire_each_reference_scratch() -> TestResult {
    let registry = registry()?;
    let property = StylePropertyId::new(139)?;
    let mut tokens = Vec::new();
    for index in 0..31 {
        let value = if index == 30 {
            StyleTokenValue::Literal(StyleValue::Color(PaintColor::rgba(1, 2, 3, 4)))
        } else {
            StyleTokenValue::Reference(StyleTokenReference::named(format!("c{}", index + 1))?)
        };
        tokens.push(StyleToken::named(format!("c{index}"), value)?);
    }
    let theme = StyleTheme::from_tokens(tokens)?;
    let stop = StyleGradientStop::try_new(0, StyleSemanticColor::token("c0")?.into())?;
    let mut local = StyleDeclarations::new();
    local.set(property, StyleValue::Gradient(Some(StyleGradient::try_new(vec![stop; 256])?)));
    let resolver = StyleThemeResolver::new(&registry, &theme);
    let mut quota = Quota::new(256 * 1024);
    let computed = resolver.resolve_style_with_rich_budget(&local, &mut quota)?;
    let expected = metadata()
        + 256 * core::mem::size_of::<StyleGradientStop>()
        + 2 * (31 * tree::<StyleTokenReference, ()>() + 10 * 7 + 21 * 8);
    assert_eq!(quota.held, expected);
    let Some(StyleValue::Gradient(Some(value))) = computed.value(property) else {
        return Err("resolved gradient missing".into());
    };
    assert_eq!(value.stops().len(), 256);
    assert!(
        value
            .stops()
            .iter()
            .all(|stop| stop.color() == &StylePaintColor::Rgba(PaintColor::rgba(1, 2, 3, 4)))
    );
    assert_eq!(computed.dependencies().tokens().len(), 31);
    let mut tight = Quota::new(64 * 1024);
    assert!(resolver.resolve_style_with_rich_budget(&local, &mut tight).is_err());
    assert_eq!(tight.held, 0);
    Ok(())
}

#[test]
fn semantic_fallback_retains_diagnostic_owners_but_not_failed_paint() -> TestResult {
    let registry = registry()?;
    let property = StylePropertyId::new(139)?;
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "c0",
        StyleTokenValue::Reference(StyleTokenReference::named("c0")?),
    )?])?;
    let mut local = StyleDeclarations::new();
    local.set(
        property,
        StyleValue::Gradient(Some(StyleGradient::try_new(vec![StyleGradientStop::try_new(
            0,
            StyleSemanticColor::token("c0")?.into(),
        )?])?)),
    );
    let mut quota = Quota::new(256 * 1024);
    let computed = StyleThemeResolver::new(&registry, &theme)
        .resolve_style_with_rich_budget(&local, &mut quota)?;
    assert_eq!(computed.value(property), Some(&StyleValue::Gradient(None)));
    let diagnostic = computed.diagnostics.first().ok_or("diagnostic missing")?;
    assert_eq!(diagnostic.code(), StyleThemeDiagnosticCode::Cycle);
    assert_eq!(diagnostic.message(), "SYTUI_THEME_CYCLE: reference cycle (theme:c0 -> theme:c0)");
    let provenance = computed.provenance.get(&property).ok_or("provenance missing")?;
    assert!(provenance.is_fallback());
    let expected = metadata()
        + 2 * (tree::<StyleTokenReference, ()>() + 7)
        + provenance.token_chain.capacity() * core::mem::size_of::<StyleTokenReference>()
        + 14
        + computed.diagnostics.capacity() * core::mem::size_of::<StyleThemeDiagnostic>()
        + diagnostic.provenance.capacity() * core::mem::size_of::<StyleTokenReference>()
        + 14
        + 7
        + diagnostic.message.capacity();
    assert_eq!(quota.held, expected);
    Ok(())
}
