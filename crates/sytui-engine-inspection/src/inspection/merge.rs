//! Redacted retained-style merge evidence for one node.
//!
//! The retained style map is the class lowering overlaid by inline styles
//! (inline wins). This records, per retained key, which side the effective
//! value came from, plus a value-kind code; values themselves are omitted.

use super::{BTreeMap, MAX_STYLE_INSPECTION_PROPERTIES};
use crate::storage;

/// Longest retained key retained in merge evidence.
pub const MAX_STYLE_MERGE_NAME_BYTES: usize = 128;

/// Which retained map supplied the effective value of one key.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMergeSource {
    /// Only the class lowering defined the key.
    Class,
    /// Only the inline styles defined the key.
    Inline,
    /// Both defined the key and the inline value won.
    InlineOverClass,
}

impl StyleMergeSource {
    /// Return the stable source spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Class => "class",
            Self::Inline => "inline",
            Self::InlineOverClass => "inline-over-class",
        }
    }
}

/// One merged retained key.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleMergeEntry {
    pub(crate) name: String,
    pub(crate) source: StyleMergeSource,
    pub(crate) value_kind: &'static str,
}

impl StyleMergeEntry {
    /// Return the retained style key.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return which map supplied the effective value.
    #[must_use]
    pub const fn source(&self) -> StyleMergeSource {
        self.source
    }

    /// Return the effective value's kind code.
    #[must_use]
    pub const fn value_kind(&self) -> &'static str {
        self.value_kind
    }
}

/// Bounded merge evidence in ascending key order.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleMergeInspection {
    pub(crate) entries: Vec<StyleMergeEntry>,
    pub(crate) truncated: bool,
}

impl StyleMergeInspection {
    /// Merge the class and inline style maps and record which source wins each key.
    #[must_use]
    pub fn from_maps(
        class: &BTreeMap<String, sytui_protocol::PropertyValue>,
        inline: &BTreeMap<String, sytui_protocol::PropertyValue>,
    ) -> Self {
        let mut keys = class.keys().chain(inline.keys()).collect::<Vec<_>>();
        keys.sort_unstable();
        keys.dedup();
        let mut truncated = false;
        let mut entries = Vec::with_capacity(keys.len().min(MAX_STYLE_INSPECTION_PROPERTIES));
        for name in keys {
            if entries.len() >= MAX_STYLE_INSPECTION_PROPERTIES
                || name.len() > MAX_STYLE_MERGE_NAME_BYTES
            {
                truncated = true;
                continue;
            }
            let (source, effective) = match (class.get(name), inline.get(name)) {
                (Some(_), Some(value)) => (StyleMergeSource::InlineOverClass, value),
                (None, Some(value)) => (StyleMergeSource::Inline, value),
                (Some(value), None) => (StyleMergeSource::Class, value),
                (None, None) => continue,
            };
            entries.push(StyleMergeEntry {
                name: name.clone(),
                source,
                value_kind: value_kind(effective),
            });
        }
        Self { entries, truncated }
    }

    /// Return entries in ascending key order.
    #[must_use]
    pub fn entries(&self) -> &[StyleMergeEntry] {
        &self.entries
    }

    /// Return whether a bound dropped keys.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Return the dynamic heap this evidence owns, with the checked rules of
    /// `ResolvedStyleInspection::checked_heap_bytes`.
    #[must_use]
    pub fn checked_heap_bytes(&self) -> Option<usize> {
        let mut total = storage::vec_bytes::<StyleMergeEntry>(self.entries.capacity())?;
        for entry in &self.entries {
            total = storage::add(total, entry.name.capacity())?;
        }
        Some(total)
    }
}

const fn value_kind(value: &sytui_protocol::PropertyValue) -> &'static str {
    use sytui_protocol::PropertyValue;
    match value {
        PropertyValue::Bool(_) => "boolean",
        PropertyValue::Integer(_) => "integer",
        PropertyValue::Text(_) => "text",
        PropertyValue::Bytes(_) => "bytes",
        PropertyValue::Gradient(_) => "gradient",
        PropertyValue::Shadow(_) => "shadow",
    }
}
