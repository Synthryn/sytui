import type { SemanticRole } from "./semantic-roles.ts";

export type Uint64String = string;
type Sha256Digest = string;

export type OverflowValue = "clip" | "hidden" | "scroll" | "visible";

interface ContractIdentity {
  readonly contractId: "sytui.core";
  readonly revision: "0.15";
}

type SurfaceKind = "fixed" | "fullscreen" | "inline" | "virtual";

interface SceneSurface {
  readonly id: Uint64String;
  readonly kind: SurfaceKind;
  readonly columns: number;
  readonly rows: number;
  readonly ownership: "entire-viewport" | "owned-region";
}

interface SurfaceRoot {
  readonly surfaceId: Uint64String;
  readonly nodeId: Uint64String;
}

type PrimitiveKind =
  | "CustomSurface"
  | "Input"
  | "Overlay"
  | "Portal"
  | "ScrollArea"
  | "Text"
  | "View";

export type LengthValue =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "cells"; readonly value: number }>
  | Readonly<{ readonly basisPoints: number; readonly kind: "percent" }>
  | Readonly<{ readonly kind: "fraction"; readonly weight: number }>;

/** A bounded renderer-neutral point used by rich style paint effects. */
interface StylePoint {
  readonly x: number;
  readonly y: number;
}

/** One normalized stop in a linear style gradient. */
export interface StyleGradientStop {
  readonly position: number;
  readonly color: string;
}

/**
 * Direction of a linear gradient, as CSS `linear-gradient` reads it: a side or
 * corner keyword, or whole degrees clockwise from up.
 */
export type StyleGradientDirection =
  | "to top"
  | "to top right"
  | "to right"
  | "to bottom right"
  | "to bottom"
  | "to bottom left"
  | "to left"
  | "to top left"
  | `${number}deg`;

/** Placement-independent gradient intent; geometry comes from the layout box. */
export interface StyleGradient {
  readonly stops: readonly StyleGradientStop[];
  /** Gradient line direction; omitted runs from the top-left to the bottom-right corner. */
  readonly direction?: StyleGradientDirection;
  /**
   * `radial` paints an ellipse centered in the box that reaches its farthest
   * corners (CSS `radial-gradient`); `direction` then has no effect.
   */
  readonly shape?: "linear" | "radial";
}

/** A bounded drop-shadow intent retained by the rich paint lowerer. */
export interface StyleShadow {
  readonly offset: StylePoint;
  readonly blurRadius: number;
  readonly spread: number;
  readonly color: string;
  /** Paint inside the box (CSS `inset`); cells omit inset shadows. */
  readonly inset?: boolean;
}

/** Explicit cell-safe approximation for a rich gradient. */
type StyleGradientCellFallback =
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{ readonly kind: "solid"; readonly color: string }>;

/** Explicit cell-safe approximation for a rich shadow. */
type StyleShadowCellFallback =
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{
      readonly kind: "hard";
      readonly offset: StylePoint;
      readonly color: string;
    }>;

/** Explicit cell-safe approximation for style opacity. */
type StyleOpacityCellFallback =
  | Readonly<{ readonly kind: "opaque" }>
  | Readonly<{ readonly kind: "preblend"; readonly value: number }>;

/** Complete deterministic cell metadata corresponding to rich paint intent. */
export interface StylePaintCellFallback {
  readonly foreground: string;
  readonly background: string;
  readonly border: string | null;
  /** Uniform terminal-cell border width, when retained by the rich paint bridge. */
  readonly borderWidth?: number;
  /** Physical terminal-cell border widths, when retained by the rich paint bridge. */
  readonly borderTopWidth?: number;
  readonly borderRightWidth?: number;
  readonly borderBottomWidth?: number;
  readonly borderLeftWidth?: number;
  readonly radius: number;
  readonly gradient: StyleGradientCellFallback;
  readonly shadow: StyleShadowCellFallback;
  readonly opacity: StyleOpacityCellFallback;
}

interface LayoutStyle {
  readonly direction: "column" | "row";
  readonly width: LengthValue;
  readonly height: LengthValue;
  readonly gap: number;
  readonly padding: number;
  readonly overflow: OverflowValue;
  readonly overflowX: OverflowValue;
  readonly overflowY: OverflowValue;
  readonly scrollbarWidth: number;
}

