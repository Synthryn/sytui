use std::collections::BTreeMap;

use super::{AuthoringError, AuthoringResult, assembly};
use crate::RichStyleScope;
use crate::{EngineError, EngineResult, RichStyleBudget, StyleCacheContext, StyleCascade};
use sytui_protocol::{PropertyValue, StyleAuthoring};

/// Native evidence and host preferences used for original style authoring.
///
/// Node/theme packets never carry observed state or caller-computed matches.
/// The native host supplies the effective context for the current transaction.
#[derive(Clone, Copy, Debug, Default)]
pub struct StyleAuthoringContext<'a> {
    pub(super) native: StyleCacheContext,
    pub(super) light: bool,
    pub(super) ascii: bool,
    transition: &'a [crate::MotionSampledValue],
}

impl<'a> StyleAuthoringContext<'a> {
    /// Use current native evidence, with the default dark adaptive-theme branch.
    #[must_use]
    pub const fn new(native: StyleCacheContext) -> Self {
        Self { native, light: false, ascii: false, transition: &[] }
    }

    /// Compose an already sampled native transition after authored precedence.
    ///
    /// The owner validates frame identity and lifetime and accounts for sample
    /// storage before supplying values. This compiler admits output storage and
    /// requires canonical, authorable properties with a retained representation;
    /// catalogue support alone does not imply that a property can be projected.
    /// At most [`crate::MAX_MOTION_PROPERTIES`] distinct samples are accepted.
    /// An empty slice withdraws the effect without changing the original source.
    #[must_use]
    pub const fn with_transition(mut self, values: &'a [crate::MotionSampledValue]) -> Self {
        self.transition = values;
        self
    }

    /// Set the host preference for adaptive themes; explicit theme mode wins.
    #[must_use]
    pub const fn with_light_theme(mut self, light: bool) -> Self {
        self.light = light;
        self
    }

    /// Force the ASCII glyph profile as an explicit native user override.
    #[must_use]
    pub const fn with_ascii(mut self, ascii: bool) -> Self {
        self.ascii = ascii;
        self
    }
}

/// Owned retained styles produced by native authoring compilation.
///
/// Implicit catalogue defaults are not written as authored properties.
///
/// Its reservation remains charged to the supplied budget until the owner drops
/// the styles and calls `RichStyleBudget::release_after_drop`. It is deliberately
/// not `Clone`: a consumer must admit any additional owned copy before making it.
#[derive(Debug)]
pub struct StyleAuthoringCompilation {
    styles: BTreeMap<String, PropertyValue>,
    reservation_bytes: usize,
}

impl StyleAuthoringCompilation {
    /// Borrow the canonical retained property map.
    #[must_use]
    pub const fn styles(&self) -> &BTreeMap<String, PropertyValue> {
        &self.styles
    }

    /// Return the conservative retained reservation, not a process-RSS measure.
    #[must_use]
    pub const fn reservation_bytes(&self) -> usize {
        self.reservation_bytes
    }

    /// Transfer the map and its existing reservation to the next native owner.
    /// Drop the map before retiring the returned reservation.
    #[must_use]
    pub fn into_parts(self) -> (BTreeMap<String, PropertyValue>, usize) {
        (self.styles, self.reservation_bytes)
    }
}

/// Compile validated borrowed node/theme packets through the canonical cascade.
///
/// This standalone engine boundary does not register a session mutation. The
/// caller owns the original packet storage and supplies the existing shared
/// budget; no packet bytes, state evidence or renderer limits are invented here.
///
/// # Errors
/// Returns a bounded admission error for malformed/unsupported authoring or
/// resource exhaustion. Rejection publishes no partial retained property map.
pub fn compile_style_authoring(
    node: &StyleAuthoring<'_>,
    theme: &StyleAuthoring<'_>,
    context: StyleAuthoringContext<'_>,
    budget: &mut dyn RichStyleBudget,
) -> EngineResult<StyleAuthoringCompilation> {
    let mut parent = Some(budget);
    let mut scope = RichStyleScope::new(&mut parent);
    let result = compile_inner(node, theme, context, &mut scope);
    let retained = result.as_ref().map_or(0, |value| value.reservation_bytes);
    scope.finish(retained)?;
    result.map_err(|error| match error {
        AuthoringError::Resource(error) => error,
        error => EngineError::invalid_input(error.to_string()),
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn compile_inner(
    node: &StyleAuthoring<'_>,
    theme: &StyleAuthoring<'_>,
    context: StyleAuthoringContext<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<StyleAuthoringCompilation> {
    let catalog = crate::canonical_style_catalog()
        .map_err(|_| EngineError::internal("canonical authoring catalog is invalid"))?;
    let (input, legacy_grow) = assembly::assemble(node, theme, catalog, context, budget)?;
    if input.declarations().is_empty() && context.transition.is_empty() {
        return Ok(StyleAuthoringCompilation { styles: BTreeMap::new(), reservation_bytes: 0 });
    }
    let input_bytes = input
        .owned_storage_bytes()
        .ok_or_else(|| EngineError::invalid_input("authoring declaration storage overflowed"))?;
    let cascade =
        StyleCascade::new(catalog).resolve_with_budget(&input, context.transition, budget)?;
    drop(input);
    budget.release_after_drop(input_bytes)?;
    let (styles, reservation_bytes) = crate::project_authoring_cascade(
        catalog,
        &cascade,
        context.native.rich_color_depth(),
        legacy_grow,
        budget,
    )?;
    let cascade_bytes = cascade
        .owned_storage_bytes()
        .ok_or_else(|| EngineError::invalid_input("authoring cascade storage overflowed"))?;
    drop(cascade);
    budget.release_after_drop(cascade_bytes)?;
    Ok(StyleAuthoringCompilation { styles, reservation_bytes })
}
