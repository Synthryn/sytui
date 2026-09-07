export { createPhaseProfiler, DIAGNOSTIC_PHASES } from "./diagnostics-profiler.ts";
export type {
  DiagnosticPhase,
  PhaseMeasurement,
  PhaseProfile,
  PhaseProfiler,
  PhaseProfilerOptions,
  ProfilerSpan,
} from "./diagnostics-profiler.ts";
export { runDoctor } from "./diagnostics-doctor.ts";
export type {
  DoctorArea,
  DoctorFinding,
  DoctorReport,
  DoctorSeverity,
} from "./diagnostics-doctor.ts";
export { createTraceViewer } from "./diagnostics-viewer.ts";
export type {
  ReadOnlyTraceViewer,
  TraceViewerRow,
  TraceViewerSnapshot,
} from "./diagnostics-viewer.ts";
export { createTraceInspector } from "./diagnostics-inspector.ts";
export type {
  InspectorOperation,
  ReadOnlyTraceInspector,
  TraceInspectorOptions,
  TraceInspectorRequest,
  TraceInspectorResponse,
  TraceInspectorState,
} from "./diagnostics-inspector.ts";
export { serializeReplayArtifact } from "./diagnostics-artifact.ts";
export { formatReplayDiff } from "./diagnostics-diff.ts";
export {
  assertCaptureEvidence,
  assertCaptureProvenance,
  CAPTURE_EVIDENCE_SCHEMA,
  CAPTURE_PROVENANCE_SCHEMA,
  CaptureEvidenceValidationError,
  CaptureProvenanceValidationError,
  createKittyPayloadMarkers,
  createSyntheticCaptureProvenance,
  hashCaptureBytes,
  validateCaptureEvidence,
  validateCaptureProvenance,
} from "./capture-provenance.ts";
export type {
  CaptureCellGeometry,
  CaptureEnvironment,
  CaptureEvidence,
  CaptureFontGeometry,
  CaptureGraphicsWitness,
  CaptureKittyPayloadMarkers,
  CaptureLiveness,
  CaptureMux,
  CaptureMuxName,
  CapturePixelGeometry,
  CaptureProvenance,
  CaptureRenderRoute,
  CaptureScreenshot,
  CaptureScreenshotKind,
  CaptureSgrDepth,
  SyntheticCaptureProvenance,
  CaptureTerminal,
} from "./capture-provenance.ts";
export {
  createRenderDiagnostic,
  RENDER_DIAGNOSTIC_SCHEMA,
  serializeRenderDiagnostic,
} from "./diagnostics-render.ts";
export type {
  RenderDiagnostic,
  RenderDiagnosticAccessibilitySummary,
  RenderDiagnosticFocusSummary,
  RenderDiagnosticHashes,
  RenderDiagnosticInteractionSummary,
  RenderDiagnosticLayoutSummary,
  RenderDiagnosticMetrics,
  RenderDiagnosticOptions,
  RenderDiagnosticRevisions,
  RenderDiagnosticSemanticSummary,
  RenderDiagnosticStyleSummary,
  RenderDiagnosticViewport,
} from "./diagnostics-render.ts";
export { createDiagnosticsInspector, createVisualInspector } from "./diagnostics-visual.ts";
export {
  captureDiagnosticAnsi,
  captureDiagnosticPng,
  captureDiagnosticText,
} from "./diagnostics-capture.ts";
export { VISUAL_CAPTURE_SCHEMA, VISUAL_INSPECTOR_SCHEMA } from "./diagnostics-visual-types.ts";
export type {
  DiagnosticFrameCaptureOptions,
  DiagnosticNativeAnsiRange,
  DiagnosticNativeAnsiEvidence,
} from "./diagnostics-capture.ts";
export type {
  ReadOnlyVisualInspector,
  VisualInspectorColorDepth,
  VisualInspectorFocus,
  VisualInspectorFocusScope,
  VisualInspectorHit,
  VisualInspectorHitRegion,
  VisualInspectorLayout,
  VisualInspectorLayoutDiagnostic,
  VisualInspectorLayoutPlacement,
  VisualInspectorOptions,
  VisualInspectorPaint,
  VisualInspectorPaintSpan,
  VisualInspectorPaintStyle,
  VisualInspectorQueue,
  VisualInspectorQueueInput,
  VisualInspectorRect,
  VisualInspectorRevisions,
  VisualInspectorScene,
  VisualInspectorSceneNode,
  VisualInspectorSceneRoot,
  VisualInspectorSceneSurface,
  VisualInspectorSnapshot,
  VisualInspectorTarget,
  VisualInspectorViewport,
  VisualInspectorWarning,
  VisualInspectorWarningCode,
  VisualPngCapture,
} from "./diagnostics-visual-types.ts";
