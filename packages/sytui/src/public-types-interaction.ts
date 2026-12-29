import type { SytuiKeymapTimeoutProfile } from "./key-sequence-types.ts";
import type { SytuiKeyStroke, SytuiPointerMetadata } from "./public-types-input.ts";
import type { SytuiKeymapInspection } from "./public-types.ts";

export type SytuiNodeId = bigint;
export type SytuiVisualLayer = "chrome" | "content" | "modal" | "popover" | "system";
export interface SytuiInteractionError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly severity: "error";
  readonly redacted: true;
}
export type SytuiInteractionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: SytuiInteractionError }>;
export type SytuiCommandSource =
  | "host-safety"
  | "modal-scope"
  | "explicit-user"
  | "focused-component"
  | "ancestor"
  | "application"
  | "library";
export interface SytuiCommandContext {
  readonly focusedNodeId: SytuiNodeId | null;
  readonly modalScopeId: string | null;
  readonly focusScopeId?: string | null;
  readonly selectedNodeIds: readonly SytuiNodeId[];
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly values?: Readonly<Record<string, boolean | number | string>>;
}
export interface SytuiCommandDefinition {
  readonly id: string;
  readonly actionId?: bigint;
  readonly title: string;
  readonly source: SytuiCommandSource;
  /** Stable inspection layer; defaults to the command source. */
  readonly layer?: string;
  /** Restrict dispatch and inspection to a semantic focus scope. */
  readonly focusScopeId?: string | null;
  readonly targetId?: SytuiNodeId | null;
  readonly contextDomain?: string;
  readonly contextPredicate?: (context: SytuiCommandContext) => boolean;
  readonly argumentSchema?: Readonly<{
    readonly fields: readonly Readonly<{
      readonly name: string;
      readonly kind: "boolean" | "number" | "string";
      readonly required: boolean;
      readonly enumValues?: readonly string[];
    }>[];
  }>;
  readonly keyboardRoutes?: readonly Readonly<{
    readonly keys?: readonly SytuiKeyStroke[];
    readonly sequence?: readonly SytuiKeyStroke[];
  }>[];
  readonly pointerRoutes?: readonly Readonly<{
    readonly gesture: "activate" | "context" | "drag" | "scroll";
    readonly button?: "auxiliary" | "primary" | "secondary" | null;
  }>[];
  readonly disabled?: boolean;
}

/** A human-readable application keymap command definition. */
export type SytuiKeymapCommandSpec = Omit<SytuiCommandDefinition, "keyboardRoutes"> & {
  readonly keys: string | readonly string[];
};

/** A named keymap layer with explicit ownership. */
export interface SytuiKeymapLayerSpec {
  readonly id: string;
  readonly commands: readonly SytuiKeymapCommandSpec[];
}

export interface SytuiKeymapDocument {
  readonly layers: readonly SytuiKeymapLayerSpec[];
}

export type SytuiKeymapInput = readonly SytuiKeymapCommandSpec[] | SytuiKeymapDocument;

export interface SytuiKeymapCompileOptions {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
  readonly maxLayers?: number;
  /**
   * A route that is a prefix of another hides it until the chord times out. `"reject"`, the default,
   * fails compilation with both command IDs; the other values keep the overlap as a diagnostic.
   */
  readonly prefixConflicts?: "allow" | "diagnose" | "reject";
  /** Maximum wait for an incomplete multi-stroke route, in milliseconds; 0 waits for the next one. */
  readonly timeoutMs?: number;
  /**
   * Maximum wait for a split terminal transport sequence, in milliseconds (default 1000). The app
   * takes it when it starts.
   */
  readonly transportTimeoutMs?: number;
}

export interface SytuiKeymapLegendRoute {
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly SytuiKeyStroke[];
  readonly multiStroke: boolean;
}

export interface SytuiKeymapLegendEntry {
  readonly commandId: string;
  readonly label: string;
  readonly source: SytuiCommandSource;
  readonly layer: string;
  readonly targetId: SytuiNodeId | null | undefined;
  readonly disabled: boolean;
  readonly routes: readonly SytuiKeymapLegendRoute[];
  readonly active?: boolean;
}

export interface SytuiKeymapBinding {
  readonly commandId: string;
  readonly source: SytuiCommandSource;
  readonly layer: string;
  readonly signature: string;
  readonly sequence: readonly SytuiKeyStroke[];
  readonly disabled: boolean;
}

