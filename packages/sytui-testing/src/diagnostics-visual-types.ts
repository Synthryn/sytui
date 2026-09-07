import type { ScenarioRunnerResult } from "./types.ts";
import type { SyntheticCaptureProvenance } from "./capture-provenance.ts";

export const VISUAL_INSPECTOR_SCHEMA = "sytui.visual-inspector:0.1" as const;
export const VISUAL_CAPTURE_SCHEMA = "sytui.visual-capture:0.1" as const;

export type VisualInspectorColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";

export interface VisualInspectorOptions {
  /** Maximum number of records retained in each diagnostic collection. */
  readonly maxEntries?: number;
  /** Keep sensitive semantic owners out of text and pixel captures. */
  readonly redactSensitive?: boolean;
  /** Retained for shared capture options; native output is already negotiated. */
  readonly noColor?: boolean;
  /** Optional native queue snapshot; diagnostics never read or control the queue. */
  readonly queue?: VisualInspectorQueueInput | null;
  /** Pixel width used for one terminal cell in PNG captures. */
  readonly cellWidth?: number;
  /** Pixel height used for one terminal cell in PNG captures. */
  readonly cellHeight?: number;
  /** Retained for shared capture options; native output is already negotiated. */
  readonly colorDepth?: VisualInspectorColorDepth;
}

export interface VisualInspectorQueueInput {
  readonly pendingEvents?: number;
  readonly pendingInputEvents?: number;
  readonly pendingOutputBytes?: number;
  readonly wakeCount?: number;
  readonly droppedEvents?: number;
  readonly capacity?: number;
}

export interface VisualInspectorViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface VisualInspectorRevisions {
  readonly scene: string;
  readonly frame: string;
  readonly semantic: string;
  readonly accessibility: string;
  readonly sessionGeneration: string;
}

export interface VisualInspectorRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface VisualInspectorSceneNode {
  readonly id: string;
  readonly kind: string;
  readonly parentId: string | null;
  readonly childCount: number;
  readonly bindingCount: number;
  readonly hasSemantics: boolean;
  readonly role: string | null;
  readonly name: string | null;
  readonly sensitive: boolean;
  readonly textLength: number;
}

export interface VisualInspectorSceneSurface {
  readonly id: string;
  readonly kind: string;
  readonly columns: number;
  readonly rows: number;
  readonly ownership: string;
}

export interface VisualInspectorSceneRoot {
  readonly surfaceId: string;
  readonly nodeId: string;
}

export interface VisualInspectorScene {
  readonly revision: string;
  readonly sessionGeneration: string;
  readonly baseRevision: string | null;
  readonly nodeCount: number;
  readonly rootCount: number;
  readonly surfaceCount: number;
  readonly nodes: readonly VisualInspectorSceneNode[];
  readonly roots: readonly VisualInspectorSceneRoot[];
  readonly surfaces: readonly VisualInspectorSceneSurface[];
}

export interface VisualInspectorLayoutPlacement {
  readonly id: string;
  readonly ownerId: string | null;
  readonly rect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly contentRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> | null;
  readonly visible: boolean;
  readonly isOverlay: boolean;
  readonly zIndex: number;
  readonly sourceOrder: number;
}

export interface VisualInspectorLayoutDiagnostic {
  readonly code: string;
  readonly nodeId: string;
  readonly axis: string | null;
}

export interface VisualInspectorLayout {
  readonly viewport: VisualInspectorViewport;
  readonly placements: readonly VisualInspectorLayoutPlacement[];
  readonly activeConditions: readonly string[];
  readonly diagnostics: readonly VisualInspectorLayoutDiagnostic[];
  readonly placementCount: number;
  readonly clippedCount: number;
  readonly visibleCount: number;
  readonly overlayCount: number;
}

export interface VisualInspectorPaintStyle {
  readonly id: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly string[];
}

export interface VisualInspectorPaintSpan {
  readonly id: string;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly styleId: string;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
  readonly textLength: number;
}

