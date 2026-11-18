use std::{cmp::Ordering, collections::BTreeMap};

use crate::{StyleCatalog, StyleCatalogEntry, StylePropertyId};

use super::{MAX_STYLE_CASCADE_DECLARATIONS, StyleCascadeError, StyleCascadeLayer};

/// Fixed-size priority within the application's existing source layers.
///
/// Named stylesheet layers are distinct from application source layers.
/// Specificity components are IDs, class-like selectors, then type selectors.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct StyleCascadePriority {
    important: bool,
    stylesheet_layer: Option<u16>,
    specificity: [u16; 3],
}

impl StyleCascadePriority {
    /// Construct priority for an already-admitted declaration.
    ///
    /// `None` denotes unlayered CSS. Named layer ordinals follow declaration
    /// order; their precedence reverses for important declarations.
    #[must_use]
    pub const fn new(
        important: bool,
        stylesheet_layer: Option<u16>,
        specificity: [u16; 3],
    ) -> Self {
        Self { important, stylesheet_layer, specificity }
    }

    /// Return whether this declaration is important.
    #[must_use]
    pub const fn is_important(self) -> bool {
        self.important
    }

    /// Return the named stylesheet layer ordinal, or `None` for unlayered CSS.
    #[must_use]
    pub const fn stylesheet_layer(self) -> Option<u16> {
        self.stylesheet_layer
    }

    /// Return the lexicographically ordered selector specificity components.
    #[must_use]
    pub const fn specificity(self) -> [u16; 3] {
        self.specificity
    }

    fn compare(
        self,
        layer: StyleCascadeLayer,
        other: Self,
        other_layer: StyleCascadeLayer,
    ) -> Ordering {
        self.important
            .cmp(&other.important)
            .then_with(|| layer.precedence().cmp(&other_layer.precedence()))
            .then_with(|| self.compare_stylesheet_layer(other))
            .then_with(|| self.specificity.cmp(&other.specificity))
    }

    fn compare_stylesheet_layer(self, other: Self) -> Ordering {
        let order = match (self.stylesheet_layer, other.stylesheet_layer) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(left), Some(right)) => left.cmp(&right),
        };
        if self.important { order.reverse() } else { order }
    }
}

/// Provenance retained for one winning property value.
///
/// `order` is the one-based declaration position within `layer`; zero is
/// reserved for the catalog's implicit default. Compact source identity and a
/// transition marker avoid retaining selector strings, rule text, or frontend objects.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCascadeProvenance {
    layer: StyleCascadeLayer,
    order: u16,
    transition: bool,
}

impl StyleCascadeProvenance {
    /// Return provenance for the catalog's implicit default value.
    #[must_use]
    pub const fn default_value() -> Self {
        Self { layer: StyleCascadeLayer::Defaults, order: 0, transition: false }
    }

    /// Construct provenance for an authored declaration.
    ///
    /// # Errors
    ///
    /// Returns an error when `order` is zero or exceeds the cascade bound.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn new(layer: StyleCascadeLayer, order: usize) -> Result<Self, StyleCascadeError> {
        if order == 0 || order > MAX_STYLE_CASCADE_DECLARATIONS {
            return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
        }
        let order = u16::try_from(order).map_err(|_| {
            StyleCascadeError::limit("style declaration order cannot be represented")
        })?;
        Ok(Self { layer, order, transition: false })
    }

    /// Return whether a native transition currently replaces the authored value.
    #[must_use]
    pub const fn is_transition(self) -> bool {
        self.transition
    }

    pub(super) const fn with_transition(mut self) -> Self {
        self.transition = true;
        self
    }

    /// Return the underlying authored layer, even while a transition is active.
    #[must_use]
    pub const fn layer(self) -> StyleCascadeLayer {
        self.layer
    }

    /// Alias for [`Self::layer`] used by source-oriented callers.
    #[must_use]
    pub const fn source(self) -> StyleCascadeLayer {
        self.layer()
    }

    /// Return the one-based declaration order within the layer.
    #[must_use]
    pub const fn order(self) -> u16 {
        self.order
    }

    /// Return whether this is an implicit catalog default without a transition.
    #[must_use]
    pub const fn is_default(self) -> bool {
        !self.transition && self.order == 0 && matches!(self.layer, StyleCascadeLayer::Defaults)
    }
}

#[derive(Clone)]
pub(super) struct CascadeCandidate<T, M> {
    pub(super) layer: StyleCascadeLayer,
    pub(super) property: StylePropertyId,
    pub(super) value: T,
    pub(super) active: bool,
    pub(super) metadata: M,
    pub(super) authored_order: usize,
    pub(super) priority: StyleCascadePriority,
}

pub(super) struct CascadeWinner<T, M> {
    pub(super) value: T,
    pub(super) provenance: StyleCascadeProvenance,
    pub(super) metadata: M,
    pub(super) priority: StyleCascadePriority,
}

pub(super) fn resolve_candidates<'catalog, T, M, F>(
    catalog: &'catalog StyleCatalog,
    candidates: &[CascadeCandidate<T, M>],
    initial: F,
) -> Result<BTreeMap<StylePropertyId, CascadeWinner<T, M>>, StyleCascadeError>
where
    T: Clone,
    M: Clone + Default,
    F: Fn(&'catalog StyleCatalogEntry) -> T,
{
    let mut values = catalog
        .entries()
        .iter()
        .map(|entry| {
            (
                entry.id(),
                CascadeWinner {
                    value: initial(entry),
                    provenance: StyleCascadeProvenance::default_value(),
                    metadata: M::default(),
                    priority: StyleCascadePriority::default(),
                },
            )
        })
        .collect::<BTreeMap<_, _>>();
    for candidate in candidates {
        if candidate.authored_order == 0
            || candidate.authored_order > MAX_STYLE_CASCADE_DECLARATIONS
        {
            return Err(StyleCascadeError::limit("style declaration order exceeds its bound"));
        }
        if !candidate.active {
            continue;
        }
        let current = values
            .get(&candidate.property)
            .ok_or_else(|| StyleCascadeError::unknown_property(candidate.property))?;
        let wins = current.provenance.is_default()
            || !candidate
                .priority
                .compare(candidate.layer, current.priority, current.provenance.layer())
                .then_with(|| {
                    candidate.authored_order.cmp(&usize::from(current.provenance.order()))
                })
                .is_lt();
        if wins {
            values.insert(
                candidate.property,
                CascadeWinner {
                    value: candidate.value.clone(),
                    provenance: StyleCascadeProvenance::new(
                        candidate.layer,
                        candidate.authored_order,
                    )?,
                    metadata: candidate.metadata.clone(),
                    priority: candidate.priority,
                },
            );
        }
    }
    Ok(values)
}
