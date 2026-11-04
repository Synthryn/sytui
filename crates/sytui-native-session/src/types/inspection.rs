//! Wire records for opt-in current-node style inspection.
//!
//! Every record is a bounded, redacted copy of engine producer evidence:
//! closed codes and scalar summaries only, never class text, token names,
//! paths, or resource bytes. Decimal strings carry unsigned 64-bit values.

#[cfg(feature = "napi")]
use napi_derive::napi;

use super::NativeInputTarget;

/// Selector and expected publication witness for one inspection read.
#[derive(Clone, Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionQuery {
    pub target: NativeInputTarget,
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

/// The publication an inspection record is bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionWitness {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

/// Redacted scalar summary: a kind code plus a decimal scalar for numbers.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleScalarSummary {
    pub kind: String,
    pub redacted: bool,
    pub scalar: Option<String>,
}

/// Inner producer identity, preserved across inline-only publications.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProducerIdentity {
    pub transaction: String,
    pub engine_revision: String,
    pub program: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProgramSource {
    pub kind: String,
    pub declaration_index: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleWinner {
    pub layer: String,
    pub order: u32,
    pub is_default: bool,
    pub origin: Option<String>,
    pub fallback: bool,
    pub token_source: bool,
    pub declaration_index: Option<u32>,
    pub program_source: Option<NativeStyleProgramSource>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDegradation {
    pub category: String,
    pub rich: String,
    pub cell: String,
    pub capability: String,
    pub reason_code: String,
    pub reason_text: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePropertyInspection {
    pub property: u32,
    pub name: String,
    pub family: String,
    pub value: NativeStyleScalarSummary,
    pub winner: NativeStyleWinner,
    pub degradation: NativeStyleDegradation,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionDiagnostic {
    pub code: String,
    pub property: Option<u32>,
}

/// Current winners of the selected node's class program.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleClassInspection {
    pub revision: String,
    pub catalog_revision: String,
    pub registry_revision: String,
    pub producer: NativeStyleProducerIdentity,
    pub properties: Vec<NativeStylePropertyInspection>,
    pub diagnostics: Vec<NativeStyleInspectionDiagnostic>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleAssignmentEntry {
    pub target: String,
    pub cause: String,
    pub known: bool,
    pub value: NativeStyleScalarSummary,
    pub contributors: Vec<u32>,
    pub contributor_count: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleAssignmentInspection {
    pub entries: Vec<NativeStyleAssignmentEntry>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleMergeEntry {
    pub name: String,
    pub source: String,
    pub value_kind: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleMergeInspection {
    pub entries: Vec<NativeStyleMergeEntry>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantToken {
    pub ordinal: u32,
    pub active: bool,
    pub code: String,
    pub reason_code: Option<String>,
    pub predicate_count: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantInspection {
    pub tokens: Vec<NativeStyleVariantToken>,
    pub truncated: bool,
}

/// One inspection read: a refusal, or the available components.
///
/// `status` is `"available"` or `"refused"`. A refused read carries only a
/// `refusal` code; an available read carries its `witness` and each component
/// or that component's refusal (`"limit-exceeded"` or `"unavailable"`).
#[derive(Clone, Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionRead {
    pub status: String,
    pub refusal: Option<String>,
    pub witness: Option<NativeStyleInspectionWitness>,
    pub target: NativeInputTarget,
    pub classes: Option<NativeStyleClassInspection>,
    pub classes_refusal: Option<String>,
    pub assignments: Option<NativeStyleAssignmentInspection>,
    pub assignments_refusal: Option<String>,
    pub merge: Option<NativeStyleMergeInspection>,
    pub merge_refusal: Option<String>,
    pub variants: Option<NativeStyleVariantInspection>,
    pub variants_refusal: Option<String>,
}
