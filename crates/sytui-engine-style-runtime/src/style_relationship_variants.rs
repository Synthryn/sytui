//! Bounded ancestor/group and sibling/peer style relationships.
//!
//! The compiler keeps relationship prefixes separate from utility values.
//! [`StyleRelationshipIndex`] owns the retained topology and reverse
//! dependency edges. A state update therefore visits only targets that
//! reference that source; a tree update rewires only the moved subtree and
//! affected sibling lists.

mod conditions;
mod model;

pub use conditions::{
    ConditionAttributeNamespace, ConditionDiagnostic, ConditionDiagnosticCode, ConditionError,
    ConditionInvalidation, ConditionNodeEvidence, ConditionOutcome, ConditionState,
    ConditionTarget, MAX_CONDITION_ATTRIBUTES, MAX_CONDITION_MARKERS, MAX_CONDITION_NAME_BYTES,
    MAX_CONDITION_TREE_DEPTH, MAX_CONDITION_TREE_NODES, MAX_CONDITION_VALUE_BYTES,
    MAX_CONDITION_VISITS, MAX_CONTAINER_UPDATES_PER_FRAME, StyleConditionEngine,
};
pub use model::{
    MAX_STYLE_RELATIONSHIP_DEPTH, MAX_STYLE_RELATIONSHIP_EDGES, MAX_STYLE_RELATIONSHIP_FANOUT,
    MAX_STYLE_RELATIONSHIP_NODES, MAX_STYLE_RELATIONSHIP_PREDICATES,
    MAX_STYLE_RELATIONSHIP_VARIANTS, RelationshipNode, StyleRelationshipDependencies,
    StyleRelationshipDependency, StyleRelationshipError, StyleRelationshipErrorKind,
    StyleRelationshipEvaluation, StyleRelationshipIndex, StyleRelationshipKind,
    StyleRelationshipLimits, StyleRelationshipMutation, StyleRelationshipPredicate,
    StyleRelationshipProgram, StyleRelationshipUpdateInvalidation, StyleRelationshipVariant,
    StyleRelationshipVariantCompiler, StyleRelationshipVariantInvalidation,
    compile_style_relationship_variant_source, compile_style_relationship_variants,
};