export interface VisualInspectorPaint {
  readonly styles: readonly VisualInspectorPaintStyle[];
  readonly spans: readonly VisualInspectorPaintSpan[];
  readonly styleCount: number;
  readonly spanCount: number;
  readonly linkCount: number;
  readonly theme: Readonly<{
    readonly id: string;
    readonly mode: string;
    readonly colorDepth: string;
    readonly noColor: boolean;
    readonly ascii: boolean;
  }>;
}

export interface VisualInspectorFocusScope {
  readonly id: string;
  readonly nodeIds: readonly string[];
  readonly modal: boolean;
  readonly inert: boolean;
  readonly parentId: string | null;
  readonly invokerId: string | null;
}

export interface VisualInspectorFocus {
  readonly focusedNodeId: string | null;
  readonly selectedNodeIds: readonly string[];
  readonly focusOrder: readonly string[];
  readonly scopes: readonly VisualInspectorFocusScope[];
}

export interface VisualInspectorHitRegion {
  readonly targetId: string;
  readonly ownerId: string;
  readonly rect: VisualInspectorRect;
  readonly clipRect: VisualInspectorRect | null;
  readonly ownerSpan: VisualInspectorRect | null;
  readonly layer: string;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: string;
  readonly disabled: boolean;
}

export interface VisualInspectorTarget {
  readonly nodeId: string;
  readonly parentId: string | null;
  readonly layer: string;
  readonly visible: boolean;
  readonly pointerEvents: string;
  readonly focusable: boolean;
  readonly disabled: boolean;
}

export interface VisualInspectorHit {
  readonly regions: readonly VisualInspectorHitRegion[];
  readonly targets: readonly VisualInspectorTarget[];
  readonly regionCount: number;
  readonly visibleRegionCount: number;
  readonly pointerEnabledRegionCount: number;
}

export interface VisualInspectorQueue {
  readonly available: boolean;
  readonly pendingEvents: number;
  readonly pendingInputEvents: number;
  readonly pendingOutputBytes: number;
  readonly wakeCount: number;
  readonly droppedEvents: number;
  readonly capacity: number | null;
}

export type VisualInspectorWarningCode =
  | "queue-unavailable"
  | "queue-backlog"
  | "queue-dropped"
  | "layout-diagnostic"
  | "layout-clipped"
  | "focus-missing"
  | "hit-region-hidden"
  | "capture-bounded";

export interface VisualInspectorWarning {
  readonly code: VisualInspectorWarningCode;
  readonly message: string;
  readonly remedy: string;
}

export interface VisualInspectorSnapshot {
  readonly schema: typeof VISUAL_INSPECTOR_SCHEMA;
  readonly redacted: true;
  readonly authority: "diagnostic-only";
  readonly viewport: VisualInspectorViewport;
  readonly revisions: VisualInspectorRevisions;
  readonly scene: VisualInspectorScene;
  readonly layout: VisualInspectorLayout;
  readonly paint: VisualInspectorPaint;
  readonly focus: VisualInspectorFocus;
  readonly hit: VisualInspectorHit;
  readonly queue: VisualInspectorQueue;
  readonly warnings: readonly VisualInspectorWarning[];
  readonly artifactHash: string;
}

export interface VisualPngCapture {
  readonly schema: typeof VISUAL_CAPTURE_SCHEMA;
  readonly kind: "png";
  readonly mimeType: "image/png";
  readonly base64: string;
  readonly width: number;
  readonly height: number;
  readonly truncated: boolean;
  readonly redacted: true;
  readonly artifactHash: string;
  readonly renderRoute: "synthetic";
  readonly provenance: SyntheticCaptureProvenance;
}

export interface ReadOnlyVisualInspector {
  readonly snapshot: () => VisualInspectorSnapshot;
  readonly captureText: () => string;
  readonly captureAnsi: () => string;
  readonly capturePng: () => ScenarioRunnerResult<VisualPngCapture>;
}
