//! Bounded values shared by the private SyTUI native boundary.
//!
//! This crate contains bounded wire values and codecs without runtime,
//! framework, or binding dependencies. Values are validated before allocation
//! or crossing the native boundary.

#![no_std]
#![deny(clippy::cast_possible_truncation)]
#![deny(clippy::cast_possible_wrap)]
#![deny(clippy::cast_sign_loss)]

extern crate alloc;

mod bounds;
mod component_catalogue;
mod custom_paint;
mod error;
mod event;
mod mutation;
mod revision;
mod semantic;
mod style_authoring;
mod style_paint;
mod style_parameter;
mod stylesheet_syntax;
mod value;

pub use bounds::{
    BoundedBytes, BoundedText, ClipRect, ClipRectError, Limits, MAX_BATCH_BYTES,
    MAX_DIAGNOSTIC_BYTES, MAX_EVENT_BYTES, MAX_MEDIA_BATCH_BYTES, MAX_MEDIA_BYTES,
    MAX_NESTING_DEPTH, MAX_PENDING_COMMITS, MAX_RECORDS, MAX_TEXT_BYTES,
};
pub use component_catalogue::{
    COMPONENT_CATALOGUE, COMPONENT_CATALOGUE_CONTRACT_ID, COMPONENT_CATALOGUE_DIGEST_SCOPE,
    COMPONENT_CATALOGUE_HASH, COMPONENT_CATALOGUE_HASH_ALGORITHM, COMPONENT_CATALOGUE_REVISION,
    ComponentCatalogueExample, ComponentCatalogueMetadata, ComponentCatalogueRecipes,
    component_catalogue_entry,
};
pub use custom_paint::{
    CURRENT_CUSTOM_PAINT_REVISION, CustomPaintCapability, CustomPaintCellFallback,
    CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintPoint, CustomPaintSemanticRole,
    CustomPaintSemantics, CustomPaintValue, MAX_CUSTOM_PAINT_DIMENSION, MAX_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};
pub use error::{
    CellSurfaceError, CellSurfaceErrorKind, CodecError, LimitError, LimitKind, ProtocolError,
    ProtocolResult, RevisionError, ValueError, ValueKind,
};
pub use event::{
    CommandOutcome, DiagnosticSeverity, EVENT_HEADER_BYTES, EVENT_MAGIC, EVENT_TAG_COMMAND,
    EVENT_TAG_DIAGNOSTIC, EVENT_TAG_FOCUS, EVENT_TAG_KEY, EVENT_TAG_LIFECYCLE, EVENT_TAG_POINTER,
    EVENT_TAG_RESIZE, EventBatch, EventKind, KeyPhase, LifecycleOutcome, MAX_POINTER_COORDINATE,
    MAX_POINTER_DELTA, MAX_VIEWPORT_DIMENSION, Modifiers, PointerButton, PointerPhase,
    SemanticEvent,
};
pub use mutation::{
    MAX_PROGRAM_OPERATION_ITEMS, MAX_PROGRAM_PACKET_BYTES, MAX_THEME_SCOPE_OPERATION_VARIABLES,
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_ATTACH_PROGRAMS,
    MUTATION_TAG_CALLBACK_TOKEN, MUTATION_TAG_COMMIT, MUTATION_TAG_CREATE_ROOT,
    MUTATION_TAG_CREATE_TEXT, MUTATION_TAG_CREATE_VIEW, MUTATION_TAG_DELETE,
    MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_INSERT_TEXT,
    MUTATION_TAG_REGISTER_PROGRAMS, MUTATION_TAG_REMOVE, MUTATION_TAG_REMOVE_PROPERTY,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_REMOVE_THEME_SCOPE, MUTATION_TAG_RETIRE_PROGRAMS,
    MUTATION_TAG_SET_CUSTOM_PAINT, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_STYLE_AUTHORING, MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
    MUTATION_TAG_SET_STYLE_CLASSES, MUTATION_TAG_SET_STYLE_PARAMETER, MUTATION_TAG_SET_TEXT,
    MUTATION_TAG_SET_THEME_SCOPE, Mutation, MutationBatch, PROGRAM_PACKET_MAGIC, PropertyValue,
    ScannedMutationBatch,
};
pub use revision::{
    CURRENT_PROTOCOL_REVISION, CURRENT_SPEC_REVISION, ProtocolRevision, Revision, SpecRevision,
};
pub use semantic::{
    ACCESSIBILITY_CONTRACT_REVISION, SemanticLive, SemanticRole, SemanticRolePolicy,
    SemanticStateKey, SemanticStateSupport, semantic_property_bool,
    semantic_property_optional_bool, semantic_property_text, semantic_role,
};
pub use style_authoring::{
    OwnedStyleAuthoring, StyleAuthoring, StyleAuthoringEntry, StyleAuthoringError,
    StyleAuthoringErrorKind, StyleAuthoringKind, StyleAuthoringList, StyleAuthoringRecord,
    StyleAuthoringValue, decode_style_authoring,
};
pub use style_paint::{
    MAX_STYLE_PAINT_DIMENSION, MAX_STYLE_PAINT_POSITION, MAX_STYLE_PAINT_STOPS, StyleGradientStop,
    StyleGradientValue, StylePaintColor, StyleShadowValue,
};
pub use style_parameter::{
    MAX_STYLE_PARAMETER_DIMENSION, MAX_STYLE_PARAMETER_FLEX_WEIGHT,
    MAX_STYLE_PARAMETER_PERCENT_BASIS_POINTS, MAX_STYLE_PARAMETER_SLOTS,
    MAX_STYLE_PARAMETER_VALUE_BYTES, STYLE_PARAMETER_LENGTH_TAG_AUTO,
    STYLE_PARAMETER_LENGTH_TAG_FIXED, STYLE_PARAMETER_LENGTH_TAG_FLEX,
    STYLE_PARAMETER_LENGTH_TAG_PERCENT, STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI16,
    STYLE_PARAMETER_SEMANTIC_COLOR_TAG_ANSI256, STYLE_PARAMETER_SEMANTIC_COLOR_TAG_DEFAULT,
    STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN, STYLE_PARAMETER_VALUE_TAG_BOOL,
    STYLE_PARAMETER_VALUE_TAG_BYTES, STYLE_PARAMETER_VALUE_TAG_COLOR,
    STYLE_PARAMETER_VALUE_TAG_ENUM, STYLE_PARAMETER_VALUE_TAG_FIXED_POINT,
    STYLE_PARAMETER_VALUE_TAG_FRACTION, STYLE_PARAMETER_VALUE_TAG_INTEGER,
    STYLE_PARAMETER_VALUE_TAG_LENGTH, STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR,
    STYLE_PARAMETER_VALUE_TAG_TEXT, StyleParameterId, StyleParameterLength,
    StyleParameterSemanticColor, StyleParameterValue, parameter_text,
};
pub use stylesheet_syntax::{
    StylesheetSyntax, StylesheetSyntaxError, StylesheetSyntaxErrorKind, StylesheetSyntaxStats,
    SyntaxAtRule, SyntaxBlock, SyntaxNode, SyntaxNodes, SyntaxSelector, SyntaxSelectors,
    SyntaxSpan, SyntaxToken, SyntaxTokenKind, SyntaxTokens, decode_stylesheet_syntax,
};
pub use value::{
    CallbackToken, EventSequence, HostHandle, NodeGeneration, NodeId, PointerId, SessionId,
    TransactionId,
};

