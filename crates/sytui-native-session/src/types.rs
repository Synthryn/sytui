//! Shared native boundary records and frame projections.

mod frame_inspection;
#[cfg(feature = "napi")]
mod frame_napi;
#[cfg(feature = "napi")]
mod geometry_napi;
mod inspection;
mod model;
mod options;
mod receipts;
mod validation;

pub use frame_inspection::{
    NativeFrameCompactObservation, NativeFrameEncoderObservation, NativeFrameInspectionQuery,
    NativeFrameInspectionRead, NativeFrameInspectionWitness, NativeFrameLayoutObservation,
    NativeFrameProducerInspection,
};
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
pub use model::NativeEventObservation;
pub use model::NativeFocusSnapshot;
pub use model::NativeFrameCell;
pub use model::NativeFrameCursor;
pub use model::NativeFrameSnapshot;
pub use model::NativeFrameSpan;
pub use model::NativeGeometryHitRegion;
pub use model::NativeGeometryMask;
pub use model::NativeGeometryPacked;
pub use model::NativeGeometryPlacement;
pub use model::NativeGeometryRect;
pub use model::NativeGeometryScroll;
pub use model::NativeGeometrySize;
pub use model::NativeGeometryTarget;
pub use model::NativeGeometryVisibleChildAnchor;
pub use model::NativeGeometryWitness;
pub use model::NativeHitTestCaptureRequest;
pub use model::NativeHitTestMask;
pub use model::NativeHitTestReleaseRequest;
pub use model::NativeInputCaretCandidate;
pub use model::NativeInputCaretQuery;
pub use model::NativeInputObservation;
pub use model::NativeInputTarget;
pub use model::NativeInteractionGeometry;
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
pub use options::NativeOverlay;
pub use options::NativeScrollCommand;
pub use options::NativeScrollFeel;
pub use options::NativeScrollInput;
pub use options::NativeSessionOptions;
pub use options::NativeTargetBinding;
pub use options::NativeTerminalModes;
pub use options::NativeTextSelection;
pub use options::NativeTextSelectionPoint;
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
