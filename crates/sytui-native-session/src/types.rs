//! Shared native boundary records and frame projections.

mod bindings;
mod computed;
mod frame_inspection;
#[cfg(feature = "napi")]
mod frame_napi;
mod geometry_model;
#[cfg(feature = "napi")]
mod geometry_napi;
mod inspection;
mod kept_geometry;
mod model;
mod options;
mod receipts;
mod validation;
#[cfg(test)]
pub(crate) use kept_geometry::Host;
pub(crate) use kept_geometry::{KeptGeometry, Names};

pub(crate) use bindings::TargetBindings;
pub use computed::{NativeComputedStyleProperty, NativeComputedStyleValue};
pub use frame_inspection::{
    NativeFrameCompactObservation, NativeFrameEncoderObservation, NativeFrameInspectionQuery,
    NativeFrameInspectionRead, NativeFrameInspectionWitness, NativeFrameLayoutObservation,
    NativeFrameProducerInspection,
};
pub use geometry_model::NativeGeometryAxes;
pub use geometry_model::NativeGeometryHitRegion;
pub use geometry_model::NativeGeometryMask;
pub use geometry_model::NativeGeometryPacked;
pub use geometry_model::NativeGeometryPixelBox;
pub use geometry_model::NativeGeometryPlacement;
pub use geometry_model::NativeGeometryRect;
pub use geometry_model::NativeGeometryScroll;
pub use geometry_model::NativeGeometrySides;
pub use geometry_model::NativeGeometrySize;
pub use geometry_model::NativeGeometryTarget;
pub use geometry_model::NativeGeometryVisibleChildAnchor;
pub use geometry_model::NativeGeometryWitness;
pub use geometry_model::NativeHitTestCaptureRequest;
pub use geometry_model::NativeHitTestMask;
pub use geometry_model::NativeHitTestReleaseRequest;
pub use geometry_model::NativeId;
pub use geometry_model::NativeInteractionGeometry;
pub use geometry_model::NativePointerEvents;
pub use inspection::{
    NativeStyleAssignmentEntry, NativeStyleAssignmentInspection, NativeStyleClassInspection,
    NativeStyleDegradation, NativeStyleInspectionDiagnostic, NativeStyleInspectionQuery,
    NativeStyleInspectionRead, NativeStyleInspectionWitness, NativeStyleMergeEntry,
    NativeStyleMergeInspection, NativeStyleProducerIdentity, NativeStyleProgramSource,
    NativeStylePropertyInspection, NativeStyleScalarSummary, NativeStyleVariantInspection,
    NativeStyleVariantToken, NativeStyleWinner,
};
pub use model::NativeAnsiSpan;
pub use model::NativeAuthoritySnapshot;
pub use model::NativeCapabilityEvidence;
pub use model::NativeCapabilitySnapshot;
pub use model::NativeCoveredSpan;
pub use model::NativeEventObservation;
pub use model::NativeFocusSnapshot;
pub use model::NativeFrameCell;
pub use model::NativeFrameCursor;
pub use model::NativeFrameSnapshot;
pub use model::NativeFrameSpan;
pub use model::NativeInputCaretCandidate;
pub use model::NativeInputCaretQuery;
pub use model::NativeInputObservation;
pub use model::NativeInputTarget;
pub use model::NativeSceneNodeSnapshot;
pub use model::NativeSceneSnapshot;
pub use model::NativeSemanticLiveUpdate;
pub use model::NativeSemanticNodeSnapshot;
pub use model::NativeSemanticSnapshot;
pub use model::NativeSemanticStateSnapshot;
pub use model::NativeSemanticTextProjection;
pub use model::NativeSemanticTextRange;
pub use model::NativeStyleContainer;
pub use model::NativeStyleDataState;
pub use model::NativeStyleDiagnostic;
pub use model::NativeStyleSnapshot;
pub use model::NativeStyleStateEvidence;
pub use model::NativeTerminalObservation;
pub(crate) use model::TargetBinding;
pub use options::NativeCommitContext;
pub use options::NativeCommitContextDelta;
pub use options::NativeOutputProfile;
pub use options::NativeScrollCommand;
pub use options::NativeScrollFeel;
pub use options::NativeScrollInput;
pub use options::NativeSessionOptions;
pub use options::NativeTargetBinding;
pub use options::NativeTerminalModes;
pub use options::NativeTextSelection;
pub use options::NativeTextSelectionPoint;
pub use options::{NativeOverlay, NativeOverlayPlacement};
pub use receipts::CommitAck;
pub use receipts::NativeAppliedCommit;
pub use receipts::NativeEvent;
pub use receipts::NativeFrameWarning;
pub use receipts::NativeHitTestReceipt;
pub use receipts::NativeInputAdmission;
pub use receipts::NativeInputDeadline;
pub use receipts::NativeInputDrain;
pub use receipts::NativeInputEvent;
pub use receipts::NativeInputFeedAck;
pub use receipts::NativeOutputChunk;
pub use receipts::NativeResizeAck;