#[cfg(test)]
mod tests {
    use alloc::string::ToString;

    use super::*;

    #[test]
    fn default_limits_are_nonzero_and_consistent() {
        let limits = Limits::default();

        assert!(limits.max_batch_bytes() > limits.max_event_bytes());
        assert!(limits.max_batch_bytes() > limits.max_diagnostic_bytes());
        assert!(limits.max_records() > u32::from(limits.max_pending_commits()));
        assert!(limits.max_nesting_depth() > 0);
        assert!(limits.max_text_bytes() > 0);
        assert!(limits.validate().is_ok());
    }

    #[test]
    fn revision_compatibility_is_minor_forward_only() {
        let supported = Revision::new(0, 2);
        assert!(supported.is_compatible_with(Revision::new(0, 1)));
        assert!(supported.is_compatible_with(supported));
        assert!(!supported.is_compatible_with(Revision::new(0, 3)));
        assert!(!supported.is_compatible_with(Revision::new(1, 0)));
    }

    #[test]
    fn identifiers_reject_zero_and_preserve_values() {
        assert_eq!(SessionId::new(0), Err(ValueError::Zero { kind: ValueKind::SessionId }));

        let id = SessionId::new(42).expect("non-zero identifier");
        assert_eq!(id.get(), 42);
    }

    #[test]
    fn bounded_values_reject_excess_bytes_before_allocation() {
        let error = BoundedBytes::try_from_slice(&[1, 2, 3], 2).expect_err("limit must apply");

        assert_eq!(error, LimitError::Exceeded { kind: LimitKind::Bytes, actual: 3, maximum: 2 });
    }

    #[test]
    fn clip_rect_intersection_and_union_are_checked_and_deterministic() {
        let outer = ClipRect::try_new(0, 0, 10, 8).expect("outer rectangle");
        let inner = ClipRect::try_new(2, 1, 4, 3).expect("inner rectangle");
        assert_eq!(outer.intersect(inner), Some(inner));
        assert_eq!(
            inner.union(ClipRect::try_new(8, 6, 2, 2).expect("sibling")),
            Ok(ClipRect::new(2, 1, 8, 7))
        );
        assert_eq!(ClipRect::new(0, 0, 0, 1).intersect(outer), None);
    }

    #[test]
    fn cell_surface_error_codes_are_stable_and_language_neutral() {
        let categories = [
            (CellSurfaceErrorKind::InvalidShape, "cell_surface.invalid_shape"),
            (CellSurfaceErrorKind::InvalidBounds, "cell_surface.invalid_bounds"),
            (CellSurfaceErrorKind::InvalidContinuation, "cell_surface.invalid_continuation"),
            (CellSurfaceErrorKind::InvalidStyle, "cell_surface.invalid_style"),
            (CellSurfaceErrorKind::InvalidCursor, "cell_surface.invalid_cursor"),
            (CellSurfaceErrorKind::InvalidLimit, "cell_surface.invalid_limit"),
            (CellSurfaceErrorKind::LimitExceeded, "cell_surface.limit_exceeded"),
            (CellSurfaceErrorKind::ArithmeticOverflow, "cell_surface.arithmetic_overflow"),
        ];

        for (kind, code) in categories {
            let error = CellSurfaceError::new(kind);

            assert_eq!(error.kind(), kind);
            assert_eq!(error.code(), code);
            assert_eq!(ProtocolError::from(error).to_string(), code);
        }
    }
}
