//! Theme store: identity, change tracking and the tokens one theme holds.

use std::collections::{BTreeMap, BTreeSet};

use super::validation::{theme_content_hash, validate_theme_value};
use super::{
    MAX_STYLE_THEME_CHANGE_HISTORY, MAX_STYLE_THEME_NAMESPACES, MAX_STYLE_THEME_TOKENS,
    StyleDependencySet, StyleThemeError, StyleThemeErrorKind, StyleToken, StyleTokenReference,
    StyleTokenValue,
};

/// Stable identity for one theme lineage and its current token content.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleThemeIdentity {
    lineage: u64,
    content_revision: u64,
}

impl StyleThemeIdentity {
    /// Return the stable lineage identifier.
    #[must_use]
    pub const fn lineage(self) -> u64 {
        self.lineage
    }

    /// Return the stable hash of the current token content.
    #[must_use]
    pub const fn content_revision(self) -> u64 {
        self.content_revision
    }
}

/// A theme mutation's monotonic generation and changed keys.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleThemeChange {
    generation: u64,
    changed_tokens: BTreeSet<StyleTokenReference>,
}

impl StyleThemeChange {
    /// Return the generation after this change.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return changed token keys in deterministic order.
    #[must_use]
    pub fn changed_tokens(&self) -> &BTreeSet<StyleTokenReference> {
        &self.changed_tokens
    }

    /// Return whether this change affects one dependency set.
    #[must_use]
    pub fn affects(&self, dependencies: &StyleDependencySet) -> bool {
        dependencies.intersects(&self.changed_tokens)
    }
}

/// A mutable, bounded theme token store.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleTheme {
    tokens: BTreeMap<StyleTokenReference, StyleTokenValue>,
    generation: u64,
    lineage: u64,
    content_revision: u64,
    changes: Vec<StyleThemeChange>,
}

impl StyleTheme {
    /// Construct an empty theme at generation zero.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Construct the engine default theme: every Tailwind palette color
    /// (`red-500`, `sky-50`, `gray`, ...) as an opaque truecolor literal token.
    ///
    /// Application tokens inserted later override these by name, exactly like
    /// any other token. Names that bind to a terminal slot (`red`, `black`,
    /// `white`, ...) keep their terminal meaning and are not tokens.
    #[must_use]
    pub fn tailwind_palette() -> Self {
        let tokens = crate::style_authoring_data::PALETTE.iter().filter_map(|(name, literal)| {
            let rgb = u32::from_str_radix(literal.strip_prefix("truecolor:")?, 16).ok()?;
            let [_, red, green, blue] = rgb.to_be_bytes();
            StyleToken::named(
                *name,
                StyleTokenValue::Literal(crate::StyleValue::Color(crate::PaintColor::rgb(
                    red, green, blue,
                ))),
            )
            .ok()
        });
        Self::from_tokens(tokens).unwrap_or_default()
    }

    /// Construct a theme from validated token definitions.
    ///
    /// # Errors
    ///
    /// Returns an error on duplicate keys, invalid values, or a hard bound.
    pub fn from_tokens<I>(tokens: I) -> Result<Self, StyleThemeError>
    where
        I: IntoIterator<Item = StyleToken>,
    {
        let mut theme = Self::new();
        for token in tokens {
            if theme.tokens.contains_key(token.reference()) {
                return Err(StyleThemeError::new(
                    StyleThemeErrorKind::DuplicateToken,
                    format!("style theme token {} is duplicated", token.reference()),
                ));
            }
            theme.insert_token(token)?;
        }
        Ok(theme)
    }

    /// Add one token to a cloned theme.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is invalid, a theme bound is exceeded,
    /// or the generation cannot advance.
    pub fn with_token(mut self, token: StyleToken) -> Result<Self, StyleThemeError> {
        self.insert_token(token)?;
        Ok(self)
    }

    /// Insert or replace one token and advance the theme generation only when
    /// its meaning changes.
    ///
    /// Returns `true` when a new generation was committed.
    ///
    /// # Errors
    ///
    /// Returns an error when the token value or theme bounds are invalid, or
    /// the generation cannot advance.
    pub fn insert_token(&mut self, token: StyleToken) -> Result<bool, StyleThemeError> {
        self.validate_capacity(&token.reference)?;
        if let StyleTokenValue::Literal(value) = &token.value {
            validate_theme_value(value)?;
        }
        let changed = self.tokens.get(token.reference()) != Some(token.value());
        if !changed {
            return Ok(false);
        }
        let reference = token.reference.clone();
        let first_token = self.tokens.is_empty() && self.generation == 0 && self.changes.is_empty();
        self.record_change(reference)?;
        self.tokens.insert(token.reference, token.value);
        self.content_revision = theme_content_hash(&self.tokens);
        if first_token {
            self.lineage = self.content_revision;
        }
        Ok(true)
    }

