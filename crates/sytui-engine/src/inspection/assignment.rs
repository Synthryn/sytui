//! Redacted assignment evidence for one class lowering.
//!
//! Each entry names one retained style key written by the actual lowering,
//! why it was written (`cause`), and which canonical properties contributed
//! to the final value. Evidence is recorded by the lowering itself as it
//! inserts values, never inferred afterwards. A later insertion for the same
//! key replaces the earlier entry, so the last writer always wins and an
//! unknown assignment erases earlier known evidence.

use super::model::storage;
use super::{BTreeMap, StylePropertyId, StyleValueInspection};

/// Maximum number of contributor summaries retained per entry.
pub const MAX_STYLE_ASSIGNMENT_CONTRIBUTORS: usize = 3;
/// Maximum entries: the retained property bound plus fixed synthetic keys.
pub const MAX_STYLE_ASSIGNMENT_ENTRIES: usize = 256 + 8;

/// Why the lowering wrote one retained key.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleAssignmentCause {
    /// The key mirrors a computed property value or a lowered style field.
    Computed,
    /// The key is the composed emphasis list of several text properties.
    Emphasis,
    /// The key is the lowered overflow policy.
    Overflow,
    /// A context-dependent length overwrote the lowered key.
    Context,
    /// The lowering wrote the key without attributable contributors.
    Unknown,
}

impl StyleAssignmentCause {
    /// Return the stable cause spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Computed => "computed",
            Self::Emphasis => "emphasis",
            Self::Overflow => "overflow",
            Self::Context => "context",
            Self::Unknown => "unknown",
        }
    }
}

/// One retained key with its cause, redacted value, and contributors.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleAssignmentEntry {
    pub(crate) target: String,
    pub(crate) cause: StyleAssignmentCause,
    pub(crate) known: bool,
    pub(crate) value: StyleValueInspection,
    pub(crate) contributors: [Option<StylePropertyId>; MAX_STYLE_ASSIGNMENT_CONTRIBUTORS],
    pub(crate) contributor_count: usize,
}

impl StyleAssignmentEntry {
    /// Return the retained style key; it is a closed catalogue spelling, never
    /// authored text.
    #[must_use]
    pub fn target(&self) -> &str {
        &self.target
    }

    /// Return why the key was written.
    #[must_use]
    pub const fn cause(&self) -> StyleAssignmentCause {
        self.cause
    }

    /// Return whether the contributors are observed. `false` is explicit
    /// absence of evidence, not an empty contributor set.
    #[must_use]
    pub const fn is_known(&self) -> bool {
        self.known
    }

    /// Return the redacted scalar summary of the written value.
    #[must_use]
    pub const fn value(&self) -> StyleValueInspection {
        self.value
    }

    /// Return up to three contributors in contribution order.
    pub fn contributors(&self) -> impl Iterator<Item = StylePropertyId> + '_ {
        self.contributors.iter().flatten().copied()
    }

    /// Return the true contributor count, which may exceed the retained three.
    #[must_use]
    pub const fn contributor_count(&self) -> usize {
        self.contributor_count
    }
}

/// Bounded assignment evidence in ascending retained-key order.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleAssignmentInspection {
    pub(crate) entries: Vec<StyleAssignmentEntry>,
    pub(crate) truncated: bool,
}

impl StyleAssignmentInspection {
    /// Return entries in ascending retained-key order.
    #[must_use]
    pub fn entries(&self) -> &[StyleAssignmentEntry] {
        &self.entries
    }

    /// Return whether the entry bound dropped assignments.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Look up one retained key.
    #[must_use]
    pub fn entry(&self, target: &str) -> Option<&StyleAssignmentEntry> {
        self.entries.iter().find(|entry| entry.target == target)
    }

    /// Return the dynamic heap allocation owned by this evidence, using the
    /// same checked rules as `ResolvedStyleInspection::checked_heap_bytes`.
    #[must_use]
    pub fn checked_heap_bytes(&self) -> Option<usize> {
        let mut total = storage::vec_bytes::<StyleAssignmentEntry>(self.entries.capacity())?;
        for entry in &self.entries {
            total = storage::add(total, entry.target.capacity())?;
        }
        Some(total)
    }
}

/// Collects assignments while a lowering inserts retained keys.
#[derive(Debug, Default)]
pub(crate) struct StyleAssignmentRecorder {
    entries: BTreeMap<String, StyleAssignmentEntry>,
    truncated: bool,
}

impl StyleAssignmentRecorder {
    /// Record the actual insertion of `value` under `target`, replacing any
    /// earlier evidence for the same key. An unknown or contributor-less
    /// insertion erases earlier known evidence.
    pub(crate) fn record(
        &mut self,
        target: &str,
        cause: StyleAssignmentCause,
        value: &sytui_protocol::PropertyValue,
        contributors: &[StylePropertyId],
        known: bool,
    ) {
        if !self.entries.contains_key(target) && self.entries.len() >= MAX_STYLE_ASSIGNMENT_ENTRIES
        {
            self.truncated = true;
            return;
        }
        let mut retained = [None; MAX_STYLE_ASSIGNMENT_CONTRIBUTORS];
        let (cause, contributor_count) = if known {
            for (slot, property) in retained.iter_mut().zip(contributors) {
                *slot = Some(*property);
            }
            (cause, contributors.len())
        } else {
            (StyleAssignmentCause::Unknown, 0)
        };
        self.entries.insert(
            target.to_owned(),
            StyleAssignmentEntry {
                target: target.to_owned(),
                cause,
                known,
                value: summarize(value),
                contributors: retained,
                contributor_count,
            },
        );
    }

    /// Forget a key the lowering removed again.
    pub(crate) fn forget(&mut self, target: &str) {
        self.entries.remove(target);
    }

    pub(crate) fn finish(self) -> StyleAssignmentInspection {
        let mut entries = Vec::with_capacity(self.entries.len());
        entries.extend(self.entries.into_values());
        StyleAssignmentInspection { entries, truncated: self.truncated }
    }
}

fn summarize(value: &sytui_protocol::PropertyValue) -> StyleValueInspection {
    use sytui_protocol::PropertyValue;
    match value {
        PropertyValue::Bool(value) => StyleValueInspection::Boolean(*value),
        PropertyValue::Integer(value) => StyleValueInspection::Integer(*value),
        PropertyValue::Text(text) => StyleValueInspection::Text { bytes: text.as_str().len() },
        PropertyValue::Bytes(bytes) => {
            StyleValueInspection::Bytes { bytes: bytes.as_slice().len() }
        }
        PropertyValue::Gradient(gradient) => StyleValueInspection::Gradient {
            stops: gradient.as_ref().map_or(0, |value| value.stops().len()),
        },
        PropertyValue::Shadow(shadow) => StyleValueInspection::Shadow { present: shadow.is_some() },
    }
}