export interface PaintStyle {
  readonly foreground: string;
  readonly background: string;
  readonly emphasis: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

interface InteractionStyle {
  readonly disabled: boolean;
  readonly focusable: boolean;
  readonly pointerEvents: "auto" | "none";
}

interface DeclaredStyle {
  readonly layout: LayoutStyle;
  readonly paint: PaintStyle;
  readonly interaction: InteractionStyle;
}

export interface SemanticState {
  /** Canonical state for checkbox, radio, and switch roles; `"mixed"` is an indeterminate checkbox. */
  readonly checked: boolean | "mixed" | null;
  /** Whether the semantic node is unavailable for interaction. */
  readonly disabled: boolean;
  /** Canonical state for expandable controls and tree or grid rows. */
  readonly expanded: boolean | null;
  /** Id of the node that holds virtual focus inside a composite widget. Absent means none. */
  readonly activeDescendant?: Uint64String;
  /** The item that is current within its set. Absent means not current. */
  readonly current?: true | "date" | "location" | "page" | "step" | "time";
  /** The value fails validation. Absent means false. */
  readonly invalid?: boolean;
  /** One-based hierarchy level of a heading, row, tree item or list item. */
  readonly level?: number;
  /** The dialog blocks interaction outside itself. Absent means false. */
  readonly modal?: boolean;
  /** The collection allows several selected items. Absent means false. */
  readonly multiselectable?: boolean;
  /** Layout axis of a composite widget or separator. */
  readonly orientation?: "horizontal" | "vertical";
  /** One-based position within the set. */
  readonly posInSet?: number;
  /** Toggle-button state: pressed, not pressed, or `"mixed"`. Absent means null (not a toggle). */
  readonly pressed?: boolean | "mixed" | null;
  /** The value is visible but not editable. Absent means false. */
  readonly readOnly?: boolean;
  /** A value is required before the form can be submitted. Absent means false. */
  readonly required?: boolean;
  /** Number of items in the set that contains the node. */
  readonly setSize?: number;
  /** Sort direction of a column header. */
  readonly sort?: "ascending" | "descending" | "other";
  /** Canonical state for options, tabs, rows, cells, and tree items. */
  readonly selected: boolean;
}

interface SemanticInput {
  /** Role-specific state support and live defaults are exported by semanticRoleSemantics. */
  readonly role: SemanticRole;
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: SemanticState;
  readonly relationships: readonly Uint64String[];
  readonly live: "assertive" | "off" | "polite";
  readonly sensitive: boolean;
}

interface KeyboardRoute {
  readonly keys: readonly string[];
}

interface PointerRoute {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button: "auxiliary" | "primary" | "secondary" | null;
}

export interface ActionBinding {
  readonly actionId: Uint64String;
  readonly commandId: string;
  readonly title: string;
  readonly disabled: boolean;
  readonly keyboardRoutes: readonly KeyboardRoute[];
  readonly pointerRoutes: readonly PointerRoute[];
}

type PrimitiveProps =
  | Readonly<{ readonly kind: "custom-surface"; readonly protocol: string; readonly alt: string }>
  | Readonly<{
      readonly kind: "input";
      readonly value: string;
      readonly placeholder: string;
      readonly multiline: boolean;
    }>
  | Readonly<{
      readonly kind: "overlay";
      readonly layer: "chrome" | "modal" | "popover" | "system";
    }>
  | Readonly<{ readonly kind: "portal" }>
  | Readonly<{
      readonly kind: "scroll-area";
      readonly offsetColumn: number;
      readonly offsetRow: number;
    }>
  | Readonly<{
      readonly kind: "text";
      readonly text: string;
      readonly selectable: boolean;
      /** Optional theme glyph identity; absent means authored text. */
      readonly glyph?: string;
    }>
  | Readonly<{ readonly kind: "view"; readonly label: string | null }>;

interface SceneNode {
  readonly id: Uint64String;
  readonly kind: PrimitiveKind;
  readonly children: readonly Uint64String[];
  readonly props: PrimitiveProps;
  readonly style: DeclaredStyle;
  readonly semantics: SemanticInput | null;
  readonly bindings: readonly ActionBinding[];
  readonly portalTarget: Uint64String | null;
  /** Explicit visual anchor for an admitted popover surface. */
  readonly anchorId?: Uint64String;
}

export interface SceneSnapshot {
  readonly spec: ContractIdentity;
  readonly sessionGeneration: Uint64String;
  readonly baseRevision: Uint64String | null;
  readonly revision: Uint64String;
  readonly surfaces: readonly SceneSurface[];
  readonly roots: readonly SurfaceRoot[];
  readonly nodes: readonly SceneNode[];
}

interface CellStyleRecord {
  readonly id: Uint64String;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

interface CellLinkRecord {
  readonly id: Uint64String;
  readonly uri: string;
}

interface OwnerSpan {
  readonly id: Uint64String;
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly text: string;
  readonly styleId: Uint64String;
  readonly linkId: Uint64String | null;
  readonly semanticOwner: Uint64String;
  readonly hitOwner: Uint64String | null;
  readonly sourceStart: number | null;
  readonly sourceEnd: number | null;
}

type FrameCell =
  | Readonly<{
      readonly kind: "empty";
      readonly styleId: Uint64String;
      readonly linkId: Uint64String | null;
    }>
  | Readonly<{ readonly kind: "head"; readonly spanId: Uint64String }>
  | Readonly<{
      readonly kind: "continuation";
      readonly spanId: Uint64String;
      readonly headOffset: number;
    }>;

export interface CellFrame {
  readonly spec: Readonly<{ readonly contractId: "CellFrame"; readonly revision: "0.6" }>;
  readonly frameId: Uint64String;
  readonly sceneRevision: Uint64String;
  readonly columns: number;
  readonly rows: number;
  readonly unicodeProfileHash: Sha256Digest;
  readonly themeProfileHash: Sha256Digest;
  readonly cursor: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly visible: boolean;
    readonly shape: "bar" | "block" | "underline";
  }> | null;
  readonly styles: readonly CellStyleRecord[];
  readonly links: readonly CellLinkRecord[];
  readonly spans: readonly OwnerSpan[];
  readonly cells: readonly FrameCell[];
  readonly frameHash: Sha256Digest;
}

export interface RouteHop {
  readonly kind: "conpty" | "screen" | "ssh" | "terminal" | "tmux" | "zellij";
  readonly name: string;
  readonly version: string | null;
  readonly configurationHash: Sha256Digest | null;
}

export interface RouteEvidence {
  readonly routeId: string;
  readonly routeGeneration: Uint64String;
  readonly observedAt: Uint64String;
  readonly topology: readonly RouteHop[];
}

export interface CapabilityEvidenceRecord {
  readonly feature: string;
  readonly state: "disabled" | "observed" | "unknown" | "unsupported";
  readonly source: "configuration" | "environment" | "probe" | "route-observation" | "user";
  readonly routeGeneration: Uint64String;
  readonly recognition: "confirmed" | "unknown";
  readonly conflict: boolean;
}

export interface CapabilitySnapshot {
  readonly routeGeneration: Uint64String;
  readonly evidence: readonly CapabilityEvidenceRecord[];
}

export interface ResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly executionMicros: number;
  readonly hostCallMicros: number;
  readonly messageBytes: number;
  readonly sceneNodes: number;
  readonly sceneDepth: number;
  readonly pendingTasks: number;
  readonly eventsPerSecond: number;
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
  readonly persistentStateBytes: number;
  readonly restartsPerMinute: number;
}