    /// Insert or replace a token without first constructing a definition.
    ///
    /// # Errors
    ///
    /// Returns an error when the value or theme bounds are invalid, or the
    /// generation cannot advance.
    pub fn set_token(
        &mut self,
        reference: StyleTokenReference,
        value: impl Into<StyleTokenValue>,
    ) -> Result<bool, StyleThemeError> {
        self.insert_token(StyleToken { reference, value: value.into() })
    }

    /// Insert or replace a token in the flat theme namespace.
    ///
    /// # Errors
    ///
    /// Returns an error when the name/value or theme bounds are invalid, or
    /// the generation cannot advance.
    pub fn set_named_token(
        &mut self,
        name: impl Into<String>,
        value: impl Into<StyleTokenValue>,
    ) -> Result<bool, StyleThemeError> {
        self.set_token(StyleTokenReference::named(name)?, value)
    }

    /// Remove one token and advance the theme generation when it existed.
    pub fn remove_token(&mut self, reference: &StyleTokenReference) -> Option<StyleTokenValue> {
        let removed = self.tokens.remove(reference);
        if removed.is_some() {
            // A live theme can only exhaust u64 generations after an
            // impossible number of committed mutations. Keeping removal
            // infallible makes cleanup ergonomic; insertion remains the
            // checked boundary for ordinary callers.
            self.generation = self.generation.saturating_add(1);
            self.content_revision = theme_content_hash(&self.tokens);
            self.record_change_unchecked(reference.clone());
        }
        removed
    }

    /// Return the current theme generation.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return the stable lineage/content identity of this theme.
    #[must_use]
    pub const fn identity(&self) -> StyleThemeIdentity {
        StyleThemeIdentity { lineage: self.lineage, content_revision: self.content_revision }
    }

    /// Return the stable lineage identifier of this theme.
    #[must_use]
    pub const fn lineage(&self) -> u64 {
        self.lineage
    }

    /// Return the stable hash of this theme's current token content.
    #[must_use]
    pub const fn content_revision(&self) -> u64 {
        self.content_revision
    }

    /// Return tokens in stable key order.
    #[must_use]
    pub fn tokens(&self) -> &BTreeMap<StyleTokenReference, StyleTokenValue> {
        &self.tokens
    }

    /// Look up one namespaced token.
    #[must_use]
    pub fn token(&self, reference: &StyleTokenReference) -> Option<&StyleTokenValue> {
        self.tokens.get(reference)
    }

    /// Look up a token in the flat theme namespace.
    #[must_use]
    pub fn named_token(&self, name: &str) -> Option<&StyleTokenValue> {
        let reference = StyleTokenReference::named(name).ok()?;
        self.token(&reference)
    }

    /// Overlay this theme with another token layer.
    ///
    /// Overlaying tokens is separate from property inheritance: a layer
    /// replaces equal keys, while a computed property inherits according to
    /// its registry entry.
    ///
    /// # Errors
    ///
    /// Returns an error when the overlay would contain an invalid value or
    /// exceed a theme bound.
    pub fn overlay(&self, layer: &StyleTheme) -> Result<Self, StyleThemeError> {
        let mut merged = self.clone();
        for (reference, value) in &layer.tokens {
            merged.set_token(reference.clone(), value.clone())?;
        }
        Ok(merged)
    }

    /// Return the changes after `generation`, or `None` when retained history
    /// is not sufficient to identify every changed key.
    #[must_use]
    pub fn changes_since(&self, generation: u64) -> Option<BTreeSet<StyleTokenReference>> {
        if generation == self.generation {
            return Some(BTreeSet::new());
        }
        if generation > self.generation {
            return None;
        }
        let mut changed = BTreeSet::new();
        let expected_first = generation.saturating_add(1);
        let first = self.changes.first()?.generation;
        if first > expected_first {
            return None;
        }
        for change in self.changes.iter().filter(|change| change.generation > generation) {
            changed.extend(change.changed_tokens.iter().cloned());
        }
        Some(changed)
    }

