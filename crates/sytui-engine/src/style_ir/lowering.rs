//! Observed insertion into the retained style map.
//!
//! Every insertion carries its attribution, so the optional recorder sees the
//! actual writer of each retained key instead of inferring it afterwards.

use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use crate::StylePropertyId;
use crate::inspection::{StyleAssignmentCause, StyleAssignmentRecorder};

/// Who wrote one retained key.
pub(super) struct Attribution {
    cause: StyleAssignmentCause,
    contributors: Vec<StylePropertyId>,
    known: bool,
}

impl Attribution {
    /// The lowering wrote the key but its contributors are not observed.
    pub(super) const fn unknown() -> Self {
        Self { cause: StyleAssignmentCause::Unknown, contributors: Vec::new(), known: false }
    }
}

/// The key mirrors the computed value of exactly this property.
pub(super) fn computed(property: StylePropertyId) -> Attribution {
    Attribution { cause: StyleAssignmentCause::Computed, contributors: vec![property], known: true }
}

/// The key is composed from several computed properties in this order.
pub(super) fn composed(contributors: Vec<StylePropertyId>) -> Attribution {
    Attribution { cause: StyleAssignmentCause::Computed, contributors, known: true }
}

/// The emphasis list, with contributors in emitted order (possibly none).
pub(super) fn emphasis(contributors: Vec<StylePropertyId>) -> Attribution {
    Attribution { cause: StyleAssignmentCause::Emphasis, contributors, known: true }
}

/// Retained keys that the lowering reads back from a final `StyleIR` field
/// instead of from the computed value of the property being lowered.
fn reads_lowered_field(name: &str) -> bool {
    matches!(
        name,
        "direction"
            | "width"
            | "height"
            | "gap"
            | "justify-content"
            | "align-items"
            | "text-align"
            | "overflow"
            | "color"
            | "background-color"
            | "border-color"
            | "border-top-width"
            | "border-right-width"
            | "border-bottom-width"
            | "border-left-width"
            | "border-radius"
            | "opacity"
            | "background-gradient"
            | "box-shadow"
    )
}

/// Attribute the main-loop insertion for one lowered property.
pub(super) fn attribute_main(name: &str, property: StylePropertyId) -> Attribution {
    if reads_lowered_field(name) {
        let mut attribution = Attribution::unknown();
        if name == "overflow" {
            attribution.cause = StyleAssignmentCause::Overflow;
        }
        attribution
    } else {
        computed(property)
    }
}

/// The retained map under construction plus its optional observer.
pub(super) struct Lowering<'recorder> {
    styles: BTreeMap<String, PropertyValue>,
    recorder: Option<&'recorder mut StyleAssignmentRecorder>,
}

impl<'recorder> Lowering<'recorder> {
    pub(super) const fn new(recorder: Option<&'recorder mut StyleAssignmentRecorder>) -> Self {
        Self { styles: BTreeMap::new(), recorder }
    }

    pub(super) fn insert(&mut self, name: &str, value: PropertyValue, attribution: Attribution) {
        if let Some(recorder) = self.recorder.as_deref_mut() {
            recorder.record(
                name,
                attribution.cause,
                &value,
                &attribution.contributors,
                attribution.known,
            );
        }
        self.styles.insert(name.to_owned(), value);
    }

    pub(super) fn remove(&mut self, name: &str) {
        if let Some(recorder) = self.recorder.as_deref_mut() {
            recorder.forget(name);
        }
        self.styles.remove(name);
    }

    pub(super) fn contains_key(&self, name: &str) -> bool {
        self.styles.contains_key(name)
    }

    pub(super) fn into_styles(self) -> BTreeMap<String, PropertyValue> {
        self.styles
    }
}