interface ModeLease {
  readonly mode: "alternate-screen" | "bracketed-paste" | "cursor" | "focus" | "mouse" | "raw";
  readonly count: number;
  readonly priorState: "disabled" | "enabled" | "unknown";
  readonly targetState: "disabled" | "enabled";
  readonly state: "acquired" | "released" | "restoring";
}

type TerminalOperation =
  | Readonly<{ readonly kind: "cursor"; readonly column: number; readonly row: number }>
  | Readonly<{ readonly kind: "style"; readonly styleId: Uint64String }>
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{ readonly kind: "erase"; readonly cells: number }>
  | Readonly<{ readonly kind: "link"; readonly linkId: Uint64String | null }>
  | Readonly<{ readonly kind: "feature"; readonly feature: string; readonly enabled: boolean }>;

export interface TerminalTransaction {
  readonly spec: Readonly<{
    readonly contractId: "TerminalTransaction";
    readonly revision: "0.6";
  }>;
  readonly transactionId: Uint64String;
  readonly baselineFrameId: Uint64String | null;
  readonly targetFrameId: Uint64String;
  readonly routeEvidence: RouteEvidence;
  readonly capabilitySnapshot: CapabilitySnapshot;
  readonly resourceProfile: ResourceProfile;
  readonly modeEpoch: Uint64String;
  readonly operations: readonly TerminalOperation[];
  readonly encodedBase64: string;
  readonly writeBoundaries: readonly number[];
  readonly acceptedByteOffset: number;
  readonly writerState:
    | "desynchronized"
    | "failed"
    | "idle"
    | "recovering"
    | "writerAccepted"
    | "writing";
  readonly recoveryState: "full-frame-required" | "none" | "reconciling" | "restored";
  readonly modeLeases: readonly ModeLease[];
  readonly outcome: "completed" | "desynchronized" | "failed" | "pending";
}

