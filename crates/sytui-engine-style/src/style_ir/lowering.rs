//! Observed insertion into the retained style map.
//!
//! Every insertion carries its attribution, so the optional recorder sees the
//! actual writer of each retained key instead of inferring it afterwards.

use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use crate::StylePropertyId;
use crate::style_assignment::{LoweredField, StyleAssignmentCause, StyleAssignmentRecorder};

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

/// The lowered field and cause a retained key reads back from the final
/// `StyleIR`, instead of mirroring the computed value of its own property.
/// Gradient and shadow payloads are not scalar fields and stay unattributed.
fn lowered_field(name: &str) -> Option<(LoweredField, StyleAssignmentCause)> {
    use LoweredField::{
        Align, Background, BorderBottom, BorderColor, BorderLeft, BorderRight, BorderTop,
        Direction, Foreground, Gap, Height, Justify, Opacity, Overflow, Radius, TextAlign, Width,
    };
    let computed = StyleAssignmentCause::Computed;
    Some(match name {
        "direction" => (Direction, computed),
        "width" => (Width, computed),
        "height" => (Height, computed),
        "gap" => (Gap, computed),
        "justify-content" => (Justify, computed),
        "align-items" => (Align, computed),
        "text-align" => (TextAlign, computed),
        "overflow" => (Overflow, StyleAssignmentCause::Overflow),
        "color" => (Foreground, computed),
        "background-color" => (Background, computed),
        "border-color" => (BorderColor, computed),
        "border-top-width" => (BorderTop, computed),
        "border-right-width" => (BorderRight, computed),
        "border-bottom-width" => (BorderBottom, computed),
        "border-left-width" => (BorderLeft, computed),
        "border-radius" => (Radius, computed),
        "opacity" => (Opacity, computed),
        _ => return None,
    })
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

    /// Attribute a main-loop insertion: a lowered-field read names the last
    /// actual assigner of that field, a gradient or shadow stays unknown, and
    /// everything else mirrors its own computed property.
    pub(super) fn attribute_main(&self, name: &str, property: StylePropertyId) -> Attribution {
        if let Some((field, cause)) = lowered_field(name) {
            return self.attribute_field(field, cause);
        }
        if matches!(name, "background-gradient" | "box-shadow") {
            return Attribution::unknown();
        }
        computed(property)
    }

    /// Attribute a read of one lowered field to its recorded last writer; a
    /// field nothing assigned (default, skipped, or semantic color) stays
    /// explicitly unknown instead of inventing a contributor.
    pub(super) fn attribute_field(
        &self,
        field: LoweredField,
        cause: StyleAssignmentCause,
    ) -> Attribution {
        match self.recorder.as_deref().and_then(|recorder| recorder.field_source(field)) {
            Some(property) => Attribution { cause, contributors: vec![property], known: true },
            None => Attribution::unknown(),
        }
    }

    pub(super) fn insert(&mut self, name: &str, value: PropertyValue, attribution: &Attribution) {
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