export interface SytuiKeymapLayer {
  readonly id: string;
  readonly source: SytuiCommandSource;
  readonly precedence: number;
  readonly active: boolean;
  readonly commandIds: readonly string[];
  readonly commands: readonly SytuiCommandDefinition[];
  readonly bindings: readonly SytuiKeymapBinding[];
}

export interface SytuiKeymapConflictDiagnostic {
  readonly input: "keyboard" | "pointer";
  readonly signature: string;
  readonly winner: string;
  readonly loser: string;
  readonly winnerSource: SytuiCommandSource;
  readonly loserSource: SytuiCommandSource;
  readonly kind?: "exact" | "prefix";
  readonly conflictingSignature?: string;
}

export interface SytuiCompiledKeymap {
  readonly commands: readonly SytuiCommandDefinition[];
  readonly inspection: SytuiKeymapInspection;
  readonly timeoutMs: number;
  /** Timeout used by the terminal transport parser for split escape records. */
  readonly transportTimeoutMs: number;
  /** Application and transport deadlines used by this compiled keymap. */
  readonly timeoutProfile: SytuiKeymapTimeoutProfile;
  inspect(context?: SytuiCommandContext): SytuiKeymapInspection;
}

/** `ctrl` is read as `control`, and `mod` as Command (`super`) on macOS, `control` elsewhere. */
export type SytuiKeySequenceInput =
  | string
  | readonly (Omit<SytuiKeyStroke, "modifiers"> & {
      readonly modifiers?: readonly (
        | NonNullable<SytuiKeyStroke["modifiers"]>[number]
        | "ctrl"
        | "mod"
      )[];
    })[];

export interface SytuiCanonicalKeySequence {
  readonly input: string;
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly SytuiKeyStroke[];
}
export interface SytuiCommandInvocation {
  readonly commandId: string;
  readonly actionId: string | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly targetId: SytuiNodeId | null;
  readonly arguments: Readonly<Record<string, boolean | number | string | null>>;
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  readonly sequence?: readonly SytuiKeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Terminal pointer metadata captured when this command was matched. */
  readonly pointer?: SytuiPointerMetadata;
}
export interface SytuiFocusScopeDefinition {
  readonly id: string;
  readonly nodeIds: readonly SytuiNodeId[];
  readonly modal?: boolean;
  readonly inert?: boolean;
  readonly parentId?: string | null;
  readonly invokerId?: SytuiNodeId | null;
  readonly directional?: Readonly<Record<string, SytuiNodeId>>;
}
export interface SytuiInteractionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}
export interface SytuiHitRegion {
  readonly targetId: SytuiNodeId;
  readonly ownerId: SytuiNodeId;
  readonly rect: SytuiInteractionRect;
  readonly clipRect?: SytuiInteractionRect | null;
  readonly ownerSpan?: SytuiInteractionRect | null;
  /**
   * The rectangles an inline element on several lines covers, relative to `rect`, which spans them
   * all. A point between them is outside the region.
   */
  readonly parts?: readonly SytuiInteractionRect[];
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer: SytuiVisualLayer;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled?: boolean;
}
export interface SytuiInteractionTarget {
  readonly nodeId: SytuiNodeId;
  readonly parentId: SytuiNodeId | null;
  readonly layer: SytuiVisualLayer;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly focusable: boolean;
  readonly disabled: boolean;
}
export interface SytuiSceneRenderCommandTarget {
  readonly commandId: string;
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: SytuiNodeId;
}
export interface SytuiEventDispatchResult {
  readonly event: Readonly<{
    readonly kind: "keyboard" | "pointer" | "programmatic" | "wheel";
    readonly targetId: SytuiNodeId;
    readonly currentTargetId: SytuiNodeId;
    readonly phase: "capture" | "target" | "bubble";
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  }>;
  readonly path: readonly SytuiNodeId[];
}
export interface SytuiKeyboardOutcome {
  readonly targetId: SytuiNodeId | null;
  readonly command: SytuiCommandInvocation | null;
  readonly event: SytuiEventDispatchResult | null;
  readonly handled: boolean;
  /** Present when a keyboard stroke was not consumed by a route. */
  readonly unhandledReason?: "no-focused-target" | "unknown-key" | "unmatched-route";
}
export interface SytuiPointerOutcome {
  readonly targetId: SytuiNodeId | null;
  readonly ownerId: SytuiNodeId | null;
  readonly activated: boolean;
  readonly cancelled: boolean;
  readonly captured: boolean;
  readonly event: SytuiEventDispatchResult | null;
}

export interface SytuiSceneRenderParent {
  readonly childId: SytuiNodeId;
  readonly parentId: SytuiNodeId | null;
}