    /// Return whether a computed result with these dependencies is stale.
    #[must_use]
    pub fn invalidates(&self, dependencies: &StyleDependencySet, generation: u64) -> bool {
        if generation == self.generation || dependencies.is_empty() {
            return false;
        }
        match self.changes_since(generation) {
            Some(changed) => dependencies.intersects(&changed),
            None => true,
        }
    }

    /// Return whether a computed result is stale, using its lineage and
    /// content identity before consulting precise same-lineage change history.
    #[must_use]
    pub fn invalidates_with_identity(
        &self,
        dependencies: &StyleDependencySet,
        generation: u64,
        identity: StyleThemeIdentity,
    ) -> bool {
        if dependencies.is_empty() {
            return false;
        }
        if identity.lineage() != self.lineage {
            return true;
        }
        if identity.content_revision() == self.content_revision {
            return false;
        }
        if generation == self.generation {
            return true;
        }
        match self.changes_since_generation(generation) {
            Some(changed) => dependencies.intersects(&changed),
            None => true,
        }
    }

    fn validate_capacity(&self, reference: &StyleTokenReference) -> Result<(), StyleThemeError> {
        if self.tokens.len() >= MAX_STYLE_THEME_TOKENS && !self.tokens.contains_key(reference) {
            return Err(StyleThemeError::new(
                StyleThemeErrorKind::LimitExceeded,
                "style theme token limit exceeded",
            ));
        }
        if !self.tokens.keys().any(|key| key.namespace() == reference.namespace()) {
            let mut namespaces = BTreeSet::new();
            for key in self.tokens.keys() {
                namespaces.insert(key.namespace());
            }
            if namespaces.len() >= MAX_STYLE_THEME_NAMESPACES {
                return Err(StyleThemeError::new(
                    StyleThemeErrorKind::LimitExceeded,
                    "style theme namespace limit exceeded",
                ));
            }
        }
        Ok(())
    }

    fn record_change(&mut self, reference: StyleTokenReference) -> Result<(), StyleThemeError> {
        self.generation = self.generation.checked_add(1).ok_or_else(|| {
            StyleThemeError::new(
                StyleThemeErrorKind::GenerationExhausted,
                "style theme generation is exhausted",
            )
        })?;
        self.record_change_unchecked(reference);
        Ok(())
    }

    fn changes_since_generation(&self, generation: u64) -> Option<BTreeSet<StyleTokenReference>> {
        self.changes_since(generation)
    }

    fn record_change_unchecked(&mut self, reference: StyleTokenReference) {
        let mut changed_tokens = BTreeSet::new();
        changed_tokens.insert(reference);
        self.changes.push(StyleThemeChange { generation: self.generation, changed_tokens });
        if self.changes.len() > MAX_STYLE_THEME_CHANGE_HISTORY {
            self.changes.remove(0);
        }
    }
}

impl StyleTheme {
    /// Return the bytes of rich style storage the theme retains, or `None` on overflow.
    #[must_use]
    pub fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        use crate::style_value_residency::{btree_entry_bytes, is_rich, value_bytes};
        let mut bytes = 0_usize;
        for (key, value) in &self.tokens {
            if let StyleTokenValue::Literal(value) = value
                && is_rich(value)
            {
                bytes = bytes
                    .checked_add(btree_entry_bytes::<StyleTokenReference, StyleTokenValue>()?)?
                    .checked_add(key.rich_storage_bytes(measure)?)?
                    .checked_add(value_bytes(value, measure)?)?;
            }
        }
        let rich_key = |key: &StyleTokenReference| {
            self.tokens.get(key).and_then(StyleTokenValue::literal_value).is_some_and(is_rich)
        };
        let mut rich_changes = false;
        for change in &self.changes {
            for key in change.changed_tokens.iter().filter(|key| rich_key(key)) {
                rich_changes = true;
                bytes = bytes
                    .checked_add(btree_entry_bytes::<StyleTokenReference, ()>()?)?
                    .checked_add(key.rich_storage_bytes(measure)?)?;
            }
        }
        if rich_changes {
            bytes = bytes.checked_add(crate::vector_bytes(&self.changes, measure)?)?;
        }
        Some(bytes)
    }
}
