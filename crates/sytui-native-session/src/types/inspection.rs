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
    /// Node to inspect.
    pub target: NativeInputTarget,
    /// Commit transaction identifier the read expects, as decimal text.
    pub transaction: String,
    /// Session generation the read expects, as decimal text.
    pub session_generation: String,
    /// Scene revision the read expects, as decimal text.
    pub scene_revision: String,
    /// Root epoch the read expects, as decimal text.
    pub root_epoch: String,
}

/// The publication an inspection record is bound to.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionWitness {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
}

/// Redacted scalar summary: a kind code plus a decimal scalar for numbers.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleScalarSummary {
    /// Value kind code.
    pub kind: String,
    /// Whether the value itself is withheld.
    pub redacted: bool,
    /// Decimal scalar, for numeric kinds.
    pub scalar: Option<String>,
}

/// Inner producer identity, preserved across inline-only publications.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProducerIdentity {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Engine revision, as decimal text.
    pub engine_revision: String,
    /// Program identifier, as decimal text.
    pub program: String,
}

/// Where in a class program a winning declaration came from.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleProgramSource {
    /// Source kind code.
    pub kind: String,
    /// Index of the declaration within the program.
    pub declaration_index: u32,
}

/// The declaration that won the cascade for one property.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleWinner {
    /// Cascade layer of the winner.
    pub layer: String,
    /// Order of the winner within its layer.
    pub order: u32,
    /// Whether the value is the property default.
    pub is_default: bool,
    /// Origin code of the winner, when known.
    pub origin: Option<String>,
    /// Whether the value came from a fallback.
    pub fallback: bool,
    /// Whether the value came from a theme token.
    pub token_source: bool,
    /// Index of the winning declaration, when it has one.
    pub declaration_index: Option<u32>,
    /// Program source of the winner, when it has one.
    pub program_source: Option<NativeStyleProgramSource>,
}

/// How a property was reduced for the cell or rich renderer.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDegradation {
    /// Degradation category code.
    pub category: String,
    /// Rich-renderer outcome code.
    pub rich: String,
    /// Cell-renderer outcome code.
    pub cell: String,
    /// Capability the outcome depends on.
    pub capability: String,
    /// Stable reason code.
    pub reason_code: String,
    /// Human-readable reason.
    pub reason_text: String,
}

/// Inspection of one property of the selected node.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStylePropertyInspection {
    /// Property identifier.
    pub property: u32,
    /// Property name.
    pub name: String,
    /// Property family.
    pub family: String,
    /// Redacted value summary.
    pub value: NativeStyleScalarSummary,
    /// Declaration that won the cascade.
    pub winner: NativeStyleWinner,
    /// How the property was reduced for rendering.
    pub degradation: NativeStyleDegradation,
}

/// A diagnostic raised while inspecting a class program.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleInspectionDiagnostic {
    /// Stable diagnostic code.
    pub code: String,
    /// Property the diagnostic concerns, when one applies.
    pub property: Option<u32>,
}

/// Current winners of the selected node's class program.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleClassInspection {
    /// Revision of the class inspection, as decimal text.
    pub revision: String,
    /// Catalog revision, as decimal text.
    pub catalog_revision: String,
    /// Registry revision, as decimal text.
    pub registry_revision: String,
    /// Producer that built the program.
    pub producer: NativeStyleProducerIdentity,
    /// Inspected properties.
    pub properties: Vec<NativeStylePropertyInspection>,
    /// Diagnostics raised during inspection.
    pub diagnostics: Vec<NativeStyleInspectionDiagnostic>,
    /// Whether the list was cut at its bound.
    pub truncated: bool,
}

/// One recorded assignment to a style target.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleAssignmentEntry {
    /// Target the assignment wrote.
    pub target: String,
    /// Cause code of the assignment.
    pub cause: String,
    /// Whether the cause is a known one.
    pub known: bool,
    /// Redacted value summary.
    pub value: NativeStyleScalarSummary,
    /// Declaration indexes that contributed to the value.
    pub contributors: Vec<u32>,
    /// Total number of contributors, including those not listed.
    pub contributor_count: u32,
}

/// Recorded assignments of the selected node.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleAssignmentInspection {
    /// Recorded assignments.
    pub entries: Vec<NativeStyleAssignmentEntry>,
    /// Whether the list was cut at its bound.
    pub truncated: bool,
}

/// One entry of the style merge of the selected node.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleMergeEntry {
    /// Name of the merged item.
    pub name: String,
    /// Source code of the item.
    pub source: String,
    /// Value kind code.
    pub value_kind: String,
}

/// Style merge of the selected node.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleMergeInspection {
    /// Merge entries.
    pub entries: Vec<NativeStyleMergeEntry>,
    /// Whether the list was cut at its bound.
    pub truncated: bool,
}

/// One variant token of a class and whether it is active.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantToken {
    /// Position of the token in the class.
    pub ordinal: u32,
    /// Whether the variant is active.
    pub active: bool,
    /// Token code.
    pub code: String,
    /// Reason code, when the variant is inactive.
    pub reason_code: Option<String>,
    /// Number of predicates the variant tests.
    pub predicate_count: u32,
}

/// Variant tokens of the selected node.
#[derive(Clone, Debug, Eq, PartialEq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleVariantInspection {
    /// Variant tokens.
    pub tokens: Vec<NativeStyleVariantToken>,
    /// Whether the list was cut at its bound.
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
    /// `available` or `refused`.
    pub status: String,
    /// Refusal code, for a refused read.
    pub refusal: Option<String>,
    /// Publication the read is bound to, for an available read.
    pub witness: Option<NativeStyleInspectionWitness>,
    /// Node that was inspected.
    pub target: NativeInputTarget,
    /// Class inspection, when available.
    pub classes: Option<NativeStyleClassInspection>,
    /// Why the class inspection is absent, when it is.
    pub classes_refusal: Option<String>,
    /// Assignment inspection, when available.
    pub assignments: Option<NativeStyleAssignmentInspection>,
    /// Why the assignment inspection is absent, when it is.
    pub assignments_refusal: Option<String>,
    /// Merge inspection, when available.
    pub merge: Option<NativeStyleMergeInspection>,
    /// Why the merge inspection is absent, when it is.
    pub merge_refusal: Option<String>,
    /// Variant inspection, when available.
    pub variants: Option<NativeStyleVariantInspection>,
    /// Why the variant inspection is absent, when it is.
    pub variants_refusal: Option<String>,
}