export interface AccessibilityNode {
  readonly id: Uint64String;
  readonly parentId: Uint64String | null;
  readonly role: SemanticInput["role"];
  readonly name: string;
  readonly description: string | null;
  readonly value: string | null;
  readonly state: SemanticState;
  readonly relationships: readonly Uint64String[];
  readonly actions: readonly ("activate" | "decrement" | "focus" | "increment" | "set-value")[];
  readonly textRange: Readonly<{ readonly start: number; readonly end: number }> | null;
  readonly bounds: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
    readonly coordinateSpace: "surface-cells";
  }> | null;
  readonly redacted: boolean;
}

export interface AccessibilitySnapshot {
  readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.8" }>;
  readonly sessionGeneration: Uint64String;
  readonly revision: Uint64String;
  readonly focusedNodeId: Uint64String | null;
  readonly nodes: readonly AccessibilityNode[];
  readonly textualProjection: readonly Readonly<{
    readonly nodeId: Uint64String;
    readonly order: number;
    readonly text: string;
  }>[];
  readonly liveUpdates: readonly Readonly<{
    readonly nodeId: Uint64String;
    readonly politeness: "assertive" | "polite";
    readonly text: string;
  }>[];
  readonly fullResync: boolean;
}

export interface BridgeAction {
  readonly spec: Readonly<{ readonly contractId: "accessibility"; readonly revision: "0.8" }>;
  readonly sessionGeneration: Uint64String;
  readonly revision: Uint64String;
  readonly nodeId: Uint64String;
  readonly action: "activate" | "decrement" | "focus" | "increment" | "set-value";
  readonly value: string | null;
}

export interface Scenario {
  readonly spec: Readonly<{ readonly contractId: "scenarios"; readonly revision: "0.6" }>;
  readonly scenarioId: string;
  readonly contractHash: Sha256Digest;
  readonly seed: Uint64String;
  readonly initialViewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly unicodeProfileHash: Sha256Digest;
  readonly themeHash: Sha256Digest;
  readonly routeEvidence: RouteEvidence;
  readonly capabilitySnapshot: CapabilitySnapshot;
  readonly events: readonly ScenarioEvent[];
  readonly expectedOutcome: "closed" | "completed" | "desynchronized" | "failed" | "unavailable";
}

export type ScenarioEvent =
  | Readonly<{
      readonly kind: "input";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly inputId: string;
      readonly route: "keyboard" | "pointer";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly columns: number;
      readonly rows: number;
      readonly routeGeneration: Uint64String;
    }>
  | Readonly<{
      readonly kind: "output-capacity";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly bytes: number;
    }>
  | Readonly<{
      readonly kind: "external-result";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly resultId: string;
      readonly outcome: "cancelled" | "completed" | "failed" | "unavailable";
    }>
  | Readonly<{
      readonly kind: "fault";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly faultId: string;
      readonly boundary: string;
      readonly atOffset: number | null;
    }>
  | Readonly<{
      readonly kind: "close";
      readonly sequence: Uint64String;
      readonly virtualTimeMicros: Uint64String;
      readonly reason: "cancelled" | "failure" | "normal";
    }>;
